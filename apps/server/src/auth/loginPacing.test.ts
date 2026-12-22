// Sign-in pacing per account: free tries, then waits that double up to a
// cap, never a lock; the right password clears the count. An address that
// signed in to the account lately has a count of its own; guessing from any
// number of others is paced as one, as ever.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changePacing,
  forgetAddresses,
  knownAddressCount,
  LOGIN_PACING,
  loginWaitMs,
  noteLoginFailure,
  noteLoginSuccess,
  pacingAddress,
  rememberAddress,
  resetLoginPacing,
  trackedLoginCount,
} from './loginPacing.js';
import { attachUser } from './cookie.js';
import { loginAs, resetDb } from '../test/helpers.js';
import { passwordRoutes } from '../routes/auth/password.js';
import { sessionRoutes } from '../routes/auth/session.js';

describe('login pacing rules', () => {
  beforeEach(() => resetLoginPacing());

  it('allows the free tries, then waits that double from one second up to the cap', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < LOGIN_PACING.FREE_FAILURES - 1; i++) {
      noteLoginFailure('a@example.com', t0);
      expect(loginWaitMs('a@example.com', t0)).toBe(0);
    }
    noteLoginFailure('a@example.com', t0);
    expect(loginWaitMs('a@example.com', t0)).toBe(1000);

    const waits: number[] = [];
    let now = t0;
    for (let i = 0; i < 14; i++) {
      now += loginWaitMs('a@example.com', now);
      noteLoginFailure('a@example.com', now);
      waits.push(loginWaitMs('a@example.com', now));
    }
    expect(waits.slice(0, 5)).toEqual([2000, 4000, 8000, 16000, 32000]);
    expect(Math.max(...waits)).toBe(LOGIN_PACING.MAX_DELAY_MS);
    expect(waits.at(-1)).toBe(LOGIN_PACING.MAX_DELAY_MS);
    // Another account is not affected.
    expect(loginWaitMs('b@example.com', now)).toBe(0);
  });

  it('the right password, or a quiet spell, starts the count over', () => {
    for (let i = 0; i < LOGIN_PACING.FREE_FAILURES; i++) noteLoginFailure('c@example.com', 0);
    expect(loginWaitMs('c@example.com', 0)).toBeGreaterThan(0);
    noteLoginSuccess('c@example.com');
    expect(loginWaitMs('c@example.com', 0)).toBe(0);

    for (let i = 0; i < LOGIN_PACING.FREE_FAILURES; i++) noteLoginFailure('d@example.com', 0);
    const later = 1000 + LOGIN_PACING.WINDOW_MS + 1;
    expect(loginWaitMs('d@example.com', later)).toBe(0);
    noteLoginFailure('d@example.com', later);
    expect(loginWaitMs('d@example.com', later)).toBe(0);
  });

  it('keeps a bounded number of accounts', () => {
    for (let i = 0; i < LOGIN_PACING.MAX_TRACKED + 25; i++) noteLoginFailure(`u${i}@example.com`, 0);
    expect(trackedLoginCount()).toBe(LOGIN_PACING.MAX_TRACKED);
    // The oldest went first.
    noteLoginFailure('u0@example.com', 0);
    expect(trackedLoginCount()).toBe(LOGIN_PACING.MAX_TRACKED);
  });
});

describe('an address that signed in lately', () => {
  const A = 'owner@example.com';
  beforeEach(() => resetLoginPacing());
  const fail = (n: number, from: string | null, now = 0) => {
    for (let i = 0; i < n; i++) noteLoginFailure(A, now, from);
  };

  it('isn’t held by other addresses’ wrong passwords, nor they by its own', () => {
    rememberAddress(A, 'home', 0);
    fail(30, 'elsewhere');
    expect(loginWaitMs(A, 0, 'home')).toBe(0);
    expect(loginWaitMs(A, 0, 'elsewhere')).toBe(LOGIN_PACING.MAX_DELAY_MS);
    expect(loginWaitMs(A, 0, 'new')).toBe(LOGIN_PACING.MAX_DELAY_MS);
    // The owner signing in at home doesn't start the others' count over.
    noteLoginSuccess(A, 'home', 0);
    expect(loginWaitMs(A, 0, 'elsewhere')).toBe(LOGIN_PACING.MAX_DELAY_MS);
  });

  it('is paced the same way by its own wrong passwords', () => {
    rememberAddress(A, 'home', 0);
    fail(LOGIN_PACING.FREE_FAILURES, 'home');
    expect(loginWaitMs(A, 0, 'home')).toBe(1000);
    fail(1, 'home', 1000);
    expect(loginWaitMs(A, 1000, 'home')).toBe(2000);
    expect(loginWaitMs(A, 1000, 'elsewhere')).toBe(0);
    noteLoginSuccess(A, 'home', 3000);
    expect(loginWaitMs(A, 3000, 'home')).toBe(0);
  });

  it('guessing from many addresses is one count: none of them gets free tries of its own', () => {
    rememberAddress(A, 'home', 0);
    let taken = 0;
    for (let i = 0; i < 1000; i++) {
      if (loginWaitMs(A, 0, `bot-${i}`) > 0) continue;
      noteLoginFailure(A, 0, `bot-${i}`);
      taken++;
    }
    expect(taken).toBe(LOGIN_PACING.FREE_FAILURES);
    expect(knownAddressCount(A).addresses).toBe(1);
  });

  it('is known for that account alone, for a while, and until the password changes', () => {
    rememberAddress(A, 'home', 0);
    for (let i = 0; i < 10; i++) noteLoginFailure('other@example.com', 0, 'elsewhere');
    expect(loginWaitMs('other@example.com', 0, 'home')).toBe(1000);

    const later = LOGIN_PACING.KNOWN_MS + 1;
    fail(10, 'elsewhere', later);
    expect(loginWaitMs(A, later, 'home')).toBe(1000);
    expect(knownAddressCount(A)).toEqual({ accounts: 0, addresses: 0 });

    rememberAddress(A, 'home', later);
    expect(loginWaitMs(A, later, 'home')).toBe(0);
    forgetAddresses(A);
    expect(loginWaitMs(A, later, 'home')).toBe(1000);
  });

  it('keeps a bounded number of them, the latest', () => {
    for (let i = 0; i < 20; i++) rememberAddress(A, `at-${i}`, 0);
    expect(knownAddressCount(A).addresses).toBe(LOGIN_PACING.MAX_KNOWN);
    fail(10, 'elsewhere');
    expect(loginWaitMs(A, 0, 'at-19')).toBe(0);
    expect(loginWaitMs(A, 0, 'at-0')).toBe(1000);
    for (let i = 0; i < LOGIN_PACING.MAX_KNOWN_ACCOUNTS + 5; i++) rememberAddress(`u${i}@example.com`, 'home', 0);
    expect(knownAddressCount(A)).toEqual({ accounts: LOGIN_PACING.MAX_KNOWN_ACCOUNTS, addresses: 0 });
  });

  it('is never one the sender can choose, and is kept as a hash', () => {
    // TRUST_PROXY=true: X-Forwarded-For is taken as sent.
    expect(pacingAddress('198.51.100.7', true)).toBeNull();
    expect(pacingAddress(undefined, false)).toBeNull();
    expect(pacingAddress('not an address', false)).toBeNull();
    rememberAddress(A, null, 0);
    expect(knownAddressCount(A).addresses).toBe(0);

    const at = (ip: string) => pacingAddress(ip, '172.16.0.0/12');
    expect(at('198.51.100.7')).not.toContain('198.51');
    expect(at('198.51.100.7')).toBe(at('::ffff:198.51.100.7'));
    expect(at('198.51.100.7')).not.toBe(at('198.51.100.8'));
    // IPv6: one network, whichever address in it.
    expect(at('2001:db8:0:12::1')).toBe(at('2001:0db8::12:aaaa:bbbb:cccc:dddd'));
    expect(at('2001:db8:0:12::1')).not.toBe(at('2001:db8:0:13::1'));
    expect(at('2001:db8::1')).toBe(at('2001:db8:0:0:5::'));
  });

  it('"change password" has its own count, per person', () => {
    for (let i = 0; i < 10; i++) changePacing.noteFailure('u1', 0);
    expect(changePacing.waitMs('u1', 0)).toBe(1000);
    expect(changePacing.waitMs('u2', 0)).toBe(0);
    changePacing.noteSuccess('u1');
    expect(changePacing.waitMs('u1', 0)).toBe(0);
  });
});

describe('POST /api/auth/password/login pacing', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    resetDb();
    app = Fastify();
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    await app.register(passwordRoutes);
    await app.register(sessionRoutes);
    await loginAs(app, 'pace@example.com');
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => resetLoginPacing());
  afterEach(() => vi.useRealTimers());

  const login = (email: string, password: string, from = '198.51.100.1') =>
    app.inject({ method: 'POST', url: '/api/auth/password/login', payload: { email, password }, remoteAddress: from });

  it('after ten wrong passwords, a further try too soon gets 429 with Retry-After, even with the right password', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));
    // From many addresses: it's the account that's paced, not the address.
    for (let i = 0; i < 10; i++) expect((await login('Pace@example.com', `wrong-${i}`, `203.0.113.${i}`)).statusCode).toBe(401);

    const early = await login('pace@example.com', 'correct horse battery', '203.0.113.99');
    expect(early.statusCode).toBe(429);
    expect(early.headers['retry-after']).toBe('1');
    expect(early.json()).toEqual({ error: 'login_paced', retryAfter: 1 });

    vi.setSystemTime(new Date('2026-10-20T12:00:01Z'));
    expect((await login('pace@example.com', 'wrong-again')).statusCode).toBe(401);
    const next = await login('pace@example.com', 'correct horse battery');
    expect(next.statusCode).toBe(429);
    expect(next.headers['retry-after']).toBe('2');

    // Once the wait is over the right password works, and the count starts over.
    vi.setSystemTime(new Date('2026-10-20T12:00:03Z'));
    expect((await login('pace@example.com', 'correct horse battery')).statusCode).toBe(200);
    expect((await login('pace@example.com', 'wrong-after')).statusCode).toBe(401);
    expect((await login('pace@example.com', 'correct horse battery')).statusCode).toBe(200);
  });

  it('where its owner signed in, the account isn’t held by wrong passwords from elsewhere; a new place still is', async () => {
    const HOME = '198.51.100.20';
    expect((await login('pace@example.com', 'correct horse battery', HOME)).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) expect((await login('pace@example.com', `wrong-${i}`, `203.0.113.${i}`)).statusCode).toBe(401);
    expect((await login('pace@example.com', 'wrong-x', '203.0.113.50')).statusCode).toBe(429);
    expect((await login('pace@example.com', 'correct horse battery', HOME)).statusCode).toBe(200);
    // The owner signing in gives nobody else new tries.
    expect((await login('pace@example.com', 'wrong-y', '203.0.113.51')).statusCode).toBe(429);
    // A forwarded address counts only from a listed proxy (none here).
    const claimed = await app.inject({ method: 'POST', url: '/api/auth/password/login', payload: { email: 'pace@example.com', password: 'wrong-z' }, remoteAddress: '203.0.113.52', headers: { 'x-forwarded-for': HOME } });
    expect(claimed.statusCode).toBe(429);
    // Its own wrong passwords are paced too.
    for (let i = 0; i < 10; i++) expect((await login('pace@example.com', `typo-${i}`, HOME)).statusCode).toBe(401);
    expect((await login('pace@example.com', 'correct horse battery', HOME)).statusCode).toBe(429);
  });

  it('an address without an account is paced the same way', async () => {
    for (let i = 0; i < 10; i++) expect((await login('nobody@example.com', `wrong-${i}`)).statusCode).toBe(401);
    const res = await login('nobody@example.com', 'wrong-x');
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('1');
  });

  it('the per-address limit still applies on top', async () => {
    const limited = Fastify();
    await limited.register(rateLimit, { global: false });
    await limited.register(cookie);
    limited.addHook('preHandler', attachUser);
    await limited.register(passwordRoutes);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await limited.inject({
        method: 'POST',
        url: '/api/auth/password/login',
        payload: { email: `someone-${i}@example.com`, password: 'wrong-password' },
        remoteAddress: '198.51.100.200',
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
    await limited.close();
  });
});
