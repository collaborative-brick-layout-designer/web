// A move and its log entry are two messages. Over real sockets: when the
// move is refused, the entry already on its way behind it isn't read, and a
// connection that comes back with the page's old copy (both in one sync
// step 2) is refused whole. Nothing of either is applied, waits or is stored.

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRecordMaps, OPS_LOG_KEY, OPS_SESSIONS_KEY, readRecordsFromDoc, TRAINS_KEY, writeRecord } from '@cld/ydoc';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { passwordRoutes } from '../auth/password.js';
import { currentDocBytes, layoutRoutes } from '../layouts.js';
import { wsRoutes } from '../ws.js';
import { docHub } from '../../ws/docHub.js';
import { pendingBytes } from '../../ws/pending.js';
import { Peer } from './wsPeer.js';

describe('a move the session doesn’t allow, with its log entry behind it', () => {
  let app: FastifyInstance;
  let port: number;
  let id: string;

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    resetDb();
    app = Fastify();
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    for (const r of [passwordRoutes, layoutRoutes, wsRoutes]) await app.register(r);
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await docHub.close(id);
    await app.close();
  });

  it('leaves nothing behind, sent at once or again after coming back', async () => {
    const host = await loginAs(app, 'moves-host@example.com');
    const ed = await loginAs(app, 'moves-ed@example.com');
    id = ((await app.inject({ method: 'POST', url: '/api/layouts', headers: { cookie: host.cookie }, payload: { title: 'Yard' } })).json() as { id: string }).id;
    db.insert(schema.layoutCollaborators).values({ layoutId: id, userId: ed.id, role: 'editor', addedAt: new Date() }).run();
    const room = await docHub.getOrCreate(id);
    const at = (s: number) => ({ brick: 'b1', from: 0, to: 1, s, facing: 'to' });
    room.doc.transact(() => {
      ensureRecordMaps(room.doc);
      writeRecord(room.doc, TRAINS_KEY, { id: 'cut-1', cut: true, units: [], position: at(1) });
      writeRecord(room.doc, OPS_SESSIONS_KEY, { id: 's1', name: 'S', status: 'running', layout: id, host: host.id, crew: [], startedAt: 1 });
    });
    await room.flushBatch();
    const stored = async () => {
      const d = new Y.Doc();
      const row = db.select().from(schema.layouts).where(eq(schema.layouts.id, id)).get()!;
      Y.applyUpdate(d, row.docSnapshot as Uint8Array);
      for (const u of db.select().from(schema.layoutUpdates).where(eq(schema.layoutUpdates.layoutId, id)).all()) Y.applyUpdate(d, u.updateBytes as Uint8Array);
      return { trains: readRecordsFromDoc(d, TRAINS_KEY), log: readRecordsFromDoc(d, OPS_LOG_KEY), waiting: pendingBytes(d) };
    };
    const before = await stored();
    expect(before).toMatchObject({ trains: [{ id: 'cut-1', position: at(1) }], log: [], waiting: 0 });
    const nothing = async () => {
      expect(readRecordsFromDoc(room.doc, OPS_LOG_KEY)).toEqual([]);
      expect(readRecordsFromDoc(room.doc, TRAINS_KEY)).toEqual(before.trains);
      expect([pendingBytes(room.doc), room.held.count]).toEqual([0, 0]);
      await room.flushBatch();
      expect(await stored()).toEqual(before);
      expect(Buffer.from(await currentDocBytes(id, new Uint8Array())).includes('log-1')).toBe(false);
    };

    const doc = new Y.Doc();
    const first = new Peer(port, id, ed.cookie, doc, 'Mozilla/5.0');
    await first.synced;
    doc.transact(() => writeRecord(doc, TRAINS_KEY, { id: 'cut-1', position: at(9) }));
    doc.transact(() => writeRecord(doc, OPS_LOG_KEY, { id: 'log-1', session: 's1', at: 2, by: ed.id, kind: 'move', what: 'cut-1', from: at(1), to: at(9), note: '' }));
    expect(first.sent.filter((s) => s.kind === 'update')).toHaveLength(2);
    expect(await first.closed).toEqual([1008, 'ops_refused']);
    await nothing();

    // The same copy again: all of it in one sync step 2.
    const again = new Peer(port, id, ed.cookie, doc, 'Mozilla/5.0');
    expect(await again.closed).toEqual([1008, 'ops_refused']);
    await nothing();
  });
});
