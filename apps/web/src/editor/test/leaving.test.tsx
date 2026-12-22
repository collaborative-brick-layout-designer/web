// Leaving the editor by its logo or the layout menu's Home asks first (a
// module isn't saved by itself), unless it opens a new tab.

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppMark, LayoutNameMenu } from '../EditorChrome';

afterEach(cleanup);

it('the logo', () => {
  const onLeave = vi.fn();
  const view = render(
    <MemoryRouter>
      <AppMark onLeave={onLeave} />
    </MemoryRouter>,
  );
  const logo = view.getByRole('link', { name: 'Home' });
  expect(fireEvent.click(logo)).toBe(false);
  expect(onLeave).toHaveBeenCalledTimes(1);
  logo.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(logo, { ctrlKey: true });
  expect(onLeave).toHaveBeenCalledTimes(1);
});

it('Home in the layout menu', () => {
  const onHome = vi.fn();
  const view = render(
    <MemoryRouter>
      <LayoutNameMenu title="Yard" onHome={onHome} />
    </MemoryRouter>,
  );
  fireEvent.click(view.getByRole('button', { name: /Yard/ }));
  fireEvent.click(view.getByRole('menuitem', { name: 'Home' }));
  expect(onHome).toHaveBeenCalledTimes(1);
});
