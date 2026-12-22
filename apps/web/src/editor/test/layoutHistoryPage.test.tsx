// The version history page keeps showing the versions when asking for them
// again fails (it asks after every edit), and says "not found" only when it
// never got them.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LayoutHistoryPage } from '../LayoutHistoryPage';

let down = false;
const answer = <T,>(v: T) => () => (down ? Promise.reject(new Error('The server is restarting.')) : Promise.resolve(v));
const version = { id: 'v1', reason: 'manual', label: 'Before the show', createdAt: 1, createdBy: null, editors: [], summary: { parts: 3, sheets: 1 } };
vi.mock('../../api', () => ({
  api: {
    layouts: {
      get: () => answer({ layout: { title: 'Yard' } })(),
      versions: () => answer({ versions: [version], canRestore: true, enabled: true })(),
      versionSnapshot: () => new Promise(() => undefined),
    },
  },
}));
vi.mock('../../tours/TourProvider', () => ({ useTours: () => ({ startTour: () => undefined }) }));
vi.mock('../../layouts/PublicLayoutPage', () => ({ LayoutViewer: () => null }));
vi.mock('../../help/HelpButton', () => ({ HelpButton: () => null }));

afterEach(() => {
  cleanup();
  down = false;
});

function show() {
  const qc = new QueryClient();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/editor/L/history']}>
        <Routes>
          <Route path="/editor/:id/history" element={<LayoutHistoryPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return qc;
}

describe('the version history page', () => {
  it('keeps the versions on screen when refreshing them fails', async () => {
    const qc = show();
    expect(await screen.findByText(/Before the show/)).toBeTruthy();
    down = true;
    await act(() => qc.invalidateQueries({ queryKey: ['layout-versions'] }));
    expect(screen.queryByText('Layout not found')).toBeNull();
    expect(screen.getByText(/Before the show/)).toBeTruthy();
  });

  it('says not found when it never got them', async () => {
    down = true;
    show();
    expect(await screen.findByText('Layout not found')).toBeTruthy();
  });
});
