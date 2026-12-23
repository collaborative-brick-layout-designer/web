// Notifications stop when they should: what is held through quiet hours
// follows the settings at the time it goes, a summary leaves out what was
// answered, news that is over closes (an account kept, a club restored, a
// download fetched), joining a club answers its invites, and each link opens
// a page its reader can use.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mail = vi.hoisted(() => ({ sent: [] as { subject: string; items: { title: string }[] }[] }));
vi.mock('../../email/sendNotification.js', async (orig) => ({
  ...(await orig<typeof import('../../email/sendNotification.js')>()),
  sendNotificationEmail: vi.fn(async (a: (typeof mail.sent)[number]) => {
    mail.sent.push(a);
    return true;
  }),
}));
vi.mock('../../email/transporter.js', async (orig) => ({
  ...(await orig<typeof import('../../email/transporter.js')>()),
  emailConfigured: vi.fn(async () => true),
}));

import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { registerApiRoutes } from '../all.js';
import { registerChangeHints } from '../../events/routeHints.js';
import { sendDue, sendSummaries } from '../../notifications/delivery.js';
import { notify } from '../../notifications/notify.js';
import { forgetVapidKeys, payloadFor, saveSubscription, sendDuePush, setPushSenderForTests, setResolverForTests } from '../../notifications/push.js';
import { cancelDeletionOnSignIn, requestDeletion } from '../../privacy/accountDeletion.js';
import { failInterruptedExports, settleExports } from '../../privacy/exports.js';
import { privacyTick } from '../../privacy/tick.js';

type Who = { cookie: string; id: string };
type Item = { type: string; title: string; link: string | null; readAt: number | null; outcome: string | null };

const tomorrow = () => new Date(Date.now() + 25 * 3600_000);
/** Just after the next daily summary is due (08:00 UTC, what the settings start with): it covers the day before. */
const summaryTime = () => {
  const t = new Date();
  t.setUTCHours(8, 5, 0, 0);
  return t.getTime() > Date.now() ? t : new Date(t.getTime() + 24 * 3600_000);
};
const KEYS = { p256dh: `B${'p'.repeat(86)}`, auth: 'a'.repeat(22) };

describe('notifications that are over', () => {
  let app: FastifyInstance;
  let ann: Who;
  let bob: Who;
  let cat: Who;
  let orgId: string;
  let popped: string[];
  const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers: { cookie: who.cookie }, ...(payload ? { payload } : {}) });
  const set = (who: Who, settings: object) => call(who, 'PUT', '/api/me/notification-settings', { settings });
  const items = async (who: Who, type?: string) => ((await call(who, 'GET', '/api/notifications')).json() as { notifications: Item[] }).notifications.filter((n) => !type || n.type === type);
  const count = async (who: Who) => (await call(who, 'GET', '/api/notifications/count')).json() as { unread: number; waiting: number };
  const ask = (title: string) => notify({ type: 'club.join_request', to: [bob.id], club: orgId, needsMembership: true, title });

  beforeEach(async () => {
    resetDb();
    mail.sent.length = 0;
    popped = [];
    forgetVapidKeys();
    setResolverForTests(async () => ['142.250.80.10']);
    setPushSenderForTests(async (_s, payload) => {
      popped.push((JSON.parse(payload) as { title: string }).title);
      return { statusCode: 201 };
    });
    app = Fastify();
    await app.register(cookie);
    await app.register(fastifyMultipart);
    app.addHook('preHandler', attachUser);
    registerChangeHints(app);
    await registerApiRoutes(app);
    ann = await loginAs(app, 'ann@example.com');
    bob = await loginAs(app, 'bob@example.com');
    cat = await loginAs(app, 'cat@example.com');
    orgId = ((await call(ann, 'POST', '/api/orgs', { name: 'ArkLUG', slug: 'arklug' })).json() as { id: string }).id;
    await db.insert(schema.orgMembers).values({ orgId, userId: bob.id, role: 'admin', joinedAt: new Date() });
    expect((await call(ann, 'PATCH', '/api/orgs/arklug', { joinPolicy: 'request', listed: true })).statusCode).toBe(200);
  });
  afterEach(async () => {
    setPushSenderForTests(null);
    setResolverForTests(null);
    await app.close();
  });

  it('held through quiet hours, then turned off: neither the email nor the pop-up goes', async () => {
    await saveSubscription(bob.id, { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: KEYS }, 'A browser');
    await set(bob, { timeZone: 'UTC', quiet: { on: true, start: '00:00', end: '23:59' } });
    await ask('One');
    await set(bob, { types: { 'club.join_request': { email: 'off', push: false } } });
    expect([await sendDue(tomorrow()), await sendDuePush(tomorrow())]).toEqual([0, 0]);
    await set(bob, { types: { 'club.join_request': { email: 'now', push: true } } });
    await ask('Two');
    await set(bob, { pauseEmail: true, pausePush: true });
    expect([await sendDue(tomorrow()), await sendDuePush(tomorrow())]).toEqual([0, 0]);
    await set(bob, { pauseEmail: false, pausePush: false });
    await ask('Three');
    expect([await sendDue(tomorrow()), await sendDuePush(tomorrow())]).toEqual([1, 1]);
    expect([mail.sent.map((m) => m.subject), popped]).toEqual([['Three'], ['Three']]);
  });

  it('“Pause all email” holds the summary of what was over the hourly number too', async () => {
    const [n] = await ask('One of many');
    await db.update(schema.notificationDeliveries).set({ state: 'deferred' }).where(eq(schema.notificationDeliveries.notificationId, n!.id));
    await set(bob, { pauseEmail: true });
    expect(await sendSummaries(summaryTime())).toBe(0);
    expect(mail.sent).toEqual([]);
  });

  it('a summary leaves out a request someone else answered', async () => {
    await set(bob, { types: { 'club.join_request': { email: 'daily' } } });
    await call(cat, 'POST', '/api/orgs/arklug/join', {});
    const asked = (await db.select().from(schema.orgJoinRequests).get())!;
    await ask('Still waiting');
    expect((await call(ann, 'POST', `/api/orgs/arklug/join-requests/${asked.id}/approve`)).statusCode).toBe(200);
    expect(await sendSummaries(summaryTime())).toBe(1);
    expect(mail.sent[0]!.items.map((i) => i.title)).toEqual(['Still waiting']);
  });

  it('an account kept after all: “will be deleted” no longer stands beside it', async () => {
    await requestDeletion((await db.select().from(schema.users).where(eq(schema.users.id, bob.id)).get())!);
    expect(await cancelDeletionOnSignIn(bob.id)).toBe(true);
    const login = await app.inject({ method: 'POST', url: '/api/auth/password/login', payload: { email: 'bob@example.com', password: 'correct horse battery' } });
    const sc = login.headers['set-cookie'];
    bob = { id: bob.id, cookie: Array.isArray(sc) ? sc.join('; ') : sc! };
    expect((await items(bob, 'account.deletion_scheduled'))[0]).toMatchObject({ outcome: 'gone', readAt: expect.any(Number) });
    expect((await items(bob, 'account.deletion_cancelled'))[0]).toMatchObject({ outcome: null, readAt: null });
    expect((await count(bob)).unread).toBe(1);
  });

  it('a club restored: “was deleted” closes for its members', async () => {
    expect((await call(ann, 'DELETE', '/api/orgs/arklug', { confirm: 'ArkLUG', catalog: 'takedown' })).statusCode).toBe(200);
    expect(await count(bob)).toMatchObject({ unread: 1 });
    expect((await call(ann, 'POST', '/api/orgs/arklug/restore')).statusCode).toBe(200);
    expect((await items(bob, 'club.deleted'))[0]).toMatchObject({ outcome: 'gone' });
    expect((await items(bob, 'club.restored'))[0]).toMatchObject({ readAt: null, link: '/orgs/arklug' });
    expect(await count(bob)).toMatchObject({ unread: 1 });
  });

  it('let in on their request, or by an open door: an invite to the same club stops waiting', async () => {
    const invite = () => call(ann, 'POST', '/api/orgs/arklug/invites', { email: 'Cat@example.com', role: 'member' });
    const waiting = async () => ((await call(cat, 'GET', '/api/me/org-invites')).json() as { invites: unknown[] }).invites.length;
    await call(cat, 'POST', '/api/orgs/arklug/join', {});
    expect((await invite()).statusCode).toBe(200);
    expect(await waiting()).toBe(1);
    const asked = (await db.select().from(schema.orgJoinRequests).get())!;
    await call(ann, 'POST', `/api/orgs/arklug/join-requests/${asked.id}/approve`);
    expect(await waiting()).toBe(0);
    expect((await items(cat, 'club.invite'))[0]).toMatchObject({ outcome: 'accepted', link: '/orgs/arklug' });
    expect(await count(cat)).toMatchObject({ waiting: 0 });

    await call(ann, 'DELETE', `/api/orgs/arklug/members/${cat.id}`);
    expect((await invite()).statusCode).toBe(200);
    await call(ann, 'PATCH', '/api/orgs/arklug', { joinPolicy: 'open' });
    expect((await call(cat, 'POST', '/api/orgs/arklug/join', {})).json()).toMatchObject({ status: 'member' });
    expect(await waiting()).toBe(0);
    expect(await count(cat)).toMatchObject({ waiting: 0 });
  });

  it('an invite to an address the person hasn’t confirmed is left as it is', async () => {
    expect((await call(ann, 'POST', '/api/orgs/arklug/invites', { email: 'cat@example.com', role: 'member' })).statusCode).toBe(200);
    await db.update(schema.users).set({ emailProvenAt: null }).where(eq(schema.users.id, cat.id));
    await call(ann, 'PATCH', '/api/orgs/arklug', { joinPolicy: 'open' });
    expect((await call(cat, 'POST', '/api/orgs/arklug/join', {})).json()).toMatchObject({ status: 'member' });
    expect(await db.select().from(schema.orgInvites).all()).toHaveLength(1);
  });

  it('a pop-up about an invite opens where it is answered, not a page that isn’t theirs yet', () => {
    const n = { id: 'n', title: 't', body: '', link: '/editor/l1' };
    for (const subjectKind of ['layout_invite', 'module_invite', 'part_invite', 'org_invite', 'layout_transfer']) expect(payloadFor({ ...n, subjectKind }).link).toBe('/notifications');
    expect(payloadFor({ ...n, subjectKind: 'layout' }).link).toBe('/editor/l1');
    expect(payloadFor({ ...n, subjectKind: null, link: null }).link).toBe('/notifications');
  });

  describe('downloads', () => {
    const ready = async (who: Who) => (await items(who, 'account.export_ready'))[0];

    it('a club’s opens the club’s page that has it', async () => {
      expect((await call(ann, 'POST', '/api/orgs/arklug/exports')).statusCode).toBe(202);
      await settleExports();
      expect(await ready(ann)).toMatchObject({ title: 'The data download you asked for is ready', link: '/orgs/arklug/admin?tab=settings#club-data' });
    });

    it('fetched, or past its date: “is ready” stops waiting', async () => {
      await call(bob, 'POST', '/api/me/privacy/exports');
      await call(cat, 'POST', '/api/me/privacy/exports');
      await settleExports();
      expect(await ready(bob)).toMatchObject({ readAt: null, link: '/profile#my-data' });
      const { exports } = (await call(bob, 'GET', '/api/me/privacy/exports')).json() as { exports: { downloadUrl: string }[] };
      expect((await call(bob, 'GET', exports[0]!.downloadUrl)).statusCode).toBe(200);
      expect(await ready(bob)).toMatchObject({ readAt: expect.any(Number), outcome: 'gone' });
      expect(await ready(cat)).toMatchObject({ readAt: null });
      await privacyTick(new Date(Date.now() + 30 * 24 * 3600_000));
      const row = (await db.select().from(schema.notifications).where(eq(schema.notifications.userId, cat.id)).all()).find((n) => n.type === 'account.export_ready');
      expect(row).toMatchObject({ outcome: 'gone' });
    });

    it('one the server didn’t finish says so, to ask again', async () => {
      await db.insert(schema.dataExports).values({ id: 'e1', subjectKind: 'user', subjectId: bob.id, requestedBy: bob.id, reason: 'self', status: 'building', createdAt: new Date() });
      expect(await failInterruptedExports()).toBe(1);
      expect(await ready(bob)).toMatchObject({ title: 'Your data download could not be made', readAt: null });
    });
  });
});
