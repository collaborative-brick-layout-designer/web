// A panel's ⋯ menu (docked and floating): a real menu with a name, that
// closes with Escape or a click elsewhere. It stayed open until one of its
// entries was picked. And the Sheets panel by keyboard.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createDefaultLayoutDoc, docToBbm } from '@cld/ydoc';
import type { ReactNode } from 'react';
import { FloatingPanel } from '../FloatingPanel';
import { LayersPanel } from '../LayersPanel';
import { PanelHost } from '../PanelHost';
import { useEditorStore } from '../editorStore';
import { addLayer, renameLayer } from '../mutations';

vi.mock('../../help/HelpButton', () => ({ HelpButton: () => null }));

afterEach(() => {
  cleanup();
  useEditorStore.setState({ activeLayerId: null });
});
const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('a panel’s ⋯ menu', () => {
  it.each(['docked', 'floating'])('%s: opens with the focus in it, and Escape or a click elsewhere closes it', (kind) => {
    const move = vi.fn();
    show(
      kind === 'docked' ? (
        <PanelHost panelId="layers" title="Sheets" zone="left" onMove={move}>
          <p>inside</p>
        </PanelHost>
      ) : (
        <FloatingPanel panelId="layers" title="Sheets" pos={{ x: 0, y: 0, width: 200, height: 200 }} onMove={move} onPosChange={() => undefined}>
          <p>inside</p>
        </FloatingPanel>
      ),
    );
    const button = screen.getByRole('button', { name: 'Move or hide Sheets' });
    button.focus();
    fireEvent.click(button);
    const menu = screen.getByRole('menu', { name: 'Move or hide Sheets' });
    const items = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByText('inside'));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide panel' }));
    expect(move).toHaveBeenCalledWith('layers', 'hidden');
  });
});

describe('the Sheets panel by keyboard', () => {
  it('Enter or Space on a row makes it the active sheet, and the arrows have names', () => {
    const doc = createDefaultLayoutDoc();
    const tracks = addLayer(doc, 'brick');
    renameLayer(doc, tracks, 'Tracks');
    const trees = addLayer(doc, 'brick');
    renameLayer(doc, trees, 'Trees');
    show(<LayersPanel map={docToBbm(doc)} doc={doc} isViewer={false} />);
    const row = (name: string) => screen.getByText(name).closest('li')!;
    fireEvent.keyDown(row('Tracks'), { key: 'Enter' });
    expect(useEditorStore.getState().activeLayerId).toBe(tracks);
    fireEvent.keyDown(row('Trees'), { key: ' ' });
    expect(useEditorStore.getState().activeLayerId).toBe(trees);
    expect(screen.getByRole('button', { name: 'Move the active sheet up' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move the active sheet down' })).toBeTruthy();
  });
});
