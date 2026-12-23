// The browser's Back button with a module that isn't saved: it asks first
// (it dropped the changes without a word), and goes on where it was going
// only when that's fine. With the app's own router, listening as in main.tsx.

import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { guardBack, installBackGuard } from '../leaveGuard';

let answer: (ok: boolean) => void;
const mayLeave = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
let go: (to: string) => void;
let unmounted: number;
let uninstall: () => void;

function Go() {
  const navigate = useNavigate();
  go = (to) => void navigate(to);
  return null;
}
function Module() {
  useEffect(() => guardBack(mayLeave), []);
  useEffect(() => () => void unmounted++, []);
  return <p>module</p>;
}

beforeEach(() => {
  mayLeave.mockClear();
  unmounted = 0;
  uninstall = installBackGuard();
  window.history.pushState(null, '', '/start');
  render(
    <BrowserRouter>
      <Go />
      <Routes>
        <Route path="/module" element={<Module />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </BrowserRouter>,
  );
  act(() => go('/home'));
  act(() => go('/module'));
});
afterEach(() => {
  cleanup();
  uninstall();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));

it('Back asks; Stay stays, every time; and leaving goes back', async () => {
  for (let i = 1; i <= 2; i++) {
    act(() => window.history.back());
    await waitFor(() => expect(mayLeave).toHaveBeenCalledTimes(i));
    await settle();
    expect(window.location.pathname).toBe('/module');
    await act(async () => answer(false));
    await settle();
    expect(screen.getByText('module')).toBeTruthy();
  }
  // Pressed again while it is asking: still one question.
  act(() => window.history.back());
  await settle();
  act(() => window.history.back());
  await settle();
  expect(mayLeave).toHaveBeenCalledTimes(3);
  expect(unmounted).toBe(0);
  await act(async () => answer(true));
  await waitFor(() => expect(screen.getByText('elsewhere')).toBeTruthy());
  expect(window.location.pathname).toBe('/home');
});

it('going two pages back asks once and lands there; the app’s own links aren’t asked about here', async () => {
  act(() => window.history.go(-2));
  await waitFor(() => expect(mayLeave).toHaveBeenCalledTimes(1));
  await settle();
  await act(async () => answer(true));
  await waitFor(() => expect(window.location.pathname).toBe('/start'));
  act(() => go('/module'));
  act(() => go('/home'));
  expect(mayLeave).toHaveBeenCalledTimes(1);
  expect(screen.getByText('elsewhere')).toBeTruthy();
});
