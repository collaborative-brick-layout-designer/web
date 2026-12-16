// A site admin can look at a layout in Recently deleted too (Aaron, 2026-12-15): read only,
// one audit event per look (throttled, as for a live layout), no restore. Nobody else can.

import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachUser } from '../../auth/cookie.js';
import { registerApiRoutes } from '../all.js';
import { closeAll } from '../../events/hub.js';
import { noteAdminTrashView, resetAdminViewThrottle } from '../../audit/adminView.js';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';

type Who = { cookie: string; id: string };
let app: FastifyInstance;
let admin: Who;
let owner: Who;
let other: Who;
let clubMember: Who;
let personalTrash: string;
let personalLayout: string;
let clubTrash: string;
let moduleTrash: string;

const call = (who: Who, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: { cookie: who.cookie }, ...(payload ? { payload } : {}) });
const views = () => db.select().from(schema.auditEvents).where(eq(schema.auditEvents.eventType, 'admin_layout_view')).all();

beforeAll(async () => {
  resetDb();
  app = Fastify();
  await app.register(cookie);
  app.addHook('preHandler', attachUser);
  await registerApiRoutes(app);
  await app.ready();
  admin = await loginAs(app, 'tv-admin@example.com');
  owner = await loginAs(app, 'tv-owner@example.com');
  other = await loginAs(app, 'tv-other@example.com');
  clubMember = await loginAs(app, 'tv-club@example.com');
  await db.update(schema.users).set({ isGlobalAdmin: true }).where(eq(schema.users.id, admin.id));
  const now = new Date();
  const orgId = randomUUID();
  await db.insert(schema.orgs).values({ id: orgId, name: 'TV Club', slug: 'tv-club', createdAt: now, createdBy: clubMember.id });
  await db.insert(schema.orgMembers).values({ orgId, userId: clubMember.id, role: 'admin', joinedAt: now });
  personalLayout = (await call(owner, 'POST', '/api/layouts', { title: 'Deleted town' })).json().id as string;
  personalTrash = (await call(owner, 'DELETE', `/api/layouts/${personalLayout}`)).json().trashId as string;
  const club = (await call(clubMember, 'POST', '/api/layouts', { title: 'Deleted club yard', orgSlug: 'tv-club' })).json().id as string;
  clubTrash = (await call(clubMember, 'DELETE', `/api/layouts/${club}`)).json().trashId as string;
  // A module in Recently deleted is not a layout: never served here.
  moduleTrash = randomUUID();
  await db.insert(schema.trashItems).values({
    id: moduleTrash, kind: 'module', itemId: randomUUID(), title: 'Deleted module', ownerUserId: owner.id, ownerOrgId: null,
    deletedBy: owner.id, deletedAt: now, purgeAt: new Date(now.getTime() + 86_400_000), payload: Buffer.from([]), bytes: 0,
  });
  expect(personalTrash).toBeTruthy();
  expect(clubTrash).toBeTruthy();
});
afterAll(async () => {
  closeAll();
  await app.close();
});
beforeEach(() => {
  resetAdminViewThrottle();
  db.delete(schema.auditEvents).where(eq(schema.auditEvents.eventType, 'admin_layout_view')).run();
});

describe('Admin › Layouts › Recently deleted', () => {
  it('lists every deleted layout across people and clubs, newest first, with owner and who deleted it', async () => {
    const res = await call(admin, 'GET', '/api/admin/trashed-layouts');
    expect(res.statusCode).toBe(200);
    const body = res.json() as { layouts: { id: string; title: string; ownerUserEmail: string | null; ownerOrgName: string | null; deletedBy: string | null }[]; total: number };
    expect(body.total).toBe(2);
    expect(body.layouts.map((l) => l.id)).toEqual([clubTrash, personalTrash]);
    expect(body.layouts[0]).toMatchObject({ title: 'Deleted club yard', ownerOrgName: 'TV Club' });
    expect(body.layouts[1]).toMatchObject({ title: 'Deleted town', ownerUserEmail: 'tv-owner@example.com', layoutId: personalLayout });
    expect(body.layouts[1]!.deletedBy).toBeTruthy();
  });

  it('searches by title', async () => {
    const body = (await call(admin, 'GET', '/api/admin/trashed-layouts?q=yard')).json() as { layouts: { id: string }[]; total: number };
    expect(body.total).toBe(1);
    expect(body.layouts[0]!.id).toBe(clubTrash);
  });

  it('is for site admins only, even for the layout’s own owner', async () => {
    for (const who of [owner, other, clubMember]) {
      expect((await call(who, 'GET', '/api/admin/trashed-layouts')).statusCode).toBe(403);
      expect((await call(who, 'GET', `/api/admin/trashed-layouts/${personalTrash}`)).statusCode).toBe(403);
      expect((await call(who, 'GET', `/api/admin/trashed-layouts/${personalTrash}/snapshot`)).statusCode).toBe(403);
    }
    expect(views()).toHaveLength(0);
  });
});

describe('looking at one', () => {
  it('serves its details and its document, read as a Yjs update', async () => {
    const meta = await call(admin, 'GET', `/api/admin/trashed-layouts/${personalTrash}`);
    expect(meta.statusCode).toBe(200);
    expect(meta.json()).toMatchObject({ layout: { id: personalTrash, title: 'Deleted town', ownerUserEmail: 'tv-owner@example.com' } });
    const snap = await call(admin, 'GET', `/api/admin/trashed-layouts/${personalTrash}/snapshot`);
    expect(snap.statusCode).toBe(200);
    expect(snap.headers['content-type']).toBe('application/octet-stream');
    const doc = new Y.Doc();
    expect(() => Y.applyUpdate(doc, new Uint8Array(snap.rawPayload))).not.toThrow();
  });

  it('answers 404 for a module in Recently deleted and for an id that does not exist', async () => {
    for (const id of [moduleTrash, randomUUID()]) {
      expect((await call(admin, 'GET', `/api/admin/trashed-layouts/${id}`)).statusCode).toBe(404);
      expect((await call(admin, 'GET', `/api/admin/trashed-layouts/${id}/snapshot`)).statusCode).toBe(404);
    }
    expect(views()).toHaveLength(0);
  });

  it('writes one audit event per look (throttled), naming the layout, its owner and that it was deleted', async () => {
    await call(admin, 'GET', `/api/admin/trashed-layouts/${clubTrash}/snapshot`);
    await call(admin, 'GET', `/api/admin/trashed-layouts/${clubTrash}/snapshot`);
    const rows = views();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: admin.id, resourceKind: 'layout' });
    expect(JSON.parse(rows[0]!.payload as string)).toMatchObject({ title: 'Deleted club yard', clubName: 'TV Club', trashed: true });
    // After the window, a new look is logged again.
    expect(await noteAdminTrashView(admin.id, clubTrash, Date.now() + 11 * 60 * 1000)).toBe(true);
  });

  it('changes nothing: the item is still in its owner’s Recently deleted, and the layout is not back', async () => {
    await call(admin, 'GET', `/api/admin/trashed-layouts/${personalTrash}/snapshot`);
    const mine = (await call(owner, 'GET', '/api/trash')).json() as { items: { id: string }[] };
    expect(mine.items.map((i) => i.id)).toContain(personalTrash);
    expect((await call(owner, 'GET', `/api/layouts/${personalLayout}`)).statusCode).toBe(404);
    // And no restore for the admin through the owner's own route.
    expect((await call(admin, 'POST', `/api/trash/${personalTrash}/restore`)).statusCode).toBe(404);
  });
});
