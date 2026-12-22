// Sign-in pacing per account (the normalized email), on top of the
// per-address limits: after FREE_FAILURES wrong passwords within WINDOW_MS,
// each further try has to wait, doubling from FIRST_DELAY_MS up to
// MAX_DELAY_MS. Never a lock: the right password always works once the
// wait is over, and signing in clears the count. Too-early tries are
// answered at once (429 + Retry-After) and don't count; nothing sleeps on
// the server. In memory: one server process, bounded.
//
// Three counts, each paced the same way:
//  - the account's own, shared by every address;
//  - one for each address that signed in to the account lately. Wrong
//    passwords sent from elsewhere don't make it wait, and its own don't
//    count for the others. Only the right password makes an address known,
//    so guessing from many addresses is paced as one;
//  - "Change password", per signed-in person, apart from sign-in.
//
// Addresses are kept only as a hash with a key made at each start, never
// written anywhere, and forgotten after KNOWN_MS, when the password is
// changed or reset, and when the server stops.

import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export const LOGIN_PACING = {
  /** Wrong passwords allowed before any wait. */
  FREE_FAILURES: 10,
  /** The count starts over this long after the last wrong password (and any wait). */
  WINDOW_MS: 15 * 60 * 1000,
  /** The first wait; each further wrong password doubles it. */
  FIRST_DELAY_MS: 1000,
  MAX_DELAY_MS: 15 * 60 * 1000,
  /** Accounts tracked at once; the oldest is forgotten first. */
  MAX_TRACKED: 50_000,
  /** How long an address that signed in keeps its own count. */
  KNOWN_MS: 30 * 24 * 60 * 60 * 1000,
  /** Known addresses per account, and accounts with any; the oldest is forgotten first. */
  MAX_KNOWN: 8,
  MAX_KNOWN_ACCOUNTS: 20_000,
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

/** Each account's count, whatever address the tries come from ("least recently failed first"). */
const entries = new Map<string, Entry>();
/** Each account's known addresses (pacingAddress), when each last signed in, and its own count. */
const known = new Map<string, Map<string, { at: number; entry?: Entry }>>();
/** "Change password", by user id. */
const changes = new Map<string, Entry>();

function knownAt(key: string, from: string | null, now: number): { at: number; entry?: Entry } | undefined {
  if (from === null) return undefined;
  const list = known.get(key);
  const it = list?.get(from);
  if (!list || !it) return undefined;
  if (now - it.at <= LOGIN_PACING.KNOWN_MS) return it;
  list.delete(from);
  if (list.size === 0) known.delete(key);
  return undefined;
}

const addressKey = randomBytes(32);

/**
 * The address a sign-in comes from, as the counts keep it: a keyed hash of
 * `ip` (Fastify's `req.ip`), an IPv6 one by its /64 network, as the
 * per-address limits count them. Null, so no address gets a count of its
 * own, when the sender could choose it: TRUST_PROXY=true takes whatever
 * X-Forwarded-For says. With the proxies listed it is the address the
 * nearest proxy saw, and without a proxy the connection's own; behind a
 * proxy that isn't listed everyone has the proxy's, and so one count.
 */
export function pacingAddress(ip: string | undefined, trustProxy: boolean | string): string | null {
  if (trustProxy === true || ip === undefined) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const plain = mapped ? mapped[1]! : ip.replace(/%.*$/, '');
  const kind = isIP(plain);
  if (kind === 0) return null;
  return createHmac('sha256', addressKey).update(kind === 4 ? plain : network64(plain)).digest('base64url');
}

/** The first four groups of an IPv6 address, written out. */
function network64(ip: string): string {
  const [head = '', tail] = ip.toLowerCase().split('::');
  const groups = (part: string | undefined) => (part ? part.split(':') : []);
  const first = groups(head);
  const last = groups(tail);
  // (A dotted IPv4 ending takes two groups' room.)
  const size = first.length + last.length + (ip.includes('.') ? 1 : 0);
  const all = tail === undefined ? first : [...first, ...Array.from({ length: Math.max(0, 8 - size) }, () => '0'), ...last];
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

/** Milliseconds a try for this account from `from` must still wait (0: go ahead). */
export function loginWaitMs(key: string, now: number = Date.now(), from: string | null = null): number {
  const own = knownAt(key, from, now);
  if (own) return waitOf(own.entry, now);
  const e = entries.get(key);
  if (e && stale(e, now)) entries.delete(key);
  return waitOf(e, now);
}

/** Count a wrong password for this account, from `from`. */
export function noteLoginFailure(key: string, now: number = Date.now(), from: string | null = null): void {
  const own = knownAt(key, from, now);
  if (own) own.entry = oneMore(own.entry, now);
  else putLast(entries, key, oneMore(entries.get(key), now), LOGIN_PACING.MAX_TRACKED);
}

/** The right password: start the count it was tried under over. */
export function noteLoginSuccess(key: string, from: string | null = null, now: number = Date.now()): void {
  const own = knownAt(key, from, now);
  if (own) delete own.entry;
  else entries.delete(key);
}

/** Someone signed in to this account from `from`: it has a count of its own from now on. */
export function rememberAddress(key: string, from: string | null, now: number = Date.now()): void {
  if (from === null) return;
  const list = known.get(key) ?? new Map<string, { at: number; entry?: Entry }>();
  putLast(list, from, { ...list.get(from), at: now }, LOGIN_PACING.MAX_KNOWN);
  putLast(known, key, list, LOGIN_PACING.MAX_KNOWN_ACCOUNTS);
}

/** The password is another one now: only who signs in with it is known. */
export function forgetAddresses(key: string): void {
  known.delete(key);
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
  known.clear();
  changes.clear();
}

/** How many accounts are tracked (tests). */
export function trackedLoginCount(): number {
  return entries.size;
}

/** How many accounts have known addresses, and how many `key` has (tests). */
export function knownAddressCount(key: string): { accounts: number; addresses: number } {
  return { accounts: known.size, addresses: known.get(key)?.size ?? 0 };
}
