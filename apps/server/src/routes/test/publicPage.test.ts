// The public page (/p/:token) gets what it shows: its sheets as they are
// drawn, labels, modules, the venue's plan and saved views, in a document
// built for it (share/publicPage.ts).

import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { readBbm, type Sidecar } from '@cld/bbm';
import type { Layer, LayerBrick, LayerText } from '@cld/model';
import { createDefaultLayoutDoc, decodeDoc, docToBbm, encodeDoc, exportSidecarFromDoc, importSidecarIntoDoc, seedFromBbm } from '@cld/ydoc';
import { db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { attachUser } from '../../auth/cookie.js';
import { passwordRoutes } from '../auth/password.js';
import { layoutRoutes } from '../layouts.js';
import { publishedDoc } from '../catalogDocs.js';
import { publicPageFor } from '../../share/publicPage.js';

const FORDYCE = readFileSync(new URL('../../../../../packages/bbm/tests/fixtures/fordyce-2026.bbm', import.meta.url), 'utf8');
const LIB = '11111111-2222-4333-8444-555555555555';

/** A layout with something of every kind in it. Text that starts with "extra-" is not on the page. */
function layout(): Y.Doc {
  const map = readBbm(FORDYCE).map;
  Object.assign(map, { author: 'extra-author', lug: 'extra-lug', event: 'extra-event', comment: 'extra-comment' });
  map.exportInfo.exportPath = 'extra-path';
  const bricks = map.layers.find((l): l is LayerBrick => l.type === 'brick' && l.bricks.length > 3)!;
  const text = (id: string, words: string, visible: boolean): LayerText => ({
    id,
    type: 'text',
    name: 'extra-sheet-name',
    visible,
    transparency: 100,
    hullProperties: { isVisible: false, hullColor: { kind: 'known', name: 'Black' }, hullThickness: 1 },
    groups: [],
    textCells: [{ id: `${id}-t`, displayArea: { x: 0, y: 0, width: 10, height: 5 }, myGroup: '', text: words, orientation: 0, fontColor: { kind: 'known', name: 'Black' }, font: { family: 'Arial', size: 12, style: 'Regular' }, textAlignment: 'Center' }],
  });
  map.layers.push(text('shown', 'Welcome', true), text('in-a-view', 'Yard limits', false), text('off', 'extra-off', false));
  const off: LayerBrick = { ...bricks, id: 'parts-off', visible: false, groups: [], bricks: [{ ...bricks.bricks[0]!, id: 'hung-on' }, { ...bricks.bricks[1]!, id: 'extra-part' }] };
  map.layers.push(off);
  const doc = seedFromBbm(map);
  const rec = (id: string, more: object = {}) => ({ id, name: `extra-${id}`, ...more });
  importSidecarIntoDoc(doc, {
    schemaVersion: 1,
    bbmHashSha256: 'extra-hash',
    anchoredLabels: [{ id: 'l1', text: 'Harbor', font: { family: 'Arial', size: 14, style: 'Bold' }, color: { known: true, argb: 0, name: 'Red' }, kind: 1, targetId: 'hung-on', offset: { x: 1, y: 2 }, rot: 30, minZoom: 0, later: 'extra-later' }],
    modules: [
      { id: 'm1', name: 'Station', members: [bricks.bricks[0]!.id], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], outlineColor: '#112233', showName: true, sourceFile: 'extra-file', places: [{ id: 'p', name: 'extra-place', kind: 'yard', spots: [], accepts: [], ships: [], tags: [], notes: 'extra-place-note' }], later: 'extra-later' },
      { id: 'm2', name: 'Bridge', members: [bricks.bricks[1]!.id], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], libraryModuleId: LIB, shared: { by: 'Bea', server: 'extra-server' } },
    ],
    venue: { name: 'extra-hall', enabled: true, minWalkwayStuds: 30, bounds: { x: 0, y: 0, w: 400, h: 300 }, edges: [{ kind: 0, doorWidthStuds: 0, label: 'North', poly: [{ x: 0, y: 0 }, { x: 400, y: 0 }] }], obstacles: [], notes: [{ x: 1, y: 2, text: 'Load in here', estimated: true, author: 'extra-note-author' }, { x: 3, y: 4, text: '', later: 'extra-later' }] },
    views: [{ id: 'v1', name: 'Yard', fit: false, rect: { x: 0, y: 0, w: 50, h: 40 }, sheets: ['in-a-view'], grid: false, labels: true, later: 'extra-later' }],
    backgroundImage: { url: '/extra-url', opacity: 1 },
    budgetLimits: { 'extra-part-number': 3 },
    switchStates: { 'extra-switch/0': 1 },
    routes: [rec('route')],
    rollingStock: [rec('car', { notes: 'extra-car' })],
    trains: [rec('train')],
    layoutPlaces: [{ id: 'pl', name: 'extra-place', kind: 'yard', spots: [], accepts: [], ships: [], tags: [], notes: 'extra-note' }],
    waybills: [rec('waybill', { note1: 'extra-waybill' })],
    opsJobs: [rec('job')],
    opsSessions: [rec('session', { crew: [{ userId: 'extra-user', name: 'extra-crew', role: 'crew' }] })],
    opsLog: [rec('log', { by: 'extra-user' })],
    somethingNew: 'extra-new',
  } as unknown as Sidecar);
  // Edited since: some of it was taken out again.
  doc.getMap('meta').set('scratch', 'extra-removed');
  doc.getMap('meta').delete('scratch');
  doc.getMap('later').set('k', 'extra-root');
  return doc;
}

describe('the public page', () => {
  let app: FastifyInstance;
  let owner: { cookie: string; id: string };
  let id: string;
  let url: string;
  const store = (bytes: Uint8Array) => db.update(schema.layouts).set({ docSnapshot: Buffer.from(bytes) }).where(eq(schema.layouts.id, id));

  beforeEach(async () => {
    resetDb();
    app = Fastify({ bodyLimit: 10 * 1024 * 1024 });
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    await app.register(passwordRoutes);
    await app.register(layoutRoutes);
    owner = await loginAs(app, 'page@example.com');
    id = (await app.inject({ method: 'POST', url: '/api/layouts', headers: { cookie: owner.cookie }, payload: { title: 'Harbor' } })).json().id as string;
    const { token } = (await app.inject({ method: 'POST', url: `/api/layouts/${id}/public-share`, headers: { cookie: owner.cookie } })).json() as { token: string };
    url = `/api/public-layouts/${token}`;
  });
  afterEach(() => app.close());

  it('gets what it shows', async () => {
    const src = layout();
    await store(encodeDoc(src));
    const res = await app.inject({ url: `${url}/snapshot` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-doc-version']).toBeUndefined();
    expect(res.rawPayload.toString('latin1')).not.toContain('extra-');

    const page = decodeDoc(new Uint8Array(res.rawPayload));
    const was = docToBbm(src);
    const now = docToBbm(page);
    // Every sheet that shows is drawn from the same values (sheet names and groups aren't drawn).
    const drawn = (l: Layer) => JSON.parse(JSON.stringify({ ...l, name: '', groups: [] }), (k, v: unknown) => (k === 'myGroup' ? '' : v)) as unknown;
    expect(now.layers.filter((l) => l.visible).map(drawn)).toEqual(was.layers.filter((l) => l.visible).map(drawn));
    expect(now.backgroundColor).toEqual(was.backgroundColor);
    // Off, but a saved view turns it on; off altogether; the part a label hangs on.
    expect(now.layers.filter((l) => !l.visible && ['in-a-view', 'off', 'parts-off'].includes(l.id)).map((l) => [l.id, l.type === 'brick' ? l.bricks.map((b) => b.id) : l.type])).toEqual([['in-a-view', 'text'], ['parts-off', ['hung-on']]]);

    expect(Object.keys(page.getMap('meta').toJSON()).sort()).toEqual(['author', 'backgroundColor', 'cache', 'comment', 'date', 'event', 'exportInfo', 'lug', 'nbItems', 'schemaVersion', 'selectedLayerIndex', 'version']);
    const side = exportSidecarFromDoc(page)!;
    expect(Object.keys(side).sort()).toEqual(['anchoredLabels', 'bbmHashSha256', 'modules', 'schemaVersion', 'venue', 'views']);
    expect(side.anchoredLabels).toMatchObject([{ text: 'Harbor', targetId: 'hung-on', rot: 30 }]);
    expect(side.modules).toEqual([
      { id: 'm1', name: 'Station', members: [expect.any(String)], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], outlineColor: '#112233', showName: true },
      { id: 'm2', name: 'Bridge', members: [expect.any(String)], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], libraryModuleId: '00000000-0000-0000-0000-000000000000', shared: { by: 'Bea' } },
    ]);
    expect(res.rawPayload.toString('latin1')).not.toContain(LIB);
    expect(side.venue).toMatchObject({ enabled: true, edges: [{ label: 'North', poly: [{ x: 0, y: 0 }, { x: 400, y: 0 }] }] });
    expect(side.venue!.notes).toEqual([{ x: 1, y: 2, text: 'Load in here', estimated: true }]);
    expect(side.views).toEqual([{ id: 'v1', name: 'Yard', fit: false, rect: { x: 0, y: 0, w: 50, h: 40 }, sheets: ['in-a-view'], grid: false, labels: true }]);
  });

  it('is made once while the layout stays the same, and again after a change', () => {
    const doc = createDefaultLayoutDoc();
    const first = publicPageFor('a', encodeDoc(doc))!;
    expect(publicPageFor('a', encodeDoc(doc))).toBe(first);
    // Another layout with the same document has its own.
    expect(publicPageFor('b', encodeDoc(doc))).not.toBe(first);
    doc.getMap('meta').set('backgroundColor', { kind: 'argb', argb: 'FF123456' });
    const next = publicPageFor('a', encodeDoc(doc))!;
    expect(docToBbm(decodeDoc(next)).backgroundColor).toEqual({ kind: 'argb', argb: 'FF123456' });
    // Only the latest few are kept.
    for (let i = 0; i < 16; i++) publicPageFor(`other-${i}`, encodeDoc(doc));
    expect(publicPageFor('a', encodeDoc(doc))).not.toBe(next);
  });

  it('works for a new, empty layout', async () => {
    const res = await app.inject({ url: `${url}/snapshot` });
    expect(res.statusCode).toBe(200);
    expect(docToBbm(decodeDoc(new Uint8Array(res.rawPayload))).layers.map((l) => l.type)).toEqual(docToBbm(createDefaultLayoutDoc()).layers.filter((l) => l.visible || l.type === 'brick').map((l) => l.type));
  });

  it('says so when the layout can’t be shown', async () => {
    const empty = new Y.Doc();
    empty.getMap('meta').set('k', 'v');
    for (const bytes of [Buffer.from('not a layout'), Y.encodeStateAsUpdate(empty)]) {
      await store(bytes);
      const res = await app.inject({ url: `${url}/snapshot` });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: 'layout_unreadable' });
    }
  });

  it('a catalog copy that can’t be made again is none', () => {
    const d = new Y.Doc();
    d.getMap('meta').set('budgetLimits', new Y.Map());
    expect(publishedDoc(Y.encodeStateAsUpdate(d))).toBeNull();
  });
});
