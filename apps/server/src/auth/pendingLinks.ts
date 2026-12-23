// Pending OAuth account links.
//
// When an OAuth sign-in's email matches an existing account, we don't
// attach the provider automatically (a provider that doesn't verify
// emails would otherwise hand over the account). Instead the callback
// records a pending link and sends the browser to /link; the link is only
// committed by POST /api/auth/link from a session that is ALREADY signed
// in to that account, proving the person controls both.
//
// The pending link lives server-side, keyed by a random token that goes
// in the `cld_pending_link` cookie. (It used to be the link itself as
// plain JSON in an unsigned cookie — forgeable, so no endpoint could
// have safely trusted it.) In-memory is enough: the server is a single
// process, and a lost entry only means signing in with the provider again.
//
// "Link" on Profile starts a sign-in to link to the account signed in there,
// whatever address the provider has for it. The server keeps which session
// started it, by the sign-in's state (startLinking); the way back, and the
// yes on /link, count only in that same session.

import { randomBytes } from 'node:crypto';
import type { ProviderId } from './providers.js';

export const PENDING_LINK_COOKIE = 'cld_pending_link';
export const PENDING_LINK_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 10_000;

export interface PendingLink {
  provider: ProviderId;
  providerUserId: string;
  issuer?: string;
  userId: string;
  /** The address the provider vouched for. */
  email?: string;
  /** Started from Profile in this session: only it may say yes. */
  sessionId?: string;
  expiresAt: number;
}

const pending = new Map<string, PendingLink>();

function sweep(now: number): void {
  for (const [token, link] of pending) {
    if (link.expiresAt < now) pending.delete(token);
  }
}

export function createPendingLink(link: Omit<PendingLink, 'expiresAt'>): string {
  const now = Date.now();
  sweep(now);
  while (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
  const token = randomBytes(24).toString('hex');
  pending.set(token, { ...link, expiresAt: now + PENDING_LINK_TTL_MS });
  return token;
}

/** Look up a live pending link without consuming it. */
export function peekPendingLink(token: string | undefined): PendingLink | null {
  if (!token) return null;
  const link = pending.get(token);
  if (!link) return null;
  if (link.expiresAt < Date.now()) {
    pending.delete(token);
    return null;
  }
  return link;
}

export function consumePendingLink(token: string): void {
  pending.delete(token);
}

/** Sign-ins started by "Link" on Profile, by their state: the session that started each. */
const linking = new Map<string, { sessionId: string; expiresAt: number }>();

export function startLinking(state: string, sessionId: string): void {
  const now = Date.now();
  for (const [s, l] of linking) if (l.expiresAt < now) linking.delete(s);
  while (linking.size >= MAX_PENDING) linking.delete(linking.keys().next().value!);
  linking.set(state, { sessionId, expiresAt: now + PENDING_LINK_TTL_MS });
}

/** The session that started linking with this state, once; null for an ordinary sign-in. */
export function takeLinking(state: string): { sessionId: string } | null {
  const l = linking.get(state);
  linking.delete(state);
  return l ? { sessionId: l.sessionId } : null;
}
