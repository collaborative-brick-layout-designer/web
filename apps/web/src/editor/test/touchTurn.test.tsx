// Turn left / Turn right in the touch bar for text and rulers (only parts
// had them), and why they are switched off when they would do nothing. And
// Undo / Redo as a running session has them.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BbmMap } from '@cld/model';
import type { SidecarModule } from '@cld/bbm';
import { TouchActionBar, TouchUndoRedo } from '../TouchEdit';
import { CIRCLE_TURN_TEXT, turnBlocked } from '../turnBlocked';
import { EMPTY_ANNO, useEditorStore } from '../editorStore';

afterEach(() => {
  cleanup();
  useEditorStore.setState({ selection: [], annoSelection: EMPTY_ANNO, notice: null });
});

const map = { layers: [{ type: 'ruler', id: 'r', rulerItems: [{ id: 'line', kind: 'linear' }, { id: 'ring', kind: 'circular' }] }] } as unknown as BbmMap;
const module = (pinned: boolean) => [{ id: 'm1', name: 'Yard', members: ['p1', 'p2'], pinned }] as unknown as SidecarModule[];

describe('turnBlocked', () => {
  const why = (parts: string[], anno: Partial<typeof EMPTY_ANNO>, modules: SidecarModule[] = [], editingModuleId: string | null = null) =>
    turnBlocked(map, modules, { parts, anno: { ...EMPTY_ANNO, ...anno }, editingModuleId });

  it('text, a line ruler, parts and several things together turn', () => {
    expect(why([], { texts: ['t#0'] })).toBeNull();
    expect(why([], { rulers: ['line'] })).toBeNull();
    expect(why(['p1'], {})).toBeNull();
    expect(why([], { rulers: ['line', 'ring'] })).toBeNull();
    expect(why([], { rulers: ['ring'], texts: ['t#0'] })).toBeNull();
  });
  it('a circle on its own doesn’t', () => {
    expect(why([], { rulers: ['ring'] })).toBe(CIRCLE_TURN_TEXT);
  });
  it('a pinned module doesn’t, nor what is picked with it, unless it is being edited', () => {
    expect(why(['p1'], { texts: ['t#0'] }, module(true))).toContain('“Yard” is pinned in place');
    expect(why(['p1'], {}, module(false))).toBeNull();
    expect(why(['p1'], {}, module(true), 'm1')).toBeNull();
  });
});

describe('the touch bar’s Turn left / Turn right', () => {
  const rotate = vi.fn();
  const bar = (blocked: string | null = null) =>
    render(<TouchActionBar actions={{ rotate, duplicate: () => undefined, delete: () => undefined }} turnBlocked={() => blocked} onAddPart={() => undefined} />);
  const pick = (anno: Partial<typeof EMPTY_ANNO>, parts: string[] = []) => useEditorStore.setState({ selection: parts, annoSelection: { ...EMPTY_ANNO, ...anno } });

  it.each([
    ['text', { texts: ['t#0'] }],
    ['a ruler', { rulers: ['line'] }],
    ['both, and a label', { texts: ['t#0'], rulers: ['line'], labels: ['l1'] }],
  ])('for %s, without the buttons that are for parts', (_, anno) => {
    rotate.mockReset();
    pick(anno);
    bar();
    fireEvent.click(screen.getByRole('button', { name: 'Turn left' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
    expect(rotate.mock.calls).toEqual([[false], [true]]);
    expect(screen.queryByRole('button', { name: 'Duplicate' })).toBeNull();
  });
  it('not for a label on its own', () => {
    pick({ labels: ['l1'] });
    bar();
    expect(screen.queryByRole('button', { name: 'Turn left' })).toBeNull();
  });
  it('switched off, they say why and turn nothing', () => {
    rotate.mockReset();
    pick({ rulers: ['ring'] });
    bar(CIRCLE_TURN_TEXT);
    const left = screen.getByRole('button', { name: 'Turn left', description: CIRCLE_TURN_TEXT });
    expect(left.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(left);
    expect(rotate).not.toHaveBeenCalled();
    expect(useEditorStore.getState().notice?.text).toBe(CIRCLE_TURN_TEXT);
  });
});

describe('Undo / Redo over the map', () => {
  it('has a name, and each button is off while there is nothing for it', () => {
    const undo = { canUndo: true, canRedo: false, undo: vi.fn(), redo: vi.fn() };
    render(<TouchUndoRedo undo={undo} />);
    expect(screen.getByRole('group', { name: 'Undo and redo' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo.undo).toHaveBeenCalledTimes(1);
  });
});
