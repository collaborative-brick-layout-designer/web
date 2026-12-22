// A shared link when the server doesn't answer: that, with Try again. It
// said the owner had switched the link off.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PublicLayoutPage } from '../PublicLayoutPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/p/tok']}>
        <Routes>
          <Route path="/p/:token" element={<PublicLayoutPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('a shared link', () => {
  it('no answer: says so, and Try again asks again', async () => {
    let up = false;
    vi.stubGlobal('fetch', async () => (up ? new Response(JSON.stringify({ layout: null }), { status: 200 }) : new Response('', { status: 503 })));
    show();
    expect((await screen.findByTestId('load-failed')).textContent).toContain('This layout couldn’t be loaded');
    expect(screen.queryByText('Layout not found')).toBeNull();
    // This time the server answers: the link really was switched off.
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Layout not found')).toBeTruthy();
  });
});
