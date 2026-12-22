// Lists you pick from, by keyboard: the Parts list and the venue library.
// Their rows and column headings only answered to a mouse.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createDefaultLayoutDoc, docToBbm } from '@cld/ydoc';
import type { ReactNode } from 'react';
import { useEditorStore } from '../../editor/editorStore';
import { placeBrick } from '../../editor/mutations';
import { UsedPartsPanel } from '../../editor/UsedPartsPanel';
import { VenueLibraryPanel } from '../../editor/VenueLibraryPanel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useEditorStore.getState().setSelection([]);
});

function show(ui: ReactNode, venues: object[] = []) {
  vi.stubGlobal('fetch', async (input: string) => {
    const out: Record<string, unknown> = { '/api/venues': { venues }, '/api/orgs': { orgs: [] }, '/api/parts/catalog': { parts: [] } };
    return new Response(JSON.stringify(out[input] ?? { data: {} }), { status: 200 });
  });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
}
const focused = () => document.activeElement as HTMLElement;

describe('the Parts list', () => {
  it('sorts from a heading, and ↓ and Enter pick every part of a kind, without the map hearing the keys', () => {
    const doc = createDefaultLayoutDoc();
    const sheet = docToBbm(doc).layers.find((l) => l.type === 'brick')!.id;
    const a = placeBrick(doc, sheet, { partNumber: 'a.1', x: 0, y: 0, width: 2, height: 2 });
    const b = [0, 1].map((i) => placeBrick(doc, sheet, { partNumber: 'b.1', x: 4 * i, y: 4, width: 2, height: 2 }));
    show(<UsedPartsPanel doc={doc} />);
    fireEvent.click(screen.getByRole('button', { name: 'Part' }));
    if (screen.getByRole('columnheader', { name: /^Part/ }).getAttribute('aria-sort') !== 'ascending') fireEvent.click(screen.getByRole('button', { name: /^Part/ }));
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1]);
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    rows[0]!.focus();
    fireEvent.keyDown(focused(), { key: 'Enter' });
    expect(useEditorStore.getState().selection).toEqual([a]);
    fireEvent.keyDown(focused(), { key: 'ArrowDown' });
    expect(focused()).toBe(rows[1]);
    fireEvent.keyDown(focused(), { key: 'Enter' });
    expect([...useEditorStore.getState().selection].sort()).toEqual([...b].sort());
    window.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('the venue library', () => {
  it('↓ picks the next venue; with none saved there is no empty list to land in', async () => {
    const doc = createDefaultLayoutDoc();
    const panel = <VenueLibraryPanel doc={doc} isViewer={false} onDrawOutline={() => undefined} onDimensions={() => undefined} onDesigner={() => undefined} />;
    show(panel, [
      { id: 'v1', name: 'Gym', ownerOrgId: null, ownerUserId: 'u1' },
      { id: 'v2', name: 'Hall', ownerOrgId: null, ownerUserId: 'u1' },
    ]);
    const list = await screen.findByRole('listbox', { name: 'Saved venues' });
    const [gym, hall] = within(list).getAllByRole('option');
    gym!.focus();
    fireEvent.keyDown(focused(), { key: 'ArrowDown' });
    expect(focused()).toBe(hall);
    await waitFor(() => expect(hall!.getAttribute('aria-selected')).toBe('true'));
    cleanup();
    show(panel);
    expect(await screen.findByText('(no saved venues)')).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
