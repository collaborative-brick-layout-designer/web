import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The links that would have been emailed (no SMTP in tests: still "not delivered").
const sentLinks: string[] = [];
vi.mock('../../email/sendVerification.js', () => ({
  sendVerificationEmail: async (args: { verifyUrl: string }) => {
    sentLinks.push(args.verifyUrl);
    return false;
  },
}));
import { resetDb, signupCookieOf, testVerificationToken, waitForMailAfterRequests } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { db, schema } from '../../db/index.js';
import { passwordRoutes } from './password.js';
import { sessionRoutes } from './session.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  app.addHook('preHandler', attachUser);
  await app.register(passwordRoutes);
  await app.register(sessionRoutes);
  waitForMailAfterRequests(app);
  return app;
}

/** No SMTP is configured in tests, so the link never gets emailed — give the live row a known token, the way the emailed link would carry it. */
async function tokenFor(email: string): Promise<string> {
  const user = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
  const verification = await db
    .select()
    .from(schema.emailVerifications)
    .where(eq(schema.emailVerifications.userId, user!.id))
    .get();
  return testVerificationToken(verification!);
}

function cookieHeader(res: { headers: Record<string, unknown> }): string {
  const setCookie = res.headers['set-cookie'];
  return Array.isArray(setCookie) ? setCookie.join('; ') : ((setCookie as string | undefined) ?? '');
}

describe('password auth routes', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    resetDb();
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('register does not log in yet — no session cookie, verificationRequired flag set', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery', displayName: 'Alice' },
    });
    expect(register.statusCode).toBe(200);
    expect((register.json() as { verificationRequired: boolean }).verificationRequired).toBe(true);
    expect(cookieHeader(register)).not.toContain('cld_session=');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect((me.json() as { user: unknown }).user).toBeNull();
  });

  it('login before verifying returns 403 email_not_verified', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: string }).error).toBe('email_not_verified');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('verify-email with the emailed token logs the user in, then login works too', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery', displayName: 'Alice' },
    });
    const token = await tokenFor('alice@example.com');

    const verify = await app.inject({
      method: 'POST',
      url: `/api/auth/password/verify-email/${token}`,
      headers: { cookie: signupCookieOf(register) },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json()).toEqual({ ok: true, needsPassword: false });
    const verifyCookie = cookieHeader(verify);
    expect(verifyCookie).toContain('cld_session=');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: verifyCookie } });
    const meBody = me.json() as { user: { email: string; displayName: string } | null };
    expect(meBody.user?.email).toBe('alice@example.com');
    expect(meBody.user?.displayName).toBe('Alice');

    // The account can log in normally from now on.
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    expect(login.statusCode).toBe(200);
    expect(cookieHeader(login)).toContain('cld_session=');
  });

  it('the emailed link goes on to where the person was going (a path on this site only)', async () => {
    sentLinks.length = 0;
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'nina@example.com', password: 'correct horse battery', displayName: 'Nina', next: '/org-invite/abc' },
    });
    expect(sentLinks.at(-1)).toMatch(/\/verify-email\/[0-9a-f]+\?next=%2Forg-invite%2Fabc$/);
    await app.inject({ method: 'POST', url: '/api/auth/password/resend-verification', payload: { email: 'nina@example.com', next: '/device' } });
    expect(sentLinks.at(-1)).toMatch(/\?next=%2Fdevice$/);
    await app.inject({ method: 'POST', url: '/api/auth/password/resend-verification', payload: { email: 'nina@example.com', next: 'https://evil.test/' } });
    expect(sentLinks.at(-1)).toMatch(/\/verify-email\/[0-9a-f]+$/);
  });

  it('verify-email consumes the token — a second use 404s', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const token = await tokenFor('alice@example.com');
    await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${token}` });
    const second = await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${token}` });
    expect(second.statusCode).toBe(404);
  });

  it('verify-email with a bogus token returns 404', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/password/verify-email/not-a-real-token' });
    expect(res.statusCode).toBe(404);
  });

  it('resend-verification issues a new, different token that also verifies', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const firstToken = await tokenFor('alice@example.com');

    const resend = await app.inject({
      method: 'POST',
      url: '/api/auth/password/resend-verification',
      payload: { email: 'alice@example.com' },
    });
    expect(resend.statusCode).toBe(200);

    const secondToken = await tokenFor('alice@example.com');
    expect(secondToken).not.toBe(firstToken);

    // The old token from before the resend no longer works (resend deletes it).
    const oldAttempt = await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${firstToken}` });
    expect(oldAttempt.statusCode).toBe(404);

    const verify = await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${secondToken}` });
    expect(verify.statusCode).toBe(200);
  });

  it('resend-verification returns 200 for an unknown email without leaking existence', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/resend-verification',
      payload: { email: 'nobody@example.com' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('resend-verification is a no-op for an already-verified account', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const token = await tokenFor('alice@example.com');
    await app.inject({
      method: 'POST',
      url: `/api/auth/password/verify-email/${token}`,
      headers: { cookie: signupCookieOf(register) },
    });

    const resend = await app.inject({
      method: 'POST',
      url: '/api/auth/password/resend-verification',
      payload: { email: 'alice@example.com' },
    });
    expect(resend.statusCode).toBe(200);

    const user = await db.select().from(schema.users).where(eq(schema.users.email, 'alice@example.com')).get();
    const leftoverVerification = await db
      .select()
      .from(schema.emailVerifications)
      .where(eq(schema.emailVerifications.userId, user!.id))
      .get();
    expect(leftoverVerification).toBeUndefined();
  });

  it('rejects passwords shorter than 8 chars', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'short@example.com', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('a second sign-up with the same email answers the same as the first and makes no second account', async () => {
    const payload = { email: 'dup@example.com', password: 'correct horse battery' };
    const first = await app.inject({ method: 'POST', url: '/api/auth/password/register', payload });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: 'POST', url: '/api/auth/password/register', payload: { ...payload, email: 'DUP@example.com' } });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    const rows = await db.select().from(schema.users).where(eq(schema.users.email, 'dup@example.com')).all();
    expect(rows).toHaveLength(1);
  });

  it('login with the right password returns a session once verified', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'bob@example.com', password: 'correct horse battery' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/auth/password/verify-email/${await tokenFor('bob@example.com')}`,
      headers: { cookie: signupCookieOf(register) },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'bob@example.com', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(200);
    expect(cookieHeader(res)).toContain('cld_session=');
  });

  it('login with wrong password returns 401 and no cookie', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'carol@example.com', password: 'correct horse battery' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/auth/password/verify-email/${await tokenFor('carol@example.com')}`,
      headers: { cookie: signupCookieOf(register) },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'carol@example.com', password: 'wrong wrong wrong' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('login returns 400 when email is missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('invalid_input');
  });

  it('login for unknown email returns 401 (does not leak existence)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'nobody@example.com', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('logout clears the session cookie', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'dave@example.com', password: 'correct horse battery' },
    });
    const verify = await app.inject({
      method: 'POST',
      url: `/api/auth/password/verify-email/${await tokenFor('dave@example.com')}`,
    });
    const cookieStr = cookieHeader(verify);

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookieStr },
    });
    expect(logout.statusCode).toBe(200);

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieStr },
    });
    const meBody = me.json() as { user: unknown };
    expect(meBody.user).toBeNull();
  });

  it('logout without a session cookie still returns 200', async () => {
    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
    });
    expect(logout.statusCode).toBe(200);
    expect((logout.json() as { ok: boolean }).ok).toBe(true);
  });
});

describe('password auth routes — requireEmailVerification off', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    resetDb();
    app = await buildApp();
    await db.insert(schema.platformSettings).values({
      id: 'singleton',
      requireEmailVerification: false,
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPass: null,
      smtpFrom: null,
      updatedAt: new Date(),
      updatedBy: null,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('register logs the user in immediately, matching pre-verification behaviour', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery', displayName: 'Alice' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { verificationRequired: boolean }).verificationRequired).toBe(false);
    const cookieStr = cookieHeader(res);
    expect(cookieStr).toContain('cld_session=');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieStr } });
    expect((me.json() as { user: { email: string } | null }).user?.email).toBe('alice@example.com');

    // No verification token was ever issued.
    const user = await db.select().from(schema.users).where(eq(schema.users.email, 'alice@example.com')).get();
    expect(user?.emailVerified).toBe(true);
    const verification = await db
      .select()
      .from(schema.emailVerifications)
      .where(eq(schema.emailVerifications.userId, user!.id))
      .get();
    expect(verification).toBeUndefined();
  });

  it('login succeeds for an account that was created unverified before the setting was turned off', async () => {
    // Simulate an account that registered while verification was ON,
    // then an admin flips the switch off before it ever verifies.
    await db.insert(schema.users).values({
      id: 'preexisting-user',
      email: 'bob@example.com',
      displayName: 'Bob',
      avatarUrl: null,
      passwordHash: (await import('@node-rs/argon2')).hashSync('correct horse battery', {
        memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1,
      }),
      isDemoAccount: false,
      isGlobalAdmin: false,
      emailVerified: false,
      createdAt: new Date(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { email: 'bob@example.com', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(200);
    expect(cookieHeader(res)).toContain('cld_session=');
  });

  it('resend-verification is a no-op (still returns ok, issues no token) when the setting is off', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'carol@example.com', password: 'correct horse battery' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/resend-verification',
      payload: { email: 'carol@example.com' },
    });
    expect(res.statusCode).toBe(200);

    const user = await db.select().from(schema.users).where(eq(schema.users.email, 'carol@example.com')).get();
    const verification = await db
      .select()
      .from(schema.emailVerifications)
      .where(eq(schema.emailVerifications.userId, user!.id))
      .get();
    expect(verification).toBeUndefined();
  });
});

describe('PATCH /api/auth/me — self-service display name', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    resetDb();
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('changes the caller\'s own display name', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/password/register',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const cookieStr = cookieHeader(
      await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${await tokenFor('alice@example.com')}` }),
    );

    const res = await app.inject({
      method: 'PATCH', url: '/api/auth/me', headers: { cookie: cookieStr }, payload: { displayName: 'Alice Wonderland' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { displayName: string }).displayName).toBe('Alice Wonderland');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieStr } });
    expect((me.json() as { user: { displayName: string } }).user.displayName).toBe('Alice Wonderland');
  });

  it('trims whitespace', async () => {
    await app.inject({
      method: 'POST', url: '/api/auth/password/register', payload: { email: 'bob@example.com', password: 'correct horse battery' },
    });
    const cookieStr = cookieHeader(
      await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${await tokenFor('bob@example.com')}` }),
    );

    const res = await app.inject({
      method: 'PATCH', url: '/api/auth/me', headers: { cookie: cookieStr }, payload: { displayName: '  Bob  ' },
    });
    expect((res.json() as { displayName: string }).displayName).toBe('Bob');
  });

  it('rejects an empty (post-trim) display name', async () => {
    await app.inject({
      method: 'POST', url: '/api/auth/password/register', payload: { email: 'carol2@example.com', password: 'correct horse battery' },
    });
    const cookieStr = cookieHeader(
      await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${await tokenFor('carol2@example.com')}` }),
    );

    const res = await app.inject({
      method: 'PATCH', url: '/api/auth/me', headers: { cookie: cookieStr }, payload: { displayName: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('invalid_display_name');
  });

  it('rejects a display name over 60 characters', async () => {
    await app.inject({
      method: 'POST', url: '/api/auth/password/register', payload: { email: 'dave2@example.com', password: 'correct horse battery' },
    });
    const cookieStr = cookieHeader(
      await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${await tokenFor('dave2@example.com')}` }),
    );

    const res = await app.inject({
      method: 'PATCH', url: '/api/auth/me', headers: { cookie: cookieStr }, payload: { displayName: 'x'.repeat(61) },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('invalid_display_name');
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/api/auth/me', payload: { displayName: 'Nobody' } });
    expect(res.statusCode).toBe(401);
  });

  it('does not let a user change another user\'s display name (no such route surface exists — verifying the id is always the caller\'s own)', async () => {
    await app.inject({
      method: 'POST', url: '/api/auth/password/register', payload: { email: 'eve2@example.com', password: 'correct horse battery' },
    });
    const eveCookie = cookieHeader(
      await app.inject({ method: 'POST', url: `/api/auth/password/verify-email/${await tokenFor('eve2@example.com')}` }),
    );
    await app.inject({
      method: 'POST', url: '/api/auth/password/register', payload: { email: 'frank2@example.com', password: 'correct horse battery' },
    });

    await app.inject({
      method: 'PATCH', url: '/api/auth/me', headers: { cookie: eveCookie }, payload: { displayName: 'Renamed By Eve' },
    });

    const frank = await db.select().from(schema.users).where(eq(schema.users.email, 'frank2@example.com')).get();
    expect(frank?.displayName).toBe(''); // unchanged — register never stores the email as a name
    const eve = await db.select().from(schema.users).where(eq(schema.users.email, 'eve2@example.com')).get();
    expect(eve?.displayName).toBe('Renamed By Eve');
  });
});
