// The keyboard after a delete: the ⋯ button that asked for it goes with its
// row, and the focus moves on to the next row instead of getting lost.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MORE_ITEM, MoreMenu } from '../MoreMenu';
import { installRowFocus } from '../rowFocus';

let stop: () => void;
beforeEach(() => {
  stop = installRowFocus();
});
afterEach(() => {
  cleanup();
  stop();
});

let remove: (name: string) => void = () => undefined;
function List({ first }: { first: string[] }) {
  const [names, setNames] = useState(first);
  remove = (name) => setNames((n) => n.filter((x) => x !== name));
  return (
    <section>
      <h2>Layouts</h2>
      {names.length === 0 ? (
        <p>No layouts yet.</p>
      ) : (
        <ul>
          {names.map((n) => (
            <li key={n}>
              <span>{n}</span>
              <button>{`Open ${n}`}</button>
              <button>{`More for ${n}`}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
const drop = async (name: string) => {
  await act(async () => remove(name));
};
const focused = () => document.activeElement?.textContent;

describe('after a row is deleted', () => {
  it('the focus goes to the next row, then the one before, then the heading', async () => {
    render(<List first={['A', 'B', 'C']} />);
    screen.getByRole('button', { name: 'More for B' }).focus();
    await drop('B');
    expect(focused()).toBe('Open C');
    await drop('C');
    expect(focused()).toBe('Open A');
    await drop('A');
    expect(focused()).toBe('Layouts');
  });

  it('leaves the focus alone when it was somewhere else', async () => {
    render(<List first={['A', 'B']} />);
    screen.getByRole('button', { name: 'Open A' }).focus();
    await drop('B');
    expect(focused()).toBe('Open A');
  });
});

describe('the ⋯ menu', () => {
  it('gives the focus back to its button when something is picked, so a dialog can too', () => {
    const pick = vi.fn();
    render(
      <MoreMenu label="More for A">
        <button role="menuitem" type="button" onClick={pick} className={MORE_ITEM}>
          Rename
        </button>
        <button role="menuitem" type="button" className={MORE_ITEM}>
          Delete
        </button>
      </MoreMenu>,
    );
    const button = screen.getByRole('button', { name: 'More for A' });
    fireEvent.click(button);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(focused()).toBe('Delete');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(focused()).toBe('Rename');
    fireEvent.click(document.activeElement!);
    expect(pick).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    // Tabbing out closes it.
    fireEvent.click(button);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
