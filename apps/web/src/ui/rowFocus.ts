// The keyboard after something is deleted. The button that deleted it (its
// row's ⋯, or Remove) goes with the row, and the browser then forgets where
// the focus was: Tab started again at the top of the page and a screen
// reader fell silent. Instead the focus goes to the row that took its
// place, else the one before, else the list's heading. The same when
// somebody else deletes the row you're on.

import { tabbables } from './modalFocus';

const ROW = 'li, tr';

/** The first control of the nearest row from `from` on, going `dir`. */
function inRow(from: Node | null, dir: 'nextSibling' | 'previousSibling'): HTMLElement | null {
  for (let n = from; n; n = n[dir]) {
    if (!(n instanceof HTMLElement) || !n.matches(ROW)) continue;
    const first = n.tabIndex >= 0 ? n : tabbables(n)[0];
    if (first) return first;
  }
  return null;
}

/** The heading over `el`: the nearest one before it, going outwards. */
function headingOver(el: HTMLElement | null): HTMLElement | null {
  for (let box = el; box && box !== document.body; box = box.parentElement) {
    const h = box.querySelector<HTMLElement>('h1, h2, h3, h4');
    if (h) return h;
  }
  return null;
}

/** Starts watching. Returns a function that stops. */
export function installRowFocus(doc: Document = document): () => void {
  let last: HTMLElement | null = null;
  const onFocus = (e: FocusEvent) => {
    last = e.target instanceof HTMLElement ? e.target : null;
  };
  // Left on purpose (a click elsewhere) while it was still there: nothing to put back.
  const onBlur = (e: FocusEvent) => {
    if (e.target === last && last?.isConnected && e.relatedTarget === null && doc.hasFocus()) {
      const was = last;
      queueMicrotask(() => {
        if (last === was && was.isConnected) last = null;
      });
    }
  };
  const observer = new MutationObserver((records) => {
    if (!last || last.isConnected) return;
    const lost = last;
    const now = doc.activeElement;
    if (now && now !== doc.body) return;
    for (const r of records) {
      for (const gone of r.removedNodes) {
        if (!(gone instanceof HTMLElement) || !gone.contains(lost)) continue;
        last = null;
        const row = lost.closest<HTMLElement>(ROW);
        if (!row || lost.closest('[role=menu]') || !(r.target instanceof HTMLElement)) return;
        let to: HTMLElement | null = null;
        if (gone === row) to = inRow(r.nextSibling, 'nextSibling') ?? inRow(r.previousSibling, 'previousSibling') ?? headingOver(r.target);
        // The last row: its whole list made way for "nothing here yet".
        else if (gone.matches('ul, ol, table') && records.some((x) => x.target === r.target && x.addedNodes.length > 0)) to = headingOver(r.target);
        if (!to) return;
        if (!to.hasAttribute('tabindex') && /^H\d$/.test(to.tagName)) to.setAttribute('tabindex', '-1');
        to.focus();
        return;
      }
    }
  });
  doc.addEventListener('focusin', onFocus);
  doc.addEventListener('focusout', onBlur);
  observer.observe(doc.body, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    doc.removeEventListener('focusin', onFocus);
    doc.removeEventListener('focusout', onBlur);
  };
}
