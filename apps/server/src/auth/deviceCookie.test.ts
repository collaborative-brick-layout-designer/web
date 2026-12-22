// The device cookie (deviceCookie.ts) at sign-in: a browser that signed in
// before keeps its own count of wrong passwords; for that account alone,
// paced the same way, until the password changes or the browsers are signed
// out; and no answer says whether a cookie was good.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mail = vi.hoisted(() => ({ urls: [] as string[], key: true }));
vi.mock('../email/sendVerification.js', () => ({ sendVerificationEmail: async (a: { verifyUrl: string }) => (mail.urls.push(a.verifyUrl), true) }));
vi.mock('../secrets/secretBox.js', async (orig) => {
  const real = await orig<typeof import('../secrets/secretBox.js')>();
  return { ...real, secretKey: () => (mail.key ? Buffer.alloc(32, 7) : null) };
});

import { db, schema } from '../db/index.js';
import { loginAs, resetDb, waitForMailAfterRequests } from '../test/helpers.js';
import { passwordRoutes, resetPasswordResetThrottleForTests } from '../routes/auth/password.js';
import { sessionRoutes } from '../routes/auth/session.js';
import { attachUser } from './cookie.js';
import { DEVICE_COOKIE_MS } from './deviceCookie.js';
import { resetLoginPacing } from './loginPacing.js';
import { invalidateAllSessions } from './session.js';

const PASS = 'correct horse battery';
const NEW = 'a brand new passphrase';
const ADA = 'ada@example.com';
const BO = 'bo@example.com';

let app: FastifyInstance;
beforeEach(async () => {
  resetDb();
  resetLoginPacing();
  resetPasswordResetThrottleForTests();
  mail.urls.length = 0;
  mail.key = true;
  app = Fastify();
  await app.register(cookie);
  app.addHook('preHandler', attachUser);
  await app.register(passwordRoutes);
  await app.register(sessionRoutes);
  waitForMailAfterRequests(app);
  await loginAs(app, ADA);
  await loginAs(app, BO);
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

type Res = Awaited<ReturnType<typeof login>>;
const login = (email: string, password: string, jar = '') => app.inject({ method: 'POST', url: '/api/auth/password/login', payload: { email, password }, headers: jar ? { cookie: jar } : {} });
const cookies = (res: { headers: Record<string, unknown> }) => ([] as string[]).concat((res.headers['set-cookie'] as string[] | string | undefined) ?? []);
const pick = (res: { headers: Record<string, unknown> }, name: string) => cookies(res).find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
const device = (res: { headers: Record<string, unknown> }) => pick(res, 'cld_device');
/** Sign in and give the browser's device cookie. */
async function deviceOf(email: string, jar = ''): Promise<string> {
  const res = await login(email, PASS, jar);
  expect(res.statusCode).toBe(200);
  expect(device(res)).not.toBe('');
  return device(res);
}
/** Ten wrong passwords from browsers nobody knows: the account's shared count is held. */
async function holdShared(email: string): Promise<void> {
  for (let i = 0; i < 10; i++) expect((await login(email, `wrong-${i}`)).statusCode).toBe(401);
  expect((await login(email, PASS)).statusCode).toBe(429);
}

describe('a browser that signed in before', () => {
  it('gets a cookie of its own, kept from scripts and only for the password routes', async () => {
    const res = await login(ADA, PASS);
    const c = cookies(res).find((x) => x.startsWith('cld_device='))!;
    const session = cookies(res).find((x) => x.startsWith('cld_session='))!;
    expect(c).toMatch(/^cld_device=[\w-]{22}\.[0-9a-z]+\.[\w-]{43};/);
    expect(c).toContain('Path=/api/auth/password;');
    expect(c).toContain(`Max-Age=${DEVICE_COOKIE_MS / 1000}`);
    for (const attr of ['HttpOnly', 'SameSite=Lax']) for (const x of [c, session]) expect(x).toContain(attr);
    expect(c.includes('Secure')).toBe(session.includes('Secure'));
    // Two browsers are two; one that signs in again stays the same one.
    const id = (x: string) => x.split('=')[1]!.split('.')[0];
    expect(id(await deviceOf(ADA))).not.toBe(id(device(res)));
    expect(id(await deviceOf(ADA, device(res)))).toBe(id(device(res)));
    // It signs nobody in.
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: device(res) } })).json().user).toBeNull();
  });

  it('signs in while wrong passwords typed elsewhere hold the account; other browsers still wait', async () => {
    const mine = await deviceOf(ADA);
    await holdShared(ADA);
    expect((await login(ADA, PASS, mine)).statusCode).toBe(200);
    // That gave nobody else new tries.
    expect((await login(ADA, PASS)).statusCode).toBe(429);
  });

  it('is paced the same way, however many share its cookie', async () => {
    const mine = await deviceOf(ADA);
    const renewed = await deviceOf(ADA, mine);
    for (let i = 0; i < 10; i++) expect((await login(ADA, `typo-${i}`, i % 2 ? mine : renewed)).statusCode).toBe(401);
    for (const jar of [mine, renewed]) {
      const res = await login(ADA, PASS, jar);
      expect(res.statusCode).toBe(429);
      expect(res.headers['retry-after']).toBe('1');
    }
    // Its wrong passwords don't hold the others.
    expect((await login(ADA, PASS)).statusCode).toBe(200);
  });

  it('is known for that account alone', async () => {
    const mine = await deviceOf(ADA);
    await holdShared(BO);
    expect((await login(BO, PASS, mine)).statusCode).toBe(429);
  });
});

describe('a cookie that is no good counts as none', () => {
  /** With `jar` the shared count applies: it is held as anyone's. */
  async function counted(jar: string): Promise<void> {
    resetLoginPacing();
    await holdShared(ADA);
    expect((await login(ADA, PASS, jar)).statusCode).toBe(429);
    resetLoginPacing();
  }

  it('changed, made up, from the future or too old', async () => {
    const mine = await deviceOf(ADA);
    const [id, made, sig] = mine.split('=')[1]!.split('.') as [string, string, string];
    const flip = (x: string) => (x[0] === 'A' ? 'B' : 'A') + x.slice(1);
    for (const v of [`${flip(id)}.${made}.${sig}`, `${id}.${(parseInt(made, 36) + 1).toString(36)}.${sig}`, `${id}.${made}.${flip(sig)}`, `${id}.${made}.`, 'x', `${'A'.repeat(22)}.0.${'A'.repeat(43)}`])
      await counted(`cld_device=${v}`);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + DEVICE_COOKIE_MS + 1000);
    await counted(mine);
  });

  it('after the password is changed or reset; the browser that did it is known again', async () => {
    const other = await deviceOf(ADA);
    const here = await login(ADA, PASS);
    const change = await app.inject({ method: 'POST', url: '/api/auth/password/change', headers: { cookie: `${pick(here, 'cld_session')}; ${device(here)}` }, payload: { currentPassword: PASS, newPassword: NEW } });
    expect(change.statusCode, change.body).toBe(200);
    for (let i = 0; i < 10; i++) await login(ADA, `wrong-${i}`);
    for (const old of [other, device(here)]) expect((await login(ADA, NEW, old)).statusCode).toBe(429);
    expect((await login(ADA, NEW, device(change))).statusCode).toBe(200);

    await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: ADA } });
    const reset = await app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token: mail.urls.at(-1)!.split('/reset-password/')[1], password: PASS } });
    expect(reset.statusCode, reset.body).toBe(200);
    for (let i = 0; i < 10; i++) await login(ADA, `wrong-${i}`);
    expect((await login(ADA, PASS, device(change))).statusCode).toBe(429);
    expect((await login(ADA, PASS, device(reset))).statusCode).toBe(200);
  });

  it('after "Sign out of my other browsers", or an admin signing them all out', async () => {
    const other = await deviceOf(ADA);
    const here = await login(ADA, PASS);
    const out = await app.inject({ method: 'POST', url: '/api/auth/sessions/sign-out-others', headers: { cookie: pick(here, 'cld_session') } });
    expect(out.statusCode).toBe(200);
    await holdShared(ADA);
    expect((await login(ADA, PASS, other)).statusCode).toBe(429);
    expect((await login(ADA, PASS, device(out))).statusCode).toBe(200);
    const ada = db.select().from(schema.users).where(eq(schema.users.email, ADA)).get()!;
    await invalidateAllSessions(ada.id);
    expect((await login(ADA, PASS, device(out))).statusCode).toBe(429);
    // Signing out of one browser leaves its cookie good.
    resetLoginPacing();
    const again = await login(ADA, PASS);
    const bye = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: pick(again, 'cld_session') } });
    expect(device(bye)).toBe('');
    await holdShared(ADA);
    expect((await login(ADA, PASS, device(again))).statusCode).toBe(200);
  });

  it('without a secret key there are none, and sign-in works as ever', async () => {
    mail.key = false;
    const res = await login(ADA, PASS);
    expect(res.statusCode).toBe(200);
    expect(device(res)).toBe('');
    await counted(`cld_device=${'A'.repeat(22)}.0.${'A'.repeat(43)}`);
  });
});

it('answers are the same with a good cookie, a bad one or none, and with or without an account', async () => {
  const mine = await deviceOf(ADA);
  const bos = await deviceOf(BO);
  const shape = (res: Res) => {
    const { date: _date, ...headers } = res.headers;
    return { status: res.statusCode, body: res.body, headers };
  };
  const cases: [string, string][] = [[ADA, mine], [ADA, bos], [ADA, 'cld_device=x'], [ADA, ''], ['nobody@example.com', mine], ['nobody@example.com', '']];
  const wrong: unknown[] = [];
  const held: unknown[] = [];
  for (const [email, jar] of cases) {
    resetLoginPacing();
    wrong.push(shape(await login(email, 'wrong', jar)));
    for (let i = 0; i < 9; i++) await login(email, 'wrong', jar);
    held.push(shape(await login(email, 'wrong', jar)));
  }
  for (const w of wrong) expect(w).toEqual(wrong[0]);
  for (const h of held) expect(h).toEqual(held[0]);
  expect(wrong[0]).toMatchObject({ status: 401 });
  expect(held[0]).toMatchObject({ status: 429 });
  expect(JSON.stringify([...wrong, ...held])).not.toContain('set-cookie');
});
