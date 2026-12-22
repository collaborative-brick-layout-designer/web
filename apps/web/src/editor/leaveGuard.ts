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
