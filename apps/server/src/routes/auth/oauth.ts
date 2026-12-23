import type { FastifyInstance } from 'fastify';
import * as client from 'openid-client';
import { callbackUrl, google, github, oidcConfig, type NormalisedProfile, type OAuthProvider, type ProviderId } from '../../auth/providers.js';
import { and, eq } from 'drizzle-orm';
import { IssuerChangedError, linkProvider, markEmailProven, resolveOauthUser } from '../../auth/users.js';
import { createSession, SESSION_COOKIE, sessionIdForToken } from '../../auth/session.js';
import { requireUser, setSessionCookie } from '../../auth/cookie.js';
import { isDemoUser } from '../../demo/demoAccount.js';
import {
  consumePendingLink,
  createPendingLink,
  peekPendingLink,
  PENDING_LINK_COOKIE,
  PENDING_LINK_TTL_MS,
  isLinking,
  startLinking,
  takeLinking,
} from '../../auth/pendingLinks.js';
import { db, schema } from '../../db/index.js';
import { env } from '../../env.js';
import { DISPLAY_NAME_MAX, looksLikeEmail } from '../../utils/publicName.js';
import { safeNextPath, sameEmail } from '../../utils/validate.js';

const STATE_COOKIE = 'cld_oauth_state';
const VERIFIER_COOKIE = 'cld_oauth_verifier';
/** Where to go once signed in (the login page's `?next=`). */
const NEXT_COOKIE = 'cld_oauth_next';
/** Single sign-on only: the nonce the ID token must carry back. */
const NONCE_COOKIE = 'cld_oauth_nonce';

type OAuthError =
  | 'invalid_state'
  | 'oauth_error'
  | 'email_not_verified'
  | 'email_unavailable'
  | 'sso_unavailable'
  | 'sso_issuer_changed'
  | 'canceled'
  | 'provider_account_already_linked';

/**
 * A sign-in that didn't work goes back to the sign-in page, which says
 * why in plain words, never to a page of JSON. One started by "Link" on
 * Profile goes back to Profile, which says it there.
 */
export function oauthFailure(reply: import('fastify').FastifyReply, error: OAuthError, linking = false) {
  reply.clearCookie(NEXT_COOKIE, { path: '/' });
  return reply.redirect(linking ? `/profile?error=${error}#sign-in` : `/login?error=${error}`);
}

type Req = import('fastify').FastifyRequest;

/** The browser session a request comes with, while it's signed in as a person of its own (not the demo). */
function ownSession(req: Req): string | null {
  const token = req.cookies[SESSION_COOKIE];
  return token && req.user && !isDemoUser(req.user) ? sessionIdForToken(token) : null;
}

/**
 * Whether this start is "Link" on Profile (`?link=1`), and from which
 * session. Null: a plain sign-in. `refuse`: not signed in, or not a click on
 * this site's own page.
 */
function linkStart(req: Req, link: unknown): { sessionId: string } | 'refuse' | null {
  if (link !== '1') return null;
  const from = req.headers['sec-fetch-site'];
  const sessionId = ownSession(req);
  return sessionId && (from === undefined || from === 'same-origin') ? { sessionId } : 'refuse';
}

/**
 * The provider sent the person back without a code: they pressed Cancel
 * there (`error=access_denied`, RFC 6749 §4.1.2.1), or the provider had a
 * problem of its own. Only believed with the state this browser was sent
 * off with; anything else is the usual "took too long or another tab".
 */
function sentBackWithoutCode(params: { code?: string; state?: string; error?: string }, storedState: string | undefined): 'canceled' | 'oauth_error' | null {
  if (params.code || !params.error || !params.state || !storedState || params.state !== storedState) return null;
  return params.error === 'access_denied' ? 'canceled' : 'oauth_error';
}

/**
 * A provider's name for someone as a display name here: trimmed and cut to
 * DISPLAY_NAME_MAX (never through the middle of an emoji), so a very long
 * one doesn't stretch every list it's shown in.
 */
export function providerDisplayName(name: string): string {
  let out = '';
  for (const ch of name.trim()) {
    if (out.length + ch.length > DISPLAY_NAME_MAX) break;
    out += ch;
  }
  return out.trim();
}

export async function oauthRoutes(app: FastifyInstance) {
  // ---- Google and GitHub ---------------------------------------------------
  for (const provider of [google, github]) {
    if (provider) providerRoutes(app, provider);
  }
  if (env.oidc) oidcRoutes(app);

  // ---- Account linking ----------------------------------------------------
  // After an OAuth sign-in whose email matched an existing account (see
  // completeLogin), the browser holds a pending-link cookie. The link is
  // committed only from a session already signed in to THAT account.

  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.get('/api/auth/link', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const link = peekPendingLink(req.cookies[PENDING_LINK_COOKIE]);
    // One started on Profile is there for that session only.
    if (!link || (link.sessionId && link.sessionId !== ownSession(req))) return reply.code(404).send({ error: 'no_pending_link' });
    const signedInAsTarget = req.user?.id === link.userId;
    return {
      provider: link.provider,
      signedInAsTarget,
      // Which provider account it is, for the person about to say yes.
      ...(signedInAsTarget && link.email ? { email: link.email, sameEmail: sameEmail(link.email, req.user!.email) } : {}),
    };
  });

  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.post('/api/auth/link', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = requireUser(req);
    if (isDemoUser(user)) return reply.code(403).send({ error: 'demo_account_cannot_link' });
    const token = req.cookies[PENDING_LINK_COOKIE];
    const link = peekPendingLink(token);
    if (!token || !link) return reply.code(404).send({ error: 'no_pending_link' });
    // Proof of control of the existing account: you must be signed in to it.
    if (link.userId !== user.id || (link.sessionId && link.sessionId !== ownSession(req))) return reply.code(403).send({ error: 'wrong_account' });
    const existing = await db
      .select({ userId: schema.oauthAccounts.userId })
      .from(schema.oauthAccounts)
      .where(
        and(
          eq(schema.oauthAccounts.provider, link.provider),
          eq(schema.oauthAccounts.providerUserId, link.providerUserId),
        ),
      )
      .get();
    if (existing && existing.userId !== user.id) {
      consumePendingLink(token);
      reply.clearCookie(PENDING_LINK_COOKIE, { path: '/' });
      return reply.code(409).send({ error: 'provider_account_already_linked' });
    }
    await linkProvider(user.id, link.provider, link.providerUserId, link.issuer);
    // The provider vouched for the address it has: that proves this
    // account's mailbox too, when it's the same one.
    if (link.email && sameEmail(link.email, user.email)) await markEmailProven(user.id);
    consumePendingLink(token);
    reply.clearCookie(PENDING_LINK_COOKIE, { path: '/' });
    return { ok: true, provider: link.provider };
  });

  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.delete('/api/auth/link', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = req.cookies[PENDING_LINK_COOKIE];
    if (token) consumePendingLink(token);
    reply.clearCookie(PENDING_LINK_COOKIE, { path: '/' });
    return { ok: true };
  });

}

/**
 * /api/auth/<provider> sends the person to the provider; its callback trades
 * the code for an access token (openid-client checks the state, PKCE and,
 * for Google, the ID token), reads the profile and signs them in.
 */
function providerRoutes(app: FastifyInstance, provider: OAuthProvider) {
  const id = provider.id;
  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.get<{ Querystring: { next?: string; link?: string } }>(`/api/auth/${id}`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const linking = linkStart(req, req.query.link);
    if (linking === 'refuse') return reply.redirect('/profile#sign-in');
    const state = linking ? startLinking(linking.sessionId) : client.randomState();
    const verifier = provider.pkce ? client.randomPKCECodeVerifier() : '';
    const params: Record<string, string> = { redirect_uri: callbackUrl(id), scope: provider.scope, state };
    if (provider.pkce) {
      params.code_challenge = await client.calculatePKCECodeChallenge(verifier);
      params.code_challenge_method = 'S256';
    }
    setStateCookies(reply, state, verifier, req.query.next);
    return reply.redirect(client.buildAuthorizationUrl(provider.config, params).toString());
  });

  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.get(`/api/auth/${id}/callback`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const params = req.query as { code?: string; state?: string; error?: string };
    const stored = takeStateCookies(req, reply);
    // Marked in the state itself: one that ran out, or that a restart forgot, never becomes an ordinary sign-in.
    const linking = isLinking(stored.state) || isLinking(params.state ?? '');
    const started = linking ? takeLinking(stored.state) : null;
    const sentBack = sentBackWithoutCode(params, stored.state);
    if (sentBack) return oauthFailure(reply, sentBack, linking);
    if (!params.code || !params.state || !stored.state || params.state !== stored.state || (linking && !started)) {
      return oauthFailure(reply, 'invalid_state', linking);
    }
    let accessToken: string;
    try {
      accessToken = await exchangeCode(provider, req.url, stored.state, stored.verifier);
    } catch (err) {
      // The provider refused the code, or answered with something that isn't
      // a token: the sign-in page says it didn't work.
      req.log.warn({ err, provider: id }, 'sign-in code exchange failed');
      return oauthFailure(reply, 'oauth_error', linking);
    }
    let profile: NormalisedProfile;
    try {
      profile = id === 'google' ? await fetchGoogleProfile(accessToken, provider.profileUrls.user) : await fetchGithubProfile(accessToken, provider.profileUrls);
    } catch (e) {
      if (e instanceof UnverifiedEmailError) return oauthFailure(reply, 'email_not_verified', linking);
      if (e instanceof GithubEmailUnavailableError) return oauthFailure(reply, 'email_unavailable', linking);
      req.log.warn({ err: e, provider: id }, 'sign-in profile read failed');
      return oauthFailure(reply, 'oauth_error', linking);
    }
    if (started) return await offerLink(req, reply, id, profile, started.sessionId);
    return await completeLogin(reply, id, profile, stored.next);
  });
}

/**
 * Single sign-on: /api/auth/oidc sends the person to the OpenID Connect
 * provider named by OIDC_ISSUER_URL (its endpoints from discovery), with a
 * state, PKCE and a nonce; the callback trades the code, checks the ID token
 * (issuer, audience, expiry, nonce) and signs the person in by its claims.
 */
function oidcRoutes(app: FastifyInstance) {
  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.get<{ Querystring: { next?: string; link?: string } }>('/api/auth/oidc', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const linking = linkStart(req, req.query.link);
    if (linking === 'refuse') return reply.redirect('/profile#sign-in');
    let config: client.Configuration;
    try {
      config = await oidcConfig();
    } catch (err) {
      // The provider's discovery document can't be read: the sign-in page
      // says so, and the next try reads it again.
      req.log.warn({ err }, 'single sign-on discovery failed');
      return oauthFailure(reply, 'sso_unavailable', !!linking);
    }
    const state = linking ? startLinking(linking.sessionId) : client.randomState();
    const verifier = client.randomPKCECodeVerifier();
    const nonce = client.randomNonce();
    const params: Record<string, string> = {
      redirect_uri: callbackUrl('oidc'),
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    };
    setStateCookies(reply, state, verifier, req.query.next, nonce);
    return reply.redirect(client.buildAuthorizationUrl(config, params).toString());
  });

  // codeql[js/missing-rate-limiting] - rate limited via Fastify config.rateLimit
  app.get('/api/auth/oidc/callback', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const params = req.query as { code?: string; state?: string; error?: string };
    const stored = takeStateCookies(req, reply);
    // Marked in the state itself: one that ran out, or that a restart forgot, never becomes an ordinary sign-in.
    const linking = isLinking(stored.state) || isLinking(params.state ?? '');
    const started = linking ? takeLinking(stored.state) : null;
    const sentBack = sentBackWithoutCode(params, stored.state);
    if (sentBack) return oauthFailure(reply, sentBack, linking);
    if (!params.code || !params.state || !stored.state || params.state !== stored.state || (linking && !started)) {
      return oauthFailure(reply, 'invalid_state', linking);
    }
    let profile: NormalisedProfile;
    try {
      const config = await oidcConfig();
      const current = new URL(callbackUrl('oidc'));
      current.search = new URL(req.url, 'http://callback.invalid').search;
      const tokens = await client.authorizationCodeGrant(config, current, {
        expectedState: stored.state,
        pkceCodeVerifier: stored.verifier,
        expectedNonce: stored.nonce,
        idTokenExpected: true,
      });
      profile = await fetchOidcProfile(config, tokens);
    } catch (e) {
      if (e instanceof UnverifiedEmailError) return oauthFailure(reply, 'email_not_verified', linking);
      req.log.warn({ err: e }, 'single sign-on failed');
      return oauthFailure(reply, 'oauth_error', linking);
    }
    if (started) return await offerLink(req, reply, 'oidc', profile, started.sessionId);
    return await completeLogin(reply, 'oidc', profile, stored.next);
  });
}

/**
 * Who signed in, from the ID token's claims, with the UserInfo endpoint
 * asked when the token carries no email. An address is taken when the
 * provider marks it verified (true, or "true" as some send it) or says
 * nothing about it, as most workplace providers (Entra, Keycloak) leave
 * the flag out. Any other value is refused.
 */
export async function fetchOidcProfile(config: client.Configuration, tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers): Promise<NormalisedProfile> {
  const claims = tokens.claims();
  if (!claims) throw new Error('single sign-on returned no ID token');
  let info: { sub: string; email?: unknown; email_verified?: unknown; name?: unknown; picture?: unknown } = claims as typeof claims & { email?: unknown };
  if (typeof info.email !== 'string' && config.serverMetadata().userinfo_endpoint) {
    info = { ...info, ...(await client.fetchUserInfo(config, tokens.access_token, claims.sub)) };
  }
  const verified = info.email_verified === undefined || info.email_verified === true || info.email_verified === 'true';
  if (typeof info.email !== 'string' || !info.email || !verified) throw new UnverifiedEmailError();
  const name = typeof info.name === 'string' ? info.name : '';
  return {
    providerUserId: claims.sub,
    issuer: claims.iss,
    email: info.email,
    // Not the email when the provider has no name: the person is asked for one after signing in.
    displayName: name && !looksLikeEmail(name) ? providerDisplayName(name) : '',
    avatarUrl: typeof info.picture === 'string' ? info.picture : null,
  };
}

/** The callback's code for an access token, at the provider's token endpoint. */
export async function exchangeCode(provider: OAuthProvider, requestUrl: string, state: string, verifier: string): Promise<string> {
  // The address the provider sent the person back to, with its code and
  // state: openid-client checks them, and sends the same redirect_uri.
  const current = new URL(callbackUrl(provider.id));
  current.search = new URL(requestUrl, 'http://callback.invalid').search;
  const tokens = await client.authorizationCodeGrant(provider.config, current, {
    expectedState: state,
    ...(provider.pkce ? { pkceCodeVerifier: verifier } : {}),
    idTokenExpected: provider.id === 'google',
  });
  return tokens.access_token;
}

export async function completeLogin(
  reply: import('fastify').FastifyReply,
  provider: ProviderId,
  profile: NormalisedProfile,
  next = '',
) {
  reply.clearCookie(NEXT_COOKIE, { path: '/' });
  let resolved: Awaited<ReturnType<typeof resolveOauthUser>>;
  try {
    resolved = await resolveOauthUser(provider, profile);
  } catch (e) {
    if (e instanceof IssuerChangedError) return oauthFailure(reply, 'sso_issuer_changed');
    throw e;
  }
  const { user, linkPrompt } = resolved;
  if (linkPrompt) {
    // Redirect to the link-confirmation page. The pending link is kept
    // server-side (see auth/pendingLinks.ts); the cookie only carries an
    // opaque token. POST /api/auth/link commits it once the user is
    // signed in to the existing account.
    return askToLink(reply, provider, profile, user.id);
  }
  const { token, expiresAt } = await createSession(user.id);
  setSessionCookie(reply, token, expiresAt);
  return reply.redirect(safeNextPath(next) ?? '/');
}

/** Keep the link until the person says yes on /link. */
function askToLink(reply: import('fastify').FastifyReply, provider: ProviderId, profile: NormalisedProfile, userId: string, sessionId?: string) {
  const token = createPendingLink({
    provider,
    providerUserId: profile.providerUserId,
    ...(profile.issuer ? { issuer: profile.issuer } : {}),
    userId,
    email: profile.email,
    ...(sessionId ? { sessionId } : {}),
  });
  reply.setCookie(PENDING_LINK_COOKIE, token, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: PENDING_LINK_TTL_MS / 1000,
  });
  return reply.redirect('/link');
}

/**
 * Back from the provider after "Link" on Profile: nobody is signed in or
 * made. In the session that started it, /link asks to link this provider
 * account to the account signed in there, whatever address it has.
 */
async function offerLink(req: Req, reply: import('fastify').FastifyReply, provider: ProviderId, profile: NormalisedProfile, startedIn: string) {
  reply.clearCookie(NEXT_COOKIE, { path: '/' });
  // Signed out meanwhile, or signed in again as someone else.
  if (ownSession(req) !== startedIn) return oauthFailure(reply, 'invalid_state', !!req.user);
  const user = requireUser(req);
  const a = schema.oauthAccounts;
  const had = await db
    .select({ userId: a.userId, issuer: a.issuer })
    .from(a)
    .where(and(eq(a.provider, provider), eq(a.providerUserId, profile.providerUserId)))
    .get();
  if (had && had.issuer && profile.issuer && had.issuer !== profile.issuer) return oauthFailure(reply, 'sso_issuer_changed', true);
  if (had && had.userId !== user.id) return oauthFailure(reply, 'provider_account_already_linked', true);
  if (had) return reply.redirect('/profile#sign-in');
  return askToLink(reply, provider, profile, user.id, startedIn);
}

function setStateCookies(
  reply: import('fastify').FastifyReply,
  state: string,
  verifier: string,
  next: unknown,
  nonce = '',
) {
  const opts = {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 60 * 10,
  };
  reply.setCookie(STATE_COOKIE, state, opts);
  reply.setCookie(VERIFIER_COOKIE, verifier, opts);
  if (nonce) reply.setCookie(NONCE_COOKIE, nonce, opts);
  const to = safeNextPath(next);
  if (to) reply.setCookie(NEXT_COOKIE, to, opts);
  else reply.clearCookie(NEXT_COOKIE, { path: '/' });
}

/**
 * The state, verifier and next-path cookies, read once: the callback
 * clears them whatever happens next, so they never outlive the sign-in.
 */
function takeStateCookies(req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
  for (const name of [STATE_COOKIE, VERIFIER_COOKIE, NONCE_COOKIE, NEXT_COOKIE]) {
    if (req.cookies[name] !== undefined) reply.clearCookie(name, { path: '/' });
  }
  return {
    state: req.cookies[STATE_COOKIE] ?? '',
    verifier: req.cookies[VERIFIER_COOKIE] ?? '',
    nonce: req.cookies[NONCE_COOKIE] ?? '',
    next: req.cookies[NEXT_COOKIE] ?? '',
  };
}

/** Thrown when GitHub shares no verified email for the account. */
export class GithubEmailUnavailableError extends Error {
  constructor() {
    super('github email unavailable');
  }
}

/** Thrown when the provider can't vouch for the account's email. */
export class UnverifiedEmailError extends Error {
  constructor() {
    super('provider email not verified');
  }
}

export async function fetchGoogleProfile(
  accessToken: string,
  url = 'https://openidconnect.googleapis.com/v1/userinfo',
): Promise<NormalisedProfile> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error('google userinfo failed');
  const data = (await res.json()) as {
    sub: string;
    email: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };
  // OAuth accounts are created with emailVerified=true and matched to
  // invites by email, so an address Google hasn't verified (possible for
  // Google accounts registered with a non-Gmail address) must not sign in.
  if (data.email_verified !== true || !data.email) throw new UnverifiedEmailError();
  return {
    providerUserId: data.sub,
    email: data.email,
    // Not the email when Google has no name: the person is asked for one after signing in.
    displayName: data.name && !looksLikeEmail(data.name) ? providerDisplayName(data.name) : '',
    avatarUrl: data.picture ?? null,
  };
}

export async function fetchGithubProfile(
  accessToken: string,
  urls: { user: string; emails?: string } = { user: 'https://api.github.com/user', emails: 'https://api.github.com/user/emails' },
): Promise<NormalisedProfile> {
  const userRes = await fetch(urls.user, {
    headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'collaborative-brick-layout-designer' },
  });
  if (!userRes.ok) throw new Error('github user failed');
  const user = (await userRes.json()) as {
    id: number;
    login: string;
    name: string | null;
    avatar_url: string | null;
    email: string | null;
  };
  let email = user.email;
  if (!email) {
    const emailRes = await fetch(urls.emails ?? 'https://api.github.com/user/emails', {
      headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'collaborative-brick-layout-designer' },
    });
    if (emailRes.ok) {
      const emails = (await emailRes.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
      email = emails.find((e) => e.primary && e.verified)?.email ?? null;
    }
  }
  if (!email) throw new GithubEmailUnavailableError();
  return {
    providerUserId: String(user.id),
    email,
    displayName: providerDisplayName(user.name && !looksLikeEmail(user.name) ? user.name : user.login),
    avatarUrl: user.avatar_url,
  };
}
