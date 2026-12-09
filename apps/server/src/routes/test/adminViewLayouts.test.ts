// A site admin can look at any layout, read only: the layout's details, its snapshot and
// the live connection, and nothing else. Invisible in presence; one audit event (only
// Admin › Audit shows it), no notice to the owner. A normal role always wins.

import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachUser } from '../../auth/cookie.js';
import { registerApiRoutes } from '../all.js';
import { closeAll } from '../../events/hub.js';
import { docHub } from '../../ws/docHub.js';
import { resetAdminViewThrottle } from '../../audit/adminView.js';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { Peer } from './wsPeer.js';

type Who = { cookie: string; id: string };
let app: FastifyInstance;
let port: number;
let admin: Who;
let owner: Who;
let other: Who;
let clubMember: Who;
let personal: string;
let club: string;

const call = (who: Who, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: { cookie: who.cookie }, ...(payload ? { payload } : {}) });
const views = () => db.select().from(schema.auditEvents).where(eq(schema.auditEvents.eventType, 'admin_layout_view')).all();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  resetDb();
  app = Fastify();
  await app.register(cookie);
  app.addHook('preHandler', attachUser);
  await registerApiRoutes(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;
  admin = await loginAs(app, 'av-admin@example.com');
  owner = await loginAs(app, 'av-owner@example.com');
  other = await loginAs(app, 'av-other@example.com');
  clubMember = await loginAs(app, 'av-club@example.com');
  await db.update(schema.users).set({ isGlobalAdmin: true }).where(eq(schema.users.id, admin.id));
  const now = new Date();
  const orgId = randomUUID();
  await db.insert(schema.orgs).values({ id: orgId, name: 'AV Club', slug: 'av-club', createdAt: now, createdBy: clubMember.id });
  await db.insert(schema.orgMembers).values({ orgId, userId: clubMember.id, role: 'admin', joinedAt: now });
  personal = (await call(owner, 'POST', '/api/layouts', { title: 'Private one' })).json().id as string;
  club = (await call(clubMember, 'POST', '/api/layouts', { title: 'Club one', orgSlug: 'av-club' })).json().id as string;
});
afterAll(async () => {
  closeAll();
  await app.close();
});
beforeEach(() => {
  resetAdminViewThrottle();
  db.delete(schema.auditEvents).where(eq(schema.auditEvents.eventType, 'admin_layout_view')).run();
});

/** A raw websocket with the messages it receives kept. */
function raw(who: Who, id: string): Promise<{ ws: WebSocket; closed: Promise<[number, string]> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/layout/${id}`, { headers: { cookie: who.cookie } });
  ws.on('error', () => {});
  const closed = new Promise<[number, string]>((r) => ws.once('close', (c, reason) => r([c, reason.toString()])));
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ws, closed }));
    ws.once('error', reject);
  });
}

describe('who gets the admin view', () => {
  it('gives a site admin viewer access to a personal and a club layout, flagged', async () => {
    for (const id of [personal, club]) {
      const res = await call(admin, 'GET', `/api/layouts/${id}`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ role: 'viewer', adminView: true });
      expect((await call(admin, 'GET', `/api/layouts/${id}/snapshot`)).statusCode).toBe(200);
    }
  });

  it('gives a non-admin nothing on someone else’s layout (REST and live)', async () => {
    for (const id of [personal, club]) {
      expect((await call(other, 'GET', `/api/layouts/${id}`)).statusCode).toBe(404);
      expect((await call(other, 'GET', `/api/layouts/${id}/snapshot`)).statusCode).toBe(404);
      const c = await raw(other, id);
      expect(await c.closed).toEqual([4404, 'not_found']);
    }
    expect(views()).toHaveLength(0);
  });

  it('keeps a normal role: an admin who owns a layout gets owner, no banner flag, no audit', async () => {
    const mine = (await call(admin, 'POST', '/api/layouts', { title: 'Admin’s own' })).json().id as string;
    const res = (await call(admin, 'GET', `/api/layouts/${mine}`)).json();
    expect(res.role).toBe('owner');
    expect(res.adminView).toBeUndefined();
    expect(views()).toHaveLength(0);
    const p = new Peer(port, mine, admin.cookie, new Y.Doc());
    await p.synced;
    await p.leave();
    expect(views()).toHaveLength(0);
    await call(admin, 'DELETE', `/api/layouts/${mine}`);
  });

  it('keeps a shared role too: an admin invited as editor is an editor', async () => {
    const shared = (await call(owner, 'POST', '/api/layouts', { title: 'Shared with admin' })).json().id as string;
    await db.insert(schema.layoutCollaborators).values({ layoutId: shared, userId: admin.id, role: 'editor', addedAt: new Date() });
    const res = (await call(admin, 'GET', `/api/layouts/${shared}`)).json();
    expect(res.role).toBe('editor');
    expect(res.adminView).toBeUndefined();
  });

  it('opens a layout whose owner is in the deletion grace period', async () => {
    await db.update(schema.users).set({ deletionRequestedAt: new Date(), deletionDueAt: new Date(Date.now() + 86_400_000) }).where(eq(schema.users.id, owner.id));
    try {
      expect((await call(admin, 'GET', `/api/layouts/${personal}`)).json()).toMatchObject({ role: 'viewer', adminView: true });
      const p = new Peer(port, personal, admin.cookie, new Y.Doc());
      await p.synced;
      await p.leave();
    } finally {
      await db.update(schema.users).set({ deletionRequestedAt: null, deletionDueAt: null }).where(eq(schema.users.id, owner.id));
    }
  });

  it('answers 404 for a layout that does not exist, even to an admin', async () => {
    expect((await call(admin, 'GET', '/api/layouts/nope')).statusCode).toBe(404);
  });
});

describe('REST: nothing changes through an admin view', () => {
  it('refuses rename, delete, sharing, invites, copy, versions and shared-module changes', async () => {
    const attempts: [Parameters<typeof call>[1], string, Record<string, unknown>?][] = [
      ['PATCH', `/api/layouts/${personal}`, { title: 'hijacked' }],
      ['DELETE', `/api/layouts/${personal}`],
      ['POST', `/api/layouts/${personal}/public-share`],
      ['DELETE', `/api/layouts/${personal}/public-share`],
      ['POST', `/api/layouts/${personal}/invites`, { email: 'x@example.com', role: 'editor' }],
      ['PATCH', `/api/layouts/${personal}/collaborators/${other.id}`, { role: 'editor' }],
      ['DELETE', `/api/layouts/${personal}/collaborators/${other.id}`],
      ['POST', `/api/layouts/${personal}/copy`, {}],
      ['POST', `/api/layouts/${personal}/versions`, { reason: 'x' }],
      ['POST', `/api/layouts/${personal}/transfer`, { toEmail: 'x@example.com' }],
      ['POST', `/api/layouts/${personal}/shared-modules/apply-all`],
      ['POST', `/api/layouts/${club}/public-share`],
      ['PATCH', `/api/layouts/${club}`, { title: 'hijacked' }],
      ['DELETE', `/api/layouts/${club}`],
    ];
    for (const [m, url, body] of attempts) {
      const res = await call(admin, m, url, body);
      expect([403, 404], `${m} ${url} -> ${res.statusCode}`).toContain(res.statusCode);
    }
    const t = (id: string) => db.select({ t: schema.layouts.title }).from(schema.layouts).where(eq(schema.layouts.id, id)).get();
    expect((await t(personal))?.t).toBe('Private one');
    expect((await t(club))?.t).toBe('Club one');
    expect(db.select().from(schema.layouts).where(eq(schema.layouts.ownerUserId, admin.id)).all().filter((l) => l.title !== 'Admin’s own')).toHaveLength(0);
  });
});

describe('live: an admin view only reads', () => {
  it('drops a Yjs update, a step 2, an awareness update and unknown message types', async () => {
    const o = new Peer(port, personal, owner.cookie, new Y.Doc());
    await o.synced;
    const session = docHub.peek(personal)!;
    const beforeState = Y.encodeStateVector(session.doc);
    const updatesBefore = db.select().from(schema.layoutUpdates).where(eq(schema.layoutUpdates.layoutId, personal)).all().length;
    const peopleBefore = [...session.awareness.getStates().keys()].length;

    const a = await raw(admin, personal);
    const bad = new Y.Doc();
    bad.getMap('meta').set('title', 'hacked');
    const update = Y.encodeStateAsUpdate(bad);
    const send = (build: (e: encoding.Encoder) => void) => {
      const e = encoding.createEncoder();
      build(e);
      a.ws.send(encoding.toUint8Array(e));
    };
    send((e) => { encoding.writeVarUint(e, 0); syncProtocol.writeUpdate(e, update); });
    send((e) => { encoding.writeVarUint(e, 0); encoding.writeVarUint(e, syncProtocol.messageYjsSyncStep2); encoding.writeVarUint8Array(e, update); });
    const mine = new Awareness(new Y.Doc());
    mine.setLocalState({ user: { id: admin.id, name: 'Admin', color: '#f00' }, cursor: { x: 1, y: 2 } });
    send((e) => { encoding.writeVarUint(e, 1); encoding.writeVarUint8Array(e, encodeAwarenessUpdate(mine, [mine.clientID])); });
    for (const type of [2, 3, 4, 5, 99]) send((e) => { encoding.writeVarUint(e, type); encoding.writeVarUint8Array(e, update); });
    await wait(250);

    expect(Y.encodeStateVector(session.doc)).toEqual(beforeState);
    expect(session.doc.getMap('meta').get('title')).not.toBe('hacked');
    expect(db.select().from(schema.layoutUpdates).where(eq(schema.layoutUpdates.layoutId, personal)).all().length).toBe(updatesBefore);
    // No presence entry for the admin, nobody sees them; and nothing closed the owner.
    expect([...session.awareness.getStates().values()].some((s) => (s as { user?: { id?: string } }).user?.id === admin.id)).toBe(false);
    expect([...session.awareness.getStates().keys()].length).toBe(peopleBefore);
    expect(session.clientUsers.size).toBe(1);
    a.ws.close();
    await a.closed;
    await o.leave();
  });

  it('still reads: the admin receives the layout (sync step 2)', async () => {
    const d = new Y.Doc();
    const p = new Peer(port, club, admin.cookie, d);
    await p.synced;
    await p.leave();
  });

  it('is not counted against the live editors limit and takes no editor’s place', async () => {
    db.insert(schema.limitOverrides)
      .values({ subjectKind: 'user', subjectId: owner.id, limits: JSON.stringify({ liveEditorsPerLayout: 1 }), updatedAt: new Date() })
      .onConflictDoUpdate({ target: [schema.limitOverrides.subjectKind, schema.limitOverrides.subjectId], set: { limits: JSON.stringify({ liveEditorsPerLayout: 1 }) } })
      .run();
    const { invalidateLimitCaches } = await import('../../limits/limits.js');
    invalidateLimitCaches();
    try {
      const o = new Peer(port, personal, owner.cookie, new Y.Doc());
      await o.synced;
      const a = new Peer(port, personal, admin.cookie, new Y.Doc());
      await a.synced;
      await a.leave();
      await o.leave();
    } finally {
      db.delete(schema.limitOverrides).where(eq(schema.limitOverrides.subjectId, owner.id)).run();
      invalidateLimitCaches();
    }
  });

  it('gives the demo account no admin view, even if its row carries the admin flag', async () => {
    const demo = await loginAs(app, 'av-demo@example.com');
    await db.update(schema.users).set({ isGlobalAdmin: true, isDemoAccount: true }).where(eq(schema.users.id, demo.id));
    expect((await call(demo, 'GET', `/api/layouts/${personal}`)).statusCode).toBe(404);
    const c = await raw(demo, personal);
    expect(await c.closed).toEqual([4404, 'not_found']);
  });

  it('closes when the admin flag is taken away', async () => {
    const other2 = await loginAs(app, 'av-brief@example.com');
    await db.update(schema.users).set({ isGlobalAdmin: true }).where(eq(schema.users.id, other2.id));
    const c = await raw(other2, personal);
    await db.update(schema.users).set({ isGlobalAdmin: false }).where(eq(schema.users.id, other2.id));
    const { notifyAccessChanged } = await import('../../ws/liveAccess.js');
    notifyAccessChanged({ userId: other2.id });
    expect((await c.closed)[0]).toBe(4404);
  });
});

describe('audit and notices', () => {
  it('writes one audit event per view (throttled across reloads and reconnects), with actor, layout and owner', async () => {
    await call(admin, 'GET', `/api/layouts/${personal}`);
    await call(admin, 'GET', `/api/layouts/${personal}/snapshot`);
    for (let i = 0; i < 3; i++) {
      const p = new Peer(port, personal, admin.cookie, new Y.Doc());
      await p.synced;
      await p.leave();
    }
    const rows = views();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: admin.id, resourceKind: 'layout', resourceId: personal, layoutId: null });
    expect(JSON.parse(rows[0]!.payload)).toMatchObject({ title: 'Private one', ownerUserId: owner.id, ownerOrgId: null });
    // Another layout is another event; a club layout names the club.
    await call(admin, 'GET', `/api/layouts/${club}`);
    const clubRow = views().find((r) => r.resourceId === club)!;
    expect(JSON.parse(clubRow.payload).ownerOrgId).toBeTruthy();
    expect(views()).toHaveLength(2);
  });

  it('shows up in Admin › Audit, but not in the owner’s layout history, and sends the owner nothing', async () => {
    const notesBefore = db.select().from(schema.notifications).where(eq(schema.notifications.userId, owner.id)).all().length;
    await call(admin, 'GET', `/api/layouts/${personal}`);
    const p = new Peer(port, personal, admin.cookie, new Y.Doc());
    await p.synced;
    await p.leave();
    const log = (await call(admin, 'GET', '/api/admin/audit?limit=20')).json() as { events: { eventType: string; resourceId: string | null }[] };
    expect(log.events.some((e) => e.eventType === 'admin_layout_view' && e.resourceId === personal)).toBe(true);
    const history = (await call(owner, 'GET', `/api/layouts/${personal}/audit`)).json() as { events: { eventType: string }[] };
    expect(history.events.some((e) => e.eventType === 'admin_layout_view')).toBe(false);
    const generic = (await call(owner, 'GET', `/api/audit?kind=layout&id=${personal}`)).json() as { events: { eventType: string }[] };
    expect(generic.events.some((e) => e.eventType === 'admin_layout_view')).toBe(false);
    expect(db.select().from(schema.notifications).where(eq(schema.notifications.userId, owner.id)).all().length).toBe(notesBefore);
    // Nor does the view mark the layout as just opened or visited.
    expect(db.select().from(schema.layoutVisits).where(and(eq(schema.layoutVisits.layoutId, personal), eq(schema.layoutVisits.userId, admin.id))).all()).toHaveLength(0);
  });
});
