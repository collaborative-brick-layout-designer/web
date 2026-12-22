// Lists that couldn't be fetched say so and offer to try again. Home said
// "You have no layouts yet" when the server didn't answer.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { LayoutsPage } from '../../layouts/LayoutsPage';
import { PartsPanel } from '../../editor/PartsPanel';
import { AddPartSheet } from '../../editor/TouchEdit';
import type { PartWire } from '../../api';

let up: boolean;
let parts: Partial<PartWire>[];
beforeEach(() => {
  up = false;
  parts = [];
  localStorage.clear();
  vi.stubGlobal('fetch', async (input: string) => {
    const always: Record<string, unknown> = { '/api/auth/me': { user: { id: 'u1', email: 'me@x.com', displayName: 'Me' } }, '/api/orgs': { orgs: [] } };
    const later: Record<string, unknown> = {
      '/api/layouts': { layouts: [{ id: 'l1', title: 'My Town', ownerUserId: 'u1', ownerOrgId: null, role: 'owner', updatedAt: 0, expiresAt: null, hasSidecar: false }] },
      '/api/modules': { modules: [] },
      '/api/venues': { venues: [] },
      '/api/custom-parts': { parts: [] },
      '/api/parts/catalog': { parts },
    };
    const out = always[input] ?? (up ? later[input] : undefined);
    if (out === undefined) return new Response('', { status: 503 });
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(ui: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('a list that couldn’t be loaded', () => {
  it('Home says so for layouts, modules, venues and parts, never “no layouts yet”, and Try again brings them', async () => {
    show(<LayoutsPage />);
    await waitFor(() => expect(screen.getAllByTestId('load-failed')).toHaveLength(4));
    const failed = screen.getAllByTestId('load-failed');
    expect(failed.map((f) => f.querySelector('p')!.textContent!.replace(/ couldn’t be loaded.*/, ''))).toEqual(['Your layouts', 'Your venues', 'Your modules', 'Your custom parts']);
    expect(screen.queryByText(/no layouts yet|no saved modules yet|No custom parts here yet/)).toBeNull();
    up = true;
    fireEvent.click(within(failed[0]!).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('My Town')).toBeTruthy();
  });

  it('the Parts panel says so instead of “No parts match”', async () => {
    show(<PartsPanel onPlacePart={() => undefined} budgetLimits={new Map()} map={null} />);
    expect((await screen.findByTestId('load-failed')).textContent).toContain('The parts couldn’t be loaded');
    expect(screen.queryByText('No parts match this filter.')).toBeNull();
  });
});

describe('Add part on a phone', () => {
  const part = (over: Partial<PartWire>): Partial<PartWire> => ({ source: 'bundled', kind: 'leaf', subparts: [], connections: [], pxPerStud: 8, category: 'Track', ...over });

  it('says when the parts couldn’t be loaded', async () => {
    show(<AddPartSheet onPick={() => undefined} onClose={() => undefined} />);
    expect((await screen.findByTestId('load-failed')).textContent).toContain('The parts couldn’t be loaded');
    expect(screen.queryByText(/No parts match/)).toBeNull();
  });

  it('leaves out parts only used inside sets, and finds a custom part by its number', async () => {
    up = true;
    parts = [
      part({ key: 'half.8', partNumber: 'half', description: 'Flex half', notListed: true }),
      part({ key: 'curve.8', partNumber: 'curve', description: 'Curve' }),
      part({ key: 'custom:7f3a', partNumber: 'SHED42', description: 'Engine house', source: 'custom' }),
    ];
    const pick = vi.fn();
    show(<AddPartSheet onPick={pick} onClose={() => undefined} />);
    await screen.findByText('Curve');
    expect(screen.queryByText('Flex half')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search parts' }), { target: { value: 'shed42' } });
    await waitFor(() => expect(screen.queryByText('Curve')).toBeNull());
    // Its number, not the id the server gave it.
    expect(screen.getByText('SHED42')).toBeTruthy();
    fireEvent.click(screen.getByText('Engine house'));
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ partNumber: 'SHED42' }));
  });
});
