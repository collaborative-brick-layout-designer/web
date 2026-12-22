// A list you pick from, by keyboard: one Tab stop (the row picked last, or
// the first), ↑ ↓ Home End move between the rows, Enter or Space does what a
// double-click does. The keys stay in the list, so the editor's own ↑ ↓
// don't also move what's picked on the map.

import type { KeyboardEvent } from 'react';

/** For a row's onKeyDown; its rows are siblings with `data-row`. */
export function rowKeys(e: KeyboardEvent<HTMLElement>, act: () => void): void {
  if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
  const row = e.currentTarget;
  const rows = [...(row.parentElement?.children ?? [])].filter((x): x is HTMLElement => x instanceof HTMLElement && x.hasAttribute('data-row'));
  const at = rows.indexOf(row);
  let to: HTMLElement | undefined;
  if (e.key === 'ArrowDown') to = rows[at + 1];
  else if (e.key === 'ArrowUp') to = rows[at - 1];
  else if (e.key === 'Home') to = rows[0];
  else if (e.key === 'End') to = rows.at(-1);
  else if (e.key === 'Enter' || e.key === ' ') act();
  else return;
  e.preventDefault();
  e.stopPropagation();
  to?.focus();
}
