// A layout's original files are known by name: what a desktop publishes,
// saves or sends live with where a file was is kept and given out with the
// file's name, on every way out. A live desktop keeps its own undo, isn't
// answered with an edit, and everyone still reads modules one by one.
// Layouts stored before are given out so too, and stored so once edited.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import { deflateRawSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultLayoutDoc, decodeDoc, encodeDoc, readSidecarCache, sidecarBlobHash, writeSidecarCache } from '@cld/ydoc';
import { getPlatformSettings, PLATFORM_SETTINGS_ID } from '../../auth/platformSettings.js';
import { attachUser } from '../../auth/cookie.js';
import { registerApiRoutes } from '../all.js';
import { closeAll } from '../../events/hub.js';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { docHub } from '../../ws/docHub.js';
import { withNames } from '../../files/originalNames.js';
import { settleExports } from '../../privacy/exports.js';
import { Peer } from './wsPeer.js';

const HERE = 'ann-computer';
const module = (id: string, sourceFile: string) => ({ id, name: `Module ${id}`, members: [], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], sourceFile });
const SIDECAR = {
  schemaVersion: 1,
  modules: [module('m1', `C:\\${HERE}\\yard.bbm`), module('m2', `/home/${HERE}/pier.bbm`), module('m3', 'https://club.example/modules/abc')],
  backgroundImage: { path: `/home/${HERE}/plan.png`, opacity: 0.5 },
};
const NAMES = ['yard.bbm', 'pier.bbm', 'https://club.example/modules/abc'];

/** A document as one was stored before. */
function oldDoc(): Y.Doc {
  const doc = createDefaultLayoutDoc();
  writeSidecarCache(doc, structuredClone(SIDECAR));
  return doc;
}
type Side = { modules: { id: string; sourceFile?: string; name: string }[]; backgroundImage?: { path?: string } };
const side = (doc: Y.Doc) => readSidecarCache(doc) as unknown as Side;
const names = (doc: Y.Doc) => side(doc).modules.map((m) => m.sourceFile);
/** The items go with the sidecar (@cld/ydoc): modules are read one by one. */
const together = (doc: Y.Doc) => doc.getMap('sidecarItems').get('__blob') === sidecarBlobHash(doc.getMap('meta').get('cache'));

describe('names of original files', () => {
  let app: FastifyInstance;
  let port: number;
  let ann: { cookie: string; id: string };
  let bea: { cookie: string; id: string };
  const call = (who: { cookie: string }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object | Buffer) =>
    app.inject({ method, url, headers: { cookie: who.cookie, ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}) }, ...(payload ? { payload } : {}) });
  const clean = (bytes: Uint8Array | string) => expect(Buffer.from(bytes as string).includes(HERE)).toBe(false);
  const stored = async (id: string) => (await db.select().from(schema.layouts).where(eq(schema.layouts.id, id)).get())!;

  beforeEach(async () => {
    resetDb();
    app = Fastify({ bodyLimit: 10 * 1024 * 1024 });
    await app.register(cookie);
    await app.register(fastifyMultipart);
    app.addHook('preHandler', attachUser);
    await registerApiRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
    ann = await loginAs(app, 'ann@example.com');
    bea = await loginAs(app, 'bea@example.com');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const l of await db.select({ id: schema.layouts.id }).from(schema.layouts).all()) await docHub.close(l.id);
    closeAll();
    await app.close();
  });

  /** A layout of Ann's, which Bea edits, stored as before this. */
  async function oldLayout(): Promise<string> {
    const { id } = (await call(ann, 'POST', '/api/layouts', { title: 'Yard' })).json() as { id: string };
    await db.update(schema.layouts).set({ docSnapshot: Buffer.from(encodeDoc(oldDoc())) }).where(eq(schema.layouts.id, id));
    await db.insert(schema.layoutCollaborators).values({ layoutId: id, userId: bea.id, role: 'editor', addedAt: new Date() });
    return id;
  }

  it('a published layout is stored with names', async () => {
    const r = await call(ann, 'POST', '/api/layouts', { title: 'Yard', sidecar: JSON.stringify(SIDECAR) });
    expect(r.statusCode, r.body).toBe(200);
    const row = await stored((r.json() as { id: string }).id);
    clean(row.docSnapshot as Uint8Array);
    clean(row.sidecarSnapshot as Uint8Array);
    expect(names(decodeDoc(row.docSnapshot as Uint8Array))).toEqual(NAMES);
  });

  it('a saved module is stored with names, and one stored before is given out with them', async () => {
    const { id } = (await call(ann, 'POST', '/api/modules', { title: 'Pier' })).json() as { id: string };
    expect((await call(ann, 'PUT', `/api/modules/${id}/snapshot`, Buffer.from(encodeDoc(oldDoc())))).statusCode).toBe(200);
    const row = (await db.select().from(schema.modules).where(eq(schema.modules.id, id)).get())!;
    clean(row.docSnapshot as Uint8Array);
    clean((await db.select().from(schema.moduleVersions).where(eq(schema.moduleVersions.moduleId, id)).get())!.docSnapshot as Uint8Array);
    // As before.
    const old = Buffer.from(encodeDoc(oldDoc()));
    await db.update(schema.modules).set({ docSnapshot: old }).where(eq(schema.modules.id, id));
    await db.update(schema.moduleVersions).set({ docSnapshot: old }).where(eq(schema.moduleVersions.moduleId, id));
    for (const url of [`/api/modules/${id}/snapshot`, `/api/modules/${id}/versions/1/snapshot`]) {
      const got = await call(ann, 'GET', url);
      clean(got.rawPayload);
      expect(names(decodeDoc(got.rawPayload))).toEqual(NAMES);
    }
  });

  it('every way a layout stored before goes out gives names', async () => {
    const id = await oldLayout();
    await call(ann, 'POST', `/api/layouts/${id}/versions`, { reason: 'manual', label: 'First' });
    await db.update(schema.layoutVersions).set({ docSnapshot: deflateRawSync(encodeDoc(oldDoc())) });
    const { versions } = (await call(ann, 'GET', `/api/layouts/${id}/versions`)).json() as { versions: { id: string }[] };
    const { token } = (await call(ann, 'POST', `/api/layouts/${id}/public-share`)).json() as { token: string };
    const before = Buffer.from((await stored(id)).docSnapshot as Uint8Array);
    expect(before.includes(HERE)).toBe(true);
    for (const url of [`/api/layouts/${id}/snapshot`, `/api/layouts/${id}/versions/${versions[0]!.id}/snapshot`, `/api/layouts/${id}/export.bbm.bld`, `/api/layouts/${id}/export.zip`, `/api/layouts/${id}/export.bld-layout`, `/api/public-layouts/${token}/snapshot`]) {
      const got = await call(url.includes('public') ? ann : bea, 'GET', url);
      expect(got.statusCode, url).toBe(200);
      clean(got.rawPayload);
    }
    expect(names(decodeDoc((await call(bea, 'GET', `/api/layouts/${id}/snapshot`)).rawPayload))).toEqual(NAMES);
    // Reading changes nothing that is stored.
    expect(Buffer.from((await stored(id)).docSnapshot as Uint8Array).equals(before)).toBe(true);
    // A copy, and the data download.
    const copy = await call(bea, 'POST', `/api/layouts/${id}/copy`, {});
    expect(copy.statusCode, copy.body).toBe(200);
    const made = (await db.select().from(schema.layouts).all()).find((l) => l.copiedFromId === id)!;
    clean(made.docSnapshot as Uint8Array);
    await call(ann, 'POST', '/api/me/privacy/exports');
    await settleExports();
    const { exports } = (await call(ann, 'GET', '/api/me/privacy/exports')).json() as { exports: { downloadUrl: string }[] };
    clean((await call(ann, 'GET', exports[0]!.downloadUrl)).rawPayload);
  });

  it('the public catalog: published with names, and a version published before is given out with them', async () => {
    await getPlatformSettings();
    await db.update(schema.platformSettings).set({ moduleCatalogEnabled: true, layoutCatalogEnabled: true, catalogReview: 'none' }).where(eq(schema.platformSettings.id, PLATFORM_SETTINGS_ID));
    const old = Buffer.from(encodeDoc(oldDoc()));
    const copyOf = async (kind: 'layout' | 'module', itemId: string) => {
      const r = await call(bea, 'POST', `/api/catalog/items/${itemId}/add`, {});
      expect(r.statusCode, r.body).toBe(201);
      const { id } = r.json() as { id: string };
      const t = kind === 'layout' ? schema.layouts : schema.modules;
      return { id, doc: (await db.select({ doc: t.docSnapshot }).from(t).where(eq(t.id, id)).get())!.doc as Uint8Array };
    };
    const items: Record<string, string> = {};
    const sources = { layout: await oldLayout(), module: ((await call(ann, 'POST', '/api/modules', { title: 'Pier' })).json() as { id: string }).id };
    await db.update(schema.modules).set({ docSnapshot: old }).where(eq(schema.modules.id, sources.module));
    for (const kind of ['layout', 'module'] as const) {
      const r = await call(ann, 'POST', '/api/catalog/submissions', { kind, sourceId: sources[kind], title: 'Pier' });
      expect(r.statusCode, r.body).toBe(201);
      items[kind] = (r.json() as { id: string }).id;
    }
    for (const v of await db.select().from(schema.catalogItemVersions).all()) clean(v.docSnapshot as Uint8Array);

    // As one published before holds it.
    await db.update(schema.catalogItemVersions).set({ docSnapshot: old });
    clean((await call(bea, 'GET', `/api/catalog/items/${items.layout}/snapshot`)).rawPayload);
    clean((await call(bea, 'GET', `/api/catalog/items/${items.layout}/download`)).rawPayload);
    clean((await copyOf('layout', items.layout!)).doc);
    const copy = await copyOf('module', items.module!);
    clean(copy.doc);
    expect(names(decodeDoc(copy.doc))).toEqual(NAMES);
    // "Get the new version".
    await db.update(schema.catalogItemVersions).set({ version: 2 }).where(eq(schema.catalogItemVersions.itemId, items.module!));
    await db.update(schema.catalogItems).set({ publicVersion: 2 }).where(eq(schema.catalogItems.id, items.module!));
    const up = await call(bea, 'POST', `/api/catalog/copies/${copy.id}/update`);
    expect(up.statusCode, up.body).toBe(200);
    clean((await db.select().from(schema.modules).where(eq(schema.modules.id, copy.id)).get())!.docSnapshot as Uint8Array);
    for (const v of await db.select().from(schema.moduleVersions).where(eq(schema.moduleVersions.moduleId, copy.id)).all()) clean(v.docSnapshot as Uint8Array);
  });

  it('sent live, everyone else and the database get the name; the sender keeps its undo and gets no edit back', async () => {
    const { id } = (await call(ann, 'POST', '/api/layouts', { title: 'Yard' })).json() as { id: string };
    await db.insert(schema.layoutCollaborators).values({ layoutId: id, userId: bea.id, role: 'editor', addedAt: new Date() });
    const a = new Peer(port, id, ann.cookie, new Y.Doc());
    const b = new Peer(port, id, bea.cookie, new Y.Doc());
    await Promise.all([a.synced, b.synced]);
    const heard: Uint8Array[] = [];
    a.doc.on('update', (_u: Uint8Array, origin: unknown) => origin === 'server' && heard.push(_u));
    const undo = new Y.UndoManager([a.doc.getMap('meta'), a.doc.getMap('sidecarItems')], { captureTimeout: 0 });
    a.doc.transact(() => writeSidecarCache(a.doc, { schemaVersion: 1, modules: [module('m1', `C:\\${HERE}\\yard.bbm`)] }));
    await vi.waitFor(() => expect(names(b.doc)).toEqual(['yard.bbm']));
    clean(Y.encodeStateAsUpdate(b.doc));
    expect(together(b.doc)).toBe(true);

    // Bea changes another module; Ann's own stays hers, and hers alone.
    b.doc.transact(() => writeSidecarCache(b.doc, { ...(readSidecarCache(b.doc) as object), modules: [...side(b.doc).modules, module('m2', 'pier.bbm')] }));
    await vi.waitFor(() => expect(side(a.doc).modules).toHaveLength(2));
    expect(together(a.doc)).toBe(true);
    // One edit reached her: Bea's. The server answered nothing itself.
    expect(heard).toHaveLength(1);
    // She renames hers, and takes it back.
    a.doc.transact(() => writeSidecarCache(a.doc, { ...(readSidecarCache(a.doc) as object), modules: side(a.doc).modules.map((m) => (m.id === 'm1' ? { ...m, name: 'Big yard' } : m)) }));
    await vi.waitFor(() => expect(side(b.doc).modules[0]!.name).toBe('Big yard'));
    undo.undo();
    await vi.waitFor(() => expect(side(b.doc).modules[0]!.name).toBe('Module m1'));
    expect(names(b.doc)).toEqual(['yard.bbm', 'pier.bbm']);
    clean(Y.encodeStateAsUpdate(b.doc));
    await docHub.peek(id)!.flushBatch();
    for (const u of await db.select().from(schema.layoutUpdates).where(eq(schema.layoutUpdates.layoutId, id)).all()) clean(u.updateBytes as Uint8Array);
    a.ws.close();
    b.ws.close();
  });

  it('a layout stored before opens with names for everyone, a page still holding the old one too, and is stored so once edited', async () => {
    const id = await oldLayout();
    // A tab from before: it has the document as it was.
    const tab = decodeDoc((await stored(id)).docSnapshot as Uint8Array);
    const a = new Peer(port, id, ann.cookie, tab);
    const b = new Peer(port, id, bea.cookie, new Y.Doc());
    await Promise.all([a.synced, b.synced]);
    for (const d of [a.doc, b.doc]) {
      await vi.waitFor(() => expect(names(d)).toEqual(NAMES));
      expect(side(d).backgroundImage?.path).toBe('plan.png');
      expect(together(d)).toBe(true);
    }
    clean(Y.encodeStateAsUpdate(b.doc));
    // The first edit takes the names along to the database: a restart before the next save has both.
    b.doc.getMap('meta').set('comment', 'edited');
    await vi.waitFor(() => expect(a.doc.getMap('meta').get('comment')).toBe('edited'));
    const room = docHub.peek(id)!;
    await room.flushBatch();
    const again = new Y.Doc();
    Y.applyUpdate(again, (await stored(id)).docSnapshot as Uint8Array);
    for (const u of await db.select().from(schema.layoutUpdates).where(eq(schema.layoutUpdates.layoutId, id)).all()) Y.applyUpdate(again, u.updateBytes as Uint8Array);
    expect(names(again)).toEqual(NAMES);
    expect(again.getMap('meta').get('comment')).toBe('edited');
    await room.flushSnapshot();
    clean((await stored(id)).docSnapshot as Uint8Array);
    a.ws.close();
    b.ws.close();
  });

  it('a document with nothing to cut is given out as it is', () => {
    const doc = createDefaultLayoutDoc();
    writeSidecarCache(doc, { schemaVersion: 1, modules: [module('m1', 'yard.bbm')], backgroundImage: { path: 'plan.png' } });
    const bytes = encodeDoc(doc);
    expect(withNames(bytes)).toBe(bytes);
    expect(withNames(new Uint8Array([1, 2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
  });
});
