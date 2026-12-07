// Sign-up, resend and "Forgot password?" answer first and send their
// email afterwards, and every sign-up does one argon2 pass.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The mail server: every send waits here until the test lets it through (or makes it fail). */
const mail = vi.hoisted(() => {
  const state = {
    sent: [] as { to: string; purpose: string; url?: string }[],
    waiting: [] as (() => void)[],
    hold: false,
    fail: false,
    async deliver(entry: { to: string; purpose: string; url?: string }): Promise<boolean> {
      if (state.hold) await new Promise<void>((resolve) => state.waiting.push(resolve));
      if (state.fail) throw new Error('the mail server is down');
      state.sent.push(entry);
      return true;
    },
    release(): void {
      state.hold = false;
      for (const go of state.waiting.splice(0)) go();
    },
  };
  return state;
});
vi.mock('../../email/sendVerification.js', () => ({
  sendVerificationEmail: (args: { to: string; verifyUrl: string; purpose?: string }) =>
    mail.deliver({ to: args.to, purpose: args.purpose ?? 'verify', url: args.verifyUrl }),
}));
vi.mock('../../email/sendSignupNotice.js', () => ({
  sendSignupNoticeEmail: (args: { to: string }) => mail.deliver({ to: args.to, purpose: 'signup-notice' }),
}));

/** Every argon2 pass the routes make, in order. */
const argon = vi.hoisted(() => [] as { kind: 'hash' | 'verify'; options: unknown }[]);
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const real = await importOriginal<typeof import('@node-rs/argon2')>();
  const hash: typeof real.hash = (password, options) => {
    argon.push({ kind: 'hash', options });
    return real.hash(password, options);
  };
  const verify: typeof real.verify = (hashed, password, options) => {
    argon.push({ kind: 'verify', options });
    return real.verify(hashed, password, options);
  };
  return { ...real, hash, verify };
});

import { resetDb, signupCookieOf } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { db, schema } from '../../db/index.js';
import { outgoingMailSettled, passwordRoutes, resetPasswordResetThrottleForTests, resetSignupNoticesForTests } from './password.js';

const PASS = 'correct horse battery';
const COST = { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 };

describe('email after the answer, and one password pass per sign-up', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    resetDb();
    resetSignupNoticesForTests();
    resetPasswordResetThrottleForTests();
    mail.sent.length = 0;
    mail.waiting.length = 0;
    mail.hold = false;
    mail.fail = false;
    app = Fastify();
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    await app.register(passwordRoutes);
  });

  afterEach(async () => {
    mail.release();
    await outgoingMailSettled();
    await app.close();
  });

  const post = (path: string, payload: object, cookieStr = '') =>
    app.inject({ method: 'POST', url: `/api/auth/password/${path}`, payload, headers: cookieStr ? { cookie: cookieStr } : {} });
  const register = (email: string, password = PASS, cookieStr = '') => post('register', { email, password, displayName: 'Sam' }, cookieStr);
  const tokenOf = (url: string) => url.split('/verify-email/')[1]!.split('?')[0]!;

  /** An account that opened its link in the browser it signed up in: verified, with its password. */
  async function verifiedAccount(email: string): Promise<void> {
    const reg = await register(email);
    await outgoingMailSettled();
    await post(`verify-email/${tokenOf(mail.sent.at(-1)!.url!)}`, {}, signupCookieOf(reg));
    mail.sent.length = 0;
  }
  /** An account that signed up and never opened its link. Answers the sign-up browser's cookie. */
  async function unverifiedAccount(email: string): Promise<string> {
    const reg = await register(email);
    await outgoingMailSettled();
    mail.sent.length = 0;
    return signupCookieOf(reg);
  }
  /** A verified account with no password and no other way to sign in (its link was opened in another browser). */
  async function accountWithoutPassword(email: string): Promise<void> {
    await register(email);
    await outgoingMailSettled();
    await post(`verify-email/${tokenOf(mail.sent.at(-1)!.url!)}`, {});
    mail.sent.length = 0;
    const row = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    expect(row!.passwordHash).toBeNull();
  }

  /**
   * The request is answered while the mail server still hasn't taken the
   * email; once it does, exactly `expected` went out.
   */
  async function answersBeforeMail(send: () => ReturnType<typeof post>, expected: { to: string; purpose: string }[]) {
    mail.hold = true;
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(mail.sent).toEqual([]);
    mail.release();
    await outgoingMailSettled();
    expect(mail.sent.map(({ to, purpose }) => ({ to, purpose }))).toEqual(expected);
    mail.sent.length = 0;
    return res;
  }

  it('sign-up answers before its email is sent, whatever the address', async () => {
    await verifiedAccount('vera@example.com');
    await unverifiedAccount('uma@example.com');
    await accountWithoutPassword('nora@example.com');

    const fresh = await answersBeforeMail(() => register('new@example.com'), [{ to: 'new@example.com', purpose: 'verify' }]);
    const verified = await answersBeforeMail(() => register('vera@example.com'), [{ to: 'vera@example.com', purpose: 'signup-notice' }]);
    const unverified = await answersBeforeMail(() => register('uma@example.com'), [{ to: 'uma@example.com', purpose: 'verify' }]);
    const noPassword = await answersBeforeMail(() => register('nora@example.com'), [{ to: 'nora@example.com', purpose: 'set-password' }]);
    // Asked again within the hour: the owner already has the note, and the answer is the same.
    const again = await answersBeforeMail(() => register('vera@example.com'), []);

    for (const res of [verified, unverified, noPassword, again]) expect(res.body).toBe(fresh.body);
  });

  it('the link in the email works: it is stored before the answer', async () => {
    mail.hold = true;
    await register('ida@example.com');
    const user = await db.select().from(schema.users).where(eq(schema.users.email, 'ida@example.com')).get();
    const rows = await db.select().from(schema.emailVerifications).where(eq(schema.emailVerifications.userId, user!.id));
    expect(rows).toHaveLength(1);
    mail.release();
    await outgoingMailSettled();
    const res = await post(`verify-email/${tokenOf(mail.sent.at(-1)!.url!)}`, {});
    expect(res.statusCode).toBe(200);
  });

  it('resend answers before its email is sent, whatever the address', async () => {
    await verifiedAccount('vera@example.com');
    const browser = await unverifiedAccount('uma@example.com');
    await accountWithoutPassword('nora@example.com');
    const resend = (email: string, cookieStr = '') => post('resend-verification', { email }, cookieStr);

    const unknown = await answersBeforeMail(() => resend('nobody@example.com'), []);
    const verified = await answersBeforeMail(() => resend('vera@example.com'), []);
    const unverified = await answersBeforeMail(() => resend('uma@example.com'), [{ to: 'uma@example.com', purpose: 'verify' }]);
    const sameBrowser = await answersBeforeMail(() => resend('uma@example.com', browser), [{ to: 'uma@example.com', purpose: 'verify' }]);
    const noPassword = await answersBeforeMail(() => resend('nora@example.com'), [{ to: 'nora@example.com', purpose: 'set-password' }]);

    for (const res of [verified, unverified, sameBrowser, noPassword]) expect(res.body).toBe(unknown.body);
  });

  it('"Forgot password?" answers before its email is sent, whatever the address', async () => {
    await verifiedAccount('vera@example.com');
    await unverifiedAccount('uma@example.com');
    const forgot = (email: string) => post('forgot', { email });

    const unknown = await answersBeforeMail(() => forgot('nobody@example.com'), []);
    const verified = await answersBeforeMail(() => forgot('vera@example.com'), [{ to: 'vera@example.com', purpose: 'reset-password' }]);
    const unverified = await answersBeforeMail(() => forgot('uma@example.com'), [{ to: 'uma@example.com', purpose: 'verify' }]);

    for (const res of [verified, unverified]) expect(res.body).toBe(unknown.body);
  });

  it('an email that fails to send is not an error for the person asking', async () => {
    await verifiedAccount('vera@example.com');
    mail.fail = true;
    expect((await register('new@example.com')).statusCode).toBe(200);
    expect((await register('vera@example.com')).statusCode).toBe(200);
    expect((await post('resend-verification', { email: 'new@example.com' })).statusCode).toBe(200);
    expect((await post('forgot', { email: 'vera@example.com' })).statusCode).toBe(200);
    await outgoingMailSettled();
    expect(mail.sent).toEqual([]);
    // The account was still made.
    expect(await db.select().from(schema.users).where(eq(schema.users.email, 'new@example.com')).get()).toBeTruthy();
  });

  it('every sign-up makes exactly one argon2 pass, at the same cost', async () => {
    await verifiedAccount('vera@example.com');
    const browser = await unverifiedAccount('uma@example.com');
    await accountWithoutPassword('nora@example.com');

    /** The argon2 passes one sign-up makes. */
    const passesFor = async (email: string, password = PASS, cookieStr = '') => {
      argon.length = 0;
      const res = await register(email, password, cookieStr);
      expect(res.statusCode).toBe(200);
      const passes = [...argon];
      await outgoingMailSettled();
      // Nothing more after the answer either.
      expect(argon).toEqual(passes);
      return passes;
    };

    expect(await passesFor('new@example.com')).toEqual([{ kind: 'hash', options: COST }]);
    expect(await passesFor('vera@example.com')).toEqual([{ kind: 'hash', options: COST }]);
    expect(await passesFor('nora@example.com')).toEqual([{ kind: 'hash', options: COST }]);
    // Never verified, asked from the browser that signed up: its password is checked instead.
    expect(await passesFor('uma@example.com', PASS, browser)).toEqual([{ kind: 'verify', options: COST }]);
    expect(await passesFor('uma@example.com', 'a different password', browser)).toEqual([{ kind: 'verify', options: COST }]);
    // Never verified, asked from another browser (the link above no longer belongs to the first one).
    expect(await passesFor('uma@example.com', PASS, browser)).toEqual([{ kind: 'hash', options: COST }]);
    expect(await passesFor('uma@example.com')).toEqual([{ kind: 'hash', options: COST }]);
  });
});
