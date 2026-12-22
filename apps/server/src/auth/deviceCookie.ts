// The device cookie: a browser that signed in to an account with its
// password keeps this, signed out too, so wrong passwords typed elsewhere
// don't make it wait at sign-in (loginPacing.ts). It signs nobody in.
//
// Nothing about it is stored. It is a random id and the time it was made,
// signed with a key derived from this server's secret key
// (secrets/secretBox.ts) together with the account, its password hash and
// when its browsers were last signed out (users.signed_out_at). So it is
// for that account alone, and stops working when the password changes, is
// reset, or the account's other browsers are signed out. Without a secret
// key there are none, and every browser shares the account's count.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db, schema } from '../db/index.js';
import type { User } from '../db/schema.js';
import { env } from '../env.js';
import { secretKey } from '../secrets/secretBox.js';

export const DEVICE_COOKIE = 'cld_device';
/** Only sign-in reads it. */
const DEVICE_COOKIE_PATH = '/api/auth/password';
/** How long one lasts; signing in renews it. */
export const DEVICE_COOKIE_MS = 365 * 24 * 60 * 60 * 1000;

type Account = Pick<User, 'id' | 'passwordHash' | 'signedOutAt'>;
/** What a sign-in for an address with no account, or no password, is checked against: the same work. */
const NOBODY = { id: '00000000-0000-0000-0000-000000000000', passwordHash: `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'A'.repeat(43)}`, signedOutAt: null };

const PATTERN = /^([A-Za-z0-9_-]{22})\.([0-9a-z]{1,9})\.([A-Za-z0-9_-]{43})$/;

function signature(id: string, made: string, account: Account): Buffer | null {
  const k = secretKey();
  if (!k) return null;
  const key = createHmac('sha256', k).update('cbld device cookie v1').digest();
  return createHmac('sha256', key).update(JSON.stringify([id, made, account.id, account.passwordHash, account.signedOutAt?.getTime() ?? 0])).digest();
}

/** The id in a cookie that is good for `account` now, else null. */
function idFor(raw: string | undefined, account: Account | undefined, now: number): string | null {
  const m = PATTERN.exec(raw ?? '');
  const [id, made, sig] = m ? [m[1]!, m[2]!, m[3]!] : ['A'.repeat(22), '0', 'A'.repeat(43)];
  const real = !!account?.passwordHash;
  const want = signature(id, made, real ? account : NOBODY);
  const got = Buffer.from(sig, 'base64url');
  const same = !!want && got.length === want.length && timingSafeEqual(got, want);
  const age = now - parseInt(made, 36);
  return same && !!m && real && age >= 0 && age <= DEVICE_COOKIE_MS ? id : null;
}

/** The known browser a sign-in to `account` comes from, as loginPacing.ts counts it; null when it isn't one. */
export function knownDevice(req: FastifyRequest, account: Account | undefined, now: number = Date.now()): string | null {
  const id = idFor(req.cookies[DEVICE_COOKIE], account, now);
  return id && account ? `${account.id}/${id}` : null;
}

/**
 * Make this browser a known one for the account, as it is stored now: call
 * it after the password or the sign-ins changed. A browser that is known
 * already keeps its id, and so its count.
 */
export async function setDeviceCookie(req: FastifyRequest, reply: FastifyReply, userId: string, now: number = Date.now()): Promise<void> {
  const account = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!account?.passwordHash) return;
  const id = idFor(req.cookies[DEVICE_COOKIE], account, now) ?? randomBytes(16).toString('base64url');
  const made = now.toString(36);
  const sig = signature(id, made, account);
  if (!sig) return;
  reply.setCookie(DEVICE_COOKIE, `${id}.${made}.${sig.toString('base64url')}`, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: DEVICE_COOKIE_PATH,
    maxAge: DEVICE_COOKIE_MS / 1000,
  });
}
