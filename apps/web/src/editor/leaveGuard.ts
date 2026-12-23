// Work in the open editor that leaving would lose: the editor says here how
// to ask about it, and whatever takes someone elsewhere (the logo, opening
// a file) asks first. A module isn't saved by itself, and clicking the logo
// dropped the changes without a word.

type Guard = () => Promise<boolean>;

let guard: Guard | null = null;

/** The open editor's question; null when it closes. */
export function setLeaveGuard(fn: Guard | null): void {
  guard = fn;
}

/** True when it's fine to go: nothing would be lost, or the person said so. */
export function mayLeaveEditor(): Promise<boolean> {
  return guard ? guard() : Promise.resolve(true);
}

/** Where this page is in the browser's history, as React Router numbers it (null: not one of its pages). */
const place = (): number | null => {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : null;
};

/** What hears of a move through the history before the router does, while a page asks about leaving. */
let onHistory: ((e: PopStateEvent) => void) | null = null;

/**
 * Once, before the router starts (main.tsx). Chromium calls the window's own
 * listeners in the order they were added, capturing or not, so a page that
 * adds its listener later hears of Back only after the router has left it.
 */
export function installBackGuard(): () => void {
  const first = (e: PopStateEvent) => onHistory?.(e);
  window.addEventListener('popstate', first, true);
  return () => window.removeEventListener('popstate', first, true);
}

/**
 * Asks (`mayLeave`) before the browser's Back or Forward button takes
 * someone away from this page. The browser has already gone by the time a
 * page hears of it, so it is brought back first, unseen by the router,
 * then asked, and goes on where it was going when that's fine. Returns a
 * function that stops.
 */
export function guardBack(mayLeave: () => Promise<boolean>): () => void {
  const at = place();
  const here = window.location.pathname;
  // What the next move through the history is: someone's, ours back to this page, or ours on to where they were going.
  let next: 'theirs' | 'back' | 'on' = 'theirs';
  let asking = false;
  let atHome: () => void = () => undefined;
  const onPop = (e: PopStateEvent) => {
    const was = next;
    next = 'theirs';
    if (was === 'on') return;
    if (was === 'back') {
      e.stopImmediatePropagation();
      atHome();
      return;
    }
    // (The same page, at another of its headings.)
    if (window.location.pathname === here) return;
    const to = place();
    const by = to === null || at === null ? -1 : to - at;
    if (by === 0) return;
    e.stopImmediatePropagation();
    next = 'back';
    const home = new Promise<void>((done) => (atHome = done));
    window.history.go(-by);
    if (asking) return;
    asking = true;
    void home.then(mayLeave).then((ok) => {
      asking = false;
      if (!ok) return;
      next = 'on';
      window.history.go(by);
    });
  };
  onHistory = onPop;
  return () => {
    if (onHistory === onPop) onHistory = null;
  };
}
