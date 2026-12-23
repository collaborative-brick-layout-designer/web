// "Link" on Profile: the provider account is linked to the account that is
// signed in there, whatever address the provider has for it, after the same
// yes on /link as ever. It counts only in the session that started it; a
// provider account already linked to someone else is turned away; signing in
// the ordinary way works as before.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { forgetLinkingForTests, PENDING_LINK_TTL_MS } from '../../auth/pendingLinks.js';

// Before env.ts is read.
vi.hoisted(() => {
  process.env.GITHUB_CLIENT_ID = 'gh-client';
  process.env.GITHUB_CLIENT_SECRET = 'gh-secret';
});

type Res = { statusCode: number; headers: Record<string, unknown>; json: () => unknown };
type Who = { cookie: string; id: string };

let app: FastifyInstance;
let ann: Who;
let routes: [typeof import('../auth/oauth.js'), typeof import('../auth/password.js'), typeof import('../auth/session.js')];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  routes = [await import('../auth/oauth.js'), await import('../auth/password.js'), await import('../auth/session.js')];
});
beforeEach(async () => {
  resetDb();
  app = Fastify();
  await app.register(cookie);
  app.addHook('preHandler', attachUser);
  await app.register(routes[0].oauthRoutes);
  await app.register(routes[1].passwordRoutes);
  await app.register(routes[2].sessionRoutes);
  const a = await loginAs(app, 'ann@example.com');
  ann = { id: a.id, cookie: sessionOnly(a.cookie) };
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await app.close();
});

const sessionOnly = (c: string) => /cld_session=[^;]+/.exec(c)![0];
const setCookies = (res: Res): string => {
  const c = res.headers['set-cookie'];
  const all = Array.isArray(c) ? (c as string[]) : c ? [c as string] : [];
  return all
    .map((x) => x.split(';')[0]!)
    .filter((x) => !x.endsWith('='))
    .join('; ');
};
const get = (url: string, cookies: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { cookie: cookies, ...headers } });
const links = () => db.select({ id: schema.oauthAccounts.providerUserId, user: schema.oauthAccounts.userId }).from(schema.oauthAccounts).all();
const people = () => db.select({ email: schema.users.email }).from(schema.users).all().map((u) => u.email).sort();

/** The person at GitHub, for the next sign-in. */
function atGithub(id: number, email: string): void {
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/access_token')) return json({ access_token: 't', token_type: 'bearer', scope: '' });
    if (url.endsWith('/user/emails')) return json([{ email, primary: true, verified: true }]);
    return json({ id, login: `gh${id}`, name: 'Ann Work', avatar_url: null, email: null });
  }) as typeof fetch;
}

/** To GitHub and back; `back` is who the browser is signed in as by then. */
async function roundTrip(path: string, who: string, back = who): Promise<Res> {
  const start = await get(path, who);
  const state = new URL(start.headers.location as string).searchParams.get('state')!;
  return get(`/api/auth/github/callback?code=c&state=${state}`, `${back}; ${setCookies(start)}`);
}

describe('Link on Profile', () => {
  it('links an account with another address to the one signed in, once she says yes', async () => {
    await db.update(schema.users).set({ emailProvenAt: null }).where(eq(schema.users.id, ann.id));
    atGithub(7, 'ann@work.example');
    const back = await roundTrip('/api/auth/github?link=1', ann.cookie);
    expect(back.headers.location).toBe('/link');
    expect(setCookies(back)).not.toContain('cld_session');
    // Nobody new, and nothing linked yet.
    expect(people()).toEqual(['ann@example.com']);
    expect(links()).toEqual([]);

    const mine = `${ann.cookie}; ${setCookies(back)}`;
    expect((await get('/api/auth/link', mine)).json()).toEqual({ provider: 'github', signedInAsTarget: true, email: 'ann@work.example', sameEmail: false });
    expect((await app.inject({ method: 'POST', url: '/api/auth/link', headers: { cookie: mine } })).statusCode).toBe(200);
    expect(links()).toEqual([{ id: '7', user: ann.id }]);
    // The other address says nothing about this account's own.
    const row = db.select().from(schema.users).where(eq(schema.users.id, ann.id)).get()!;
    expect(row).toMatchObject({ email: 'ann@example.com', emailProvenAt: null });

    // From now on GitHub signs her in here.
    const later = await roundTrip('/api/auth/github', '');
    expect(later.headers.location).toBe('/');
    expect((await get('/api/auth/me', setCookies(later))).json()).toMatchObject({ user: { id: ann.id } });
    // Linking it again has nothing to ask.
    expect((await roundTrip('/api/auth/github?link=1', ann.cookie)).headers.location).toBe('/profile#sign-in');
  });

  it('says so when it is linked to another account', async () => {
    const bob = await loginAs(app, 'bob@example.com');
    await db.insert(schema.oauthAccounts).values({ provider: 'github', providerUserId: '7', userId: bob.id });
    atGithub(7, 'ann@work.example');
    const back = await roundTrip('/api/auth/github?link=1', ann.cookie);
    expect(back.headers.location).toBe('/profile?error=provider_account_already_linked#sign-in');
    expect(setCookies(back)).toBe('');
    expect(links()).toEqual([{ id: '7', user: bob.id }]);
  });

  it('counts only in the session that started it', async () => {
    const bob = sessionOnly((await loginAs(app, 'bob@example.com')).cookie);
    atGithub(7, 'ann@work.example');
    // Back signed in as someone else, or signed out: nothing to say yes to, and nobody signed in.
    for (const [who, to] of [[bob, '/profile?error=invalid_state#sign-in'], ['', '/login?error=invalid_state']] as const) {
      const back = await roundTrip('/api/auth/github?link=1', ann.cookie, who);
      expect(back.headers.location).toBe(to);
      expect(setCookies(back)).toBe('');
    }
    // The yes itself, from another session: even her own other browser.
    const back = await roundTrip('/api/auth/github?link=1', ann.cookie);
    const login = await app.inject({ method: 'POST', url: '/api/auth/password/login', payload: { email: 'ann@example.com', password: 'correct horse battery' } });
    for (const who of [bob, sessionOnly(setCookies(login)), '']) {
      const cookies = `${who}; ${setCookies(back)}`;
      expect((await get('/api/auth/link', cookies)).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: '/api/auth/link', headers: { cookie: cookies } })).statusCode).toBe(who ? 403 : 401);
    }
    expect(links()).toEqual([]);
    expect(people()).toEqual(['ann@example.com', 'bob@example.com']);
  });

  it('one that ran out, or that a restart forgot, says so on Profile and makes no account', async () => {
    atGithub(7, 'ann@work.example');
    for (const lose of [() => vi.setSystemTime(Date.now() + PENDING_LINK_TTL_MS + 1000), forgetLinkingForTests]) {
      const start = await get('/api/auth/github?link=1', ann.cookie);
      const state = new URL(start.headers.location as string).searchParams.get('state')!;
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      try {
        lose();
        const back = await get(`/api/auth/github/callback?code=c&state=${state}`, `${ann.cookie}; ${setCookies(start)}`);
        expect(back.headers.location).toBe('/profile?error=invalid_state#sign-in');
        expect(setCookies(back)).toBe('');
      } finally {
        vi.useRealTimers();
      }
    }
    expect(people()).toEqual(['ann@example.com']);
    expect(links()).toEqual([]);
  });

  it('starts only from this site’s own page, signed in', async () => {
    for (const [who, site] of [[ann.cookie, 'cross-site'], [ann.cookie, 'none'], ['', 'same-origin']] as const) {
      const r = await get('/api/auth/github?link=1', who, { 'sec-fetch-site': site });
      expect(r.headers.location).toBe('/profile#sign-in');
    }
    const r = await get('/api/auth/github?link=1', ann.cookie, { 'sec-fetch-site': 'same-origin' });
    expect(r.headers.location).toMatch(/^https:\/\/github\.com\//);
  });

  it('canceled at GitHub: back on Profile, saying so', async () => {
    const start = await get('/api/auth/github?link=1', ann.cookie);
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const back = await get(`/api/auth/github/callback?error=access_denied&state=${state}`, `${ann.cookie}; ${setCookies(start)}`);
    expect(back.headers.location).toBe('/profile?error=canceled#sign-in');
  });

  it('an ordinary sign-in is as before: a new address makes an account, a known one asks', async () => {
    atGithub(8, 'new@example.com');
    expect((await roundTrip('/api/auth/github', '')).headers.location).toBe('/');
    expect(people()).toEqual(['ann@example.com', 'new@example.com']);
    atGithub(9, 'ann@example.com');
    const back = await roundTrip('/api/auth/github', '');
    expect(back.headers.location).toBe('/link');
    // Not signed in as her: the page doesn't say which address.
    expect((await get('/api/auth/link', setCookies(back))).json()).toEqual({ provider: 'github', signedInAsTarget: false });
  });
});
