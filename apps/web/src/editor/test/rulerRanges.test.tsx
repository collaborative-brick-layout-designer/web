// The Edit Ruler dialog keeps every number to what the server takes in a
// live update (apps/server/src/ws/drawingSettings.ts): a ruler thickness of
// 500 or a dash of 5000 would have the server refuse the edit and end the
// live layout. Values out of range land on the nearest end, as the desktop
// dialog's spin boxes do.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultLayoutDoc, docToBbm } from '@cld/ydoc';
import type { CircularRulerItem, LinearRulerItem } from '@cld/model';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EditBrickDialog } from '../EditBrickDialog';
import { EditRulerDialog } from '../EditRulerDialog';
import { addCircularRuler, addLinearRuler, editRulerItem, ensureRulerLayer, placeBrick } from '../mutations';

afterEach(cleanup);

function setup(kind: 'linear' | 'circular') {
  const doc = createDefaultLayoutDoc();
  const layerId = ensureRulerLayer(doc);
  if (kind === 'linear') addLinearRuler(doc, layerId, { x: 0, y: 0 }, { x: 10, y: 0 });
  else addCircularRuler(doc, layerId, { x: 0, y: 0 }, 5);
  const ruler = () => docToBbm(doc).layers.flatMap((l) => (l.type === 'ruler' ? l.rulerItems : []))[0]!;
  return { doc, layerId, ruler };
}

// The server's limits (drawingSettings.ts RULER_RULES).
function serverTakes(r: Record<string, unknown>): string[] {
  const bad: string[] = [];
  const inRange = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!inRange(r.lineThickness, 0, 100)) bad.push('lineThickness');
  if (!inRange(r.guidelineThickness, 0, 100)) bad.push('guidelineThickness');
  if (!inRange((r.measureFont as { size: number }).size, 1, 1000)) bad.push('measureFont');
  const dash = r.guidelineDashPattern as number[];
  if (dash.length > 64 || !dash.every((d) => inRange(d, 0, 1000)) || (dash.length > 0 && dash.reduce((a, b) => a + b, 0) < 0.01)) bad.push('dash');
  if (r.offsetDistance !== undefined && !inRange(r.offsetDistance, -1e7, 1e7)) bad.push('offsetDistance');
  if (r.radius !== undefined && !inRange(r.radius, 0, 1e7)) bad.push('radius');
  return bad;
}

describe('ruler settings stay in what the server takes', () => {
  it('editRulerItem brings far-out values to the nearest end', () => {
    const { doc, layerId, ruler } = setup('linear');
    editRulerItem(doc, layerId, ruler().id, {
      lineThickness: 500,
      guidelineThickness: -3,
      measureFont: { family: 'Arial', size: 5000, style: 'Regular' },
      guidelineDashPattern: [5000, ...Array.from({ length: 100 }, () => 2)],
      offsetDistance: 1e12,
    });
    const r = ruler() as LinearRulerItem;
    expect(serverTakes(r as unknown as Record<string, unknown>)).toEqual([]);
    expect(r.lineThickness).toBe(50);
    expect(r.guidelineThickness).toBe(0);
    expect(r.measureFont.size).toBe(200);
    expect(r.guidelineDashPattern).toHaveLength(64);
    expect(r.guidelineDashPattern[0]).toBe(1000);
    expect(r.offsetDistance).toBe(1e7);
  });

  it('a circle radius past the edge lands on it', () => {
    const { doc, layerId, ruler } = setup('circular');
    editRulerItem(doc, layerId, ruler().id, { radius: 1e12 });
    expect((ruler() as CircularRulerItem).radius).toBe(1e7);
  });

  it('a dash pattern that adds up to (nearly) nothing becomes a solid line', () => {
    const { doc, layerId, ruler } = setup('linear');
    editRulerItem(doc, layerId, ruler().id, { guidelineDashPattern: [0.001, 0.001] });
    expect(ruler().guidelineDashPattern).toEqual([]);
  });

  it('typing past the dialog edges saves values the server takes', () => {
    const { doc, layerId, ruler } = setup('linear');
    render(<EditRulerDialog item={ruler()} layerId={layerId} doc={doc} onClose={() => {}} />);
    const [lineThickness, , guideThickness, offset] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    expect(lineThickness!.max).toBe('50');
    fireEvent.change(lineThickness!, { target: { value: '900' } });
    fireEvent.change(guideThickness!, { target: { value: '900' } });
    fireEvent.change(offset!, { target: { value: '99999999999' } });
    fireEvent.change(screen.getByLabelText(/^Dashes/), { target: { value: '4, 99999, 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    const r = ruler() as LinearRulerItem;
    expect(serverTakes(r as unknown as Record<string, unknown>)).toEqual([]);
    expect(r.lineThickness).toBe(50);
    expect(r.guidelineDashPattern).toEqual([4, 1000, 2]);
  });
});

describe('the fields have names', () => {
  it('each one in the ruler dialog says what it is', () => {
    const { doc, layerId, ruler } = setup('linear');
    render(<EditRulerDialog item={ruler()} layerId={layerId} doc={doc} onClose={() => {}} />);
    for (const name of ['Line thickness', 'Label size', 'Guidelines thickness', 'Offset (studs)']) expect(screen.getByRole('spinbutton', { name })).toBeTruthy();
    for (const name of ['Show distance', 'Show unit', 'Allow offset']) expect(screen.getByRole('checkbox', { name })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Unit' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Font' })).toBeTruthy();
    // Clicking the words goes to the field.
    const field = (words: string) => (screen.getByText(words) as HTMLLabelElement).control;
    expect(field('Font')).toBe(screen.getByRole('textbox', { name: 'Font' }));
    expect(field('Show unit')).toBe(screen.getByRole('checkbox', { name: 'Show unit' }));
    expect(field('Offset (studs)')).toBe(screen.getByRole('spinbutton', { name: 'Offset (studs)' }));
  });

  it('and in the part dialog', () => {
    const doc = createDefaultLayoutDoc();
    const layer = docToBbm(doc).layers.find((l) => l.type === 'brick')!;
    placeBrick(doc, layer.id, { partNumber: '3001.1', x: 0, y: 0, width: 4, height: 2 });
    const now = docToBbm(doc).layers.find((l) => l.id === layer.id)!;
    if (now.type !== 'brick') throw new Error('no parts sheet');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditBrickDialog brick={now.bricks[0]!} layerId={layer.id} doc={doc} meta={undefined} onClose={() => {}} />
      </QueryClientProvider>,
    );
    for (const name of ['X (studs):', 'Y (studs):', 'Angle (°):', 'Altitude:']) expect((screen.getByText(name) as HTMLLabelElement).control).toBe(screen.getByRole('spinbutton', { name }));
    expect((screen.getByText('Part:') as HTMLLabelElement).control).toBe(screen.getByRole('textbox', { name: 'Part:' }));
  });
});
