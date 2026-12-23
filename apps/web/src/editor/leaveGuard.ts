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
  let next: 'ask' | 'putBack' | 'go' = 'ask';
  let asking = false;
  const onPop = (e: PopStateEvent) => {
    if (next === 'go') {
      next = 'ask';
      return;
    }
    if (next === 'putBack') {
      next = 'ask';
      e.stopImmediatePropagation();
      return;
    }
    // (The same page, at another of its headings.)
    if (window.location.pathname === here) return;
    const to = place();
    const by = to === null || at === null ? -1 : to - at;
    if (by === 0) return;
    e.stopImmediatePropagation();
    next = 'putBack';
    window.history.go(-by);
    if (asking) return;
    asking = true;
    void mayLeave().then((ok) => {
      asking = false;
      if (!ok) return;
      next = 'go';
      window.history.go(by);
    });
  };
  // (Capture: before the router's own listener.)
  window.addEventListener('popstate', onPop, true);
  return () => window.removeEventListener('popstate', onPop, true);
}
