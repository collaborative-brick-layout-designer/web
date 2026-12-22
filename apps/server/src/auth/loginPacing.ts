// Sign-in pacing per account (the normalized email), on top of the
// per-address limits: after FREE_FAILURES wrong passwords within WINDOW_MS,
// each further try has to wait, doubling from FIRST_DELAY_MS up to
// MAX_DELAY_MS. Never a lock: the right password always works once the
// wait is over, and signing in clears the count. Too-early tries are
// answered at once (429 + Retry-After) and don't count; nothing sleeps on
// the server. In memory: one server process, bounded.
//
// Three counts, each paced the same way:
//  - the account's own, shared by every browser that isn't known;
//  - one for each browser that signed in to the account with its password
//    before (its device cookie: deviceCookie.ts). Wrong passwords typed
//    elsewhere don't make it wait, and its own don't count for the others;
//  - "Change password", per signed-in person, apart from sign-in.

export const LOGIN_PACING = {
  /** Wrong passwords allowed before any wait. */
  FREE_FAILURES: 10,
  /** The count starts over this long after the last wrong password (and any wait). */
  WINDOW_MS: 15 * 60 * 1000,
  /** The first wait; each further wrong password doubles it. */
  FIRST_DELAY_MS: 1000,
  MAX_DELAY_MS: 15 * 60 * 1000,
  /** Accounts, browsers and people tracked at once (each); the oldest is forgotten first. */
  MAX_TRACKED: 50_000,
} as const;

interface Entry {
  failures: number;
  lastFailureAt: number;
  /** 0 until the free tries are used up. */
  nextAllowedAt: number;
}

const stale = (e: Entry, now: number): boolean => now > Math.max(e.lastFailureAt, e.nextAllowedAt) + LOGIN_PACING.WINDOW_MS;

const waitOf = (e: Entry | undefined, now: number): number => (e && !stale(e, now) && e.nextAllowedAt > now ? e.nextAllowedAt - now : 0);

/** The count after one more wrong password. */
function oneMore(had: Entry | undefined, now: number): Entry {
  const failures = (had && !stale(had, now) ? had.failures : 0) + 1;
  const over = failures - LOGIN_PACING.FREE_FAILURES;
  // 2^over, without overflowing once the cap is long reached.
  const delay = over < 0 ? 0 : over >= 30 ? LOGIN_PACING.MAX_DELAY_MS : Math.min(LOGIN_PACING.FIRST_DELAY_MS * 2 ** over, LOGIN_PACING.MAX_DELAY_MS);
  const before = had && !stale(had, now) ? had.nextAllowedAt : 0;
  return { failures, lastFailureAt: now, nextAllowedAt: over < 0 ? before : now + delay };
}

/** Put `key` last in the map's order, dropping the first when it is full. */
function putLast<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/** Each account's count, whoever tries ("least recently failed first"). */
const entries = new Map<string, Entry>();
/** Each known browser's own count, by its device key (deviceCookie.ts). */
const devices = new Map<string, Entry>();
/** "Change password", by user id. */
const changes = new Map<string, Entry>();

/** Milliseconds a try for this account must still wait (0: go ahead). `device`: the known browser it comes from, if one. */
export function loginWaitMs(key: string, now: number = Date.now(), device: string | null = null): number {
  return waitOf(device === null ? entries.get(key) : devices.get(device), now);
}

/** Count a wrong password for this account, or for the known browser it was typed in. */
export function noteLoginFailure(key: string, now: number = Date.now(), device: string | null = null): void {
  const [counts, id] = device === null ? [entries, key] : [devices, device];
  putLast(counts, id, oneMore(counts.get(id), now), LOGIN_PACING.MAX_TRACKED);
}

/** The right password: start the count it was tried under over. */
export function noteLoginSuccess(key: string, device: string | null = null): void {
  if (device === null) entries.delete(key);
  else devices.delete(device);
}

/** The same waits for "Change password", counted for the signed-in person alone. */
export const changePacing = {
  waitMs: (userId: string, now: number = Date.now()): number => waitOf(changes.get(userId), now),
  noteFailure: (userId: string, now: number = Date.now()): void => putLast(changes, userId, oneMore(changes.get(userId), now), LOGIN_PACING.MAX_TRACKED),
  noteSuccess: (userId: string): void => void changes.delete(userId),
};

/** Forget every account (tests). */
export function resetLoginPacing(): void {
  entries.clear();
  devices.clear();
  changes.clear();
}

/** How many accounts are tracked (tests). */
export function trackedLoginCount(): number {
  return entries.size;
}

/** How many known browsers have a count (tests). */
export function trackedDeviceCount(): number {
  return devices.size;
}
