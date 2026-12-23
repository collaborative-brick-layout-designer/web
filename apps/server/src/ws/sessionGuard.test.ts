// Who may write what while an operating session runs (ws/opsGuard.ts),
// through the live handler: each role against each key, viewer crew, no
// session; and every way an update could slip past (out of order, two
// structs for one id, a value of another kind, a whole map put in place,
// deletes, growth, a nearby key, a write after the session ended or the
// role went, two sessions, another person's client id, a check that
// throws), each also after the layout is opened again.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import type { WebSocket } from '@fastify/websocket';
import { createDefaultLayoutDoc, ensureRecordMaps, importSidecarIntoDoc, OPS_JOBS_KEY, OPS_LOG_KEY, OPS_SESSIONS_KEY, PLACES_KEY, ROLLING_STOCK_KEY, SWITCH_STATES_KEY, TRAINS_KEY, WAYBILLS_KEY, writePlace, writeRecord } from '@cld/ydoc';
import { DocSession } from './docHub.js';
import { handleMessage, OPS_REFUSED_REASON, type Sender } from './handler.js';
import { newPace, resetCopyBudgets } from './pacing.js';
import { opsProblemSafe, roomReach, VIEWER_DROPPED } from './opsGuard.js';
import { decodeIncoming, guardWork } from './decoded.js';

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
let open: DocSession[] = [];
afterEach(() => {
  for (const s of open) {
    s.awareness.destroy();
    s.doc.destroy();
  }
  open = [];
});

const LAYOUT = 'lay-1';
const yardPlace = { id: 'pl-yard', name: 'Yard', kind: 'yard', spots: [], accepts: [], ships: [], tags: [], notes: '' };
const canneryPlace = { id: 'pl-can', name: 'Cannery', kind: 'industry', spots: [], accepts: [], ships: [], tags: [], notes: '' };
const millPlace = { id: 'pl-mill', name: 'Mill', kind: 'industry', spots: [{ id: 'sp', name: 'Dock', track: { brick: 'B-mill', from: 0, to: 1 } }], accepts: [], ships: [], tags: [], notes: '' };
const pos = (brick: string, s = 1) => ({ brick, from: 0, to: 1, s, facing: 'to' });
const cut = (id: string, brick: string, cars: string[], more: object = {}) => ({ id, name: '', trackKind: 'rail', units: cars.map((stock) => ({ stock, reversed: false })), position: pos(brick), color: '#888888', speed: 0, cut: true, ...more });
const CREW = [
  { userId: 'vic', name: 'Vic', role: 'crew', places: [], job: 'j1' },
  { userId: 'yan', name: 'Yan', role: 'yardmaster', places: ['pl-yard'], job: '' },
  { userId: 'dan', name: 'Dan', role: 'dispatcher', places: [], job: '' },
  { userId: 'wes', name: 'Wes', role: 'crew', places: [], job: 'j2' },
  { userId: 'eve', name: 'Eve', role: 'crew', places: [], job: 'j1' },
];
const session = (id: string, status: string, more: object = {}) => ({ id, name: 'Session 1', status, seed: 7, layout: LAYOUT, host: 'alice', crew: CREW, clockFast: 0, clockStart: '', startedAt: 1, endedAt: 0, start: null, ...more });

function seeded(status = 'running'): Y.Doc {
  const doc = createDefaultLayoutDoc();
  importSidecarIntoDoc(doc, {
    schemaVersion: 1,
    bbmHashSha256: '',
    modules: [
      { id: 'm-yard', name: 'Yard', members: ['B-yard1', 'B-yard2'], places: [yardPlace] },
      { id: 'm-can', name: 'Cannery', members: ['B-can'], places: [canneryPlace] },
    ] as never,
    layoutPlaces: [millPlace] as never,
  });
  ensureRecordMaps(doc);
  doc.transact(() => {
    for (const c of ['car1', 'car2', 'car3', 'car4', 'car5']) writeRecord(doc, ROLLING_STOCK_KEY, { id: c, number: c, length: 32 });
    writeRecord(doc, TRAINS_KEY, cut('t-local', 'B-main', ['car4'], { cut: false, name: 'Local' }));
    writeRecord(doc, TRAINS_KEY, cut('cut-yard', 'B-yard1', ['car1']));
    writeRecord(doc, TRAINS_KEY, cut('cut-can', 'B-can', ['car2']));
    writeRecord(doc, TRAINS_KEY, cut('cut-main', 'B-main', ['car3']));
    writeRecord(doc, TRAINS_KEY, cut('cut-empty', 'B-can', [], { emptiedAt: 1 }));
    writeRecord(doc, TRAINS_KEY, cut('cut-mill', 'B-mill', ['car5']));
    for (const [car, c] of [['car1', 'cut-yard'], ['car2', 'cut-can'], ['car3', 'cut-main'], ['car4', 't-local'], ['car5', 'cut-mill']]) (doc.getMap('meta').get(ROLLING_STOCK_KEY) as Y.Map<Y.Map<unknown>>).get(car!)!.set('opsCut', c);
    writeRecord(doc, OPS_JOBS_KEY, { id: 'j1', name: 'Cannery Turn', kind: 'turn', train: 't-local', order: 1, status: 'out', stop_a: { place: 'pl-can', at: 1 }, stop_b: { place: 'pl-mill', at: 2 } });
    writeRecord(doc, OPS_JOBS_KEY, { id: 'j2', name: 'Yard Job', kind: 'yard', train: '', order: 2, status: 'waiting', stop_a: { place: 'pl-yard', at: 1 } });
    writeRecord(doc, WAYBILLS_KEY, { id: 'w1', car: 'car2', leg: 1, to1: 'pl-mill' });
    writeRecord(doc, OPS_SESSIONS_KEY, session('s1', status));
    writeRecord(doc, OPS_LOG_KEY, { id: 'log-1', session: 's1', at: 1, by: 'alice', kind: 'status', what: 's1', from: null, to: 'running', note: '' });
  });
  // The parts, on the layout's sheet.
  const bricks = (doc.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>;
  bricks.push(['B-main', 'B-yard1', 'B-yard2', 'B-can', 'B-mill'].map((id) => new Y.Map<unknown>([['id', id], ['partNumber', '2865.8']])));
  return doc;
}

let n = 0;
type Role = 'owner' | 'editor' | 'viewer';
function room(status = 'running') {
  const s = new DocSession(`sess-${++n}`);
  (s as unknown as { layoutId: string }).layoutId = LAYOUT;
  Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(seeded(status)));
  open.push(s);
  resetCopyBudgets();
  /** One person's connection: their client doc (its id is their presence), and what they send. */
  const person = (userId: string, role: Role, opts: { crew?: boolean; clientId?: number; present?: boolean } = {}) => {
    const d = new Y.Doc();
    d.clientID = opts.clientId ?? 5000 + ++n;
    Y.applyUpdate(d, Y.encodeStateAsUpdate(s.doc));
    let closed = '';
    const ws = { OPEN: 1, readyState: 1, send() {}, close: (_c: number, why: string) => void (closed = why) };
    s.clients.add(ws as never);
    s.clientUsers.set(ws as never, userId);
    if (opts.present !== false) s.awarenessOwners.set(d.clientID, ws);
    const sender: Sender = { layoutId: LAYOUT, userId, client: 't', noted: new Set(), pace: newPace(), crew: opts.crew ?? true };
    const sendBytes = (u: Uint8Array): string => {
      closed = '';
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, u);
      handleMessage(ws as unknown as WebSocket, s, encoding.toUint8Array(enc), role, sender);
      return closed;
    };
    return {
      d,
      ws,
      sender,
      /** Make an edit on their copy and send it; '' when taken, else the close reason. */
      edit(fn: (d: Y.Doc) => void): string {
        const sv = Y.encodeStateVector(d);
        d.transact(() => fn(d));
        return sendBytes(Y.encodeStateAsUpdate(d, sv));
      },
      sendBytes,
      /** Write as client `id` from now on (Yjs would pick a new id if their copy saw its own one come in). */
      writeAs(id: number) {
        d.clientID = id;
        if (opts.present !== false) s.awarenessOwners.set(id, ws);
      },
      /** Their copy catches up with the room. */
      sync() {
        Y.applyUpdate(d, Y.encodeStateAsUpdate(s.doc, Y.encodeStateVector(d)));
      },
    };
  };
  return { s, doc: s.doc, person };
}

const meta = (d: Y.Doc) => d.getMap('meta');
const rec = (d: Y.Doc, key: string, id: string) => (meta(d).get(key) as Y.Map<Y.Map<unknown>>).get(id)!;
const trains = (d: Y.Doc) => meta(d).get(TRAINS_KEY) as Y.Map<Y.Map<unknown>>;
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v);
/** The layout as text, the same whatever order its keys came in. */
const json = (d: Y.Doc) => JSON.stringify(sorted({ meta: d.getMap('meta').toJSON(), layerData: d.getMap('layerData').toJSON(), layers: d.getArray('layers').toJSON(), elsewhere: d.getMap('elsewhere').toJSON() }));
/** Opened again (a restart, someone joining): the same layout. */
const reopened = (d: Y.Doc) => {
  const again = new Y.Doc();
  Y.applyUpdate(again, Y.encodeStateAsUpdate(d));
  return json(again);
};
const logEntry = (id: string, by: string, more: object = {}) => new Y.Map<unknown>(Object.entries({ id, session: 's1', at: 2, by, kind: 'move', what: 'cut-can', from: null, to: null, note: '', ...more }));

/** Refused, and the layout is as it was, now and opened again. */
function refusedWhole(r: ReturnType<typeof room>, who: ReturnType<ReturnType<typeof room>['person']>, fn: (d: Y.Doc) => void) {
  const before = json(r.doc);
  const why = who.edit(fn);
  expect(why).toBe(OPS_REFUSED_REASON);
  expect(json(r.doc)).toBe(before);
  expect(reopened(r.doc)).toBe(before);
}
function taken(r: ReturnType<typeof room>, who: ReturnType<ReturnType<typeof room>['person']>, fn: (d: Y.Doc) => void) {
  expect(who.edit(fn)).toBe('');
  const a = json(r.doc);
  const b = json(who.d);
  if (a !== b) {
    let i = 0;
    while (a[i] === b[i]) i++;
    expect(a.slice(Math.max(0, i - 60), i + 30)).toBe(b.slice(Math.max(0, i - 60), i + 30));
  }
  expect(reopened(r.doc)).toBe(json(who.d));
}

describe('a viewer in the running session’s crew', () => {
  it('a crew moves their job’s train anywhere, and the cuts at their stops, and flips switches there', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    taken(r, vic, (d) => rec(d, TRAINS_KEY, 't-local').set('position', pos('B-far', 3)));
    taken(r, vic, (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 5)));
    taken(r, vic, (d) => rec(d, TRAINS_KEY, 'cut-mill').set('position', pos('B-mill', 2)));
    taken(r, vic, (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-can/0', 1));
    taken(r, vic, (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).delete('B-can/0'));
    taken(r, vic, (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'vic')));
  });

  it('a crew sets a car out (a new cut at a stop) and picks one up (coupled to their train)', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    taken(r, vic, (d) => {
      trains(d).set('cut-new', new Y.Map<unknown>(Object.entries(cut('cut-new', 'B-can', ['car4']))));
      rec(d, TRAINS_KEY, 't-local').set('units', []);
      rec(d, ROLLING_STOCK_KEY, 'car4').set('opsCut', 'cut-new');
    });
    taken(r, vic, (d) => {
      rec(d, TRAINS_KEY, 't-local').set('units', [{ stock: 'car2', reversed: false }]);
      rec(d, TRAINS_KEY, 'cut-can').set('units', []);
      rec(d, TRAINS_KEY, 'cut-can').set('emptiedAt', 5);
      rec(d, ROLLING_STOCK_KEY, 'car2').set('opsCut', 't-local');
    });
    taken(r, vic, (d) => trains(d).delete('cut-empty'));
  });

  it('a crew can’t touch another job’s cars, the main line’s or the yard’s, nor switches there', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    refusedWhole(r, vic, (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 4)));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => rec(d, TRAINS_KEY, 'cut-yard').set('position', pos('B-yard1', 4)));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-main', 4)));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-main/0', 1));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-yard1/0', 1));
    // Taking another cut's car into their train.
    refusedWhole(r, r.person('vic', 'viewer'), (d) => rec(d, TRAINS_KEY, 't-local').set('units', [{ stock: 'car4', reversed: false }, { stock: 'car3', reversed: false }]));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => rec(d, ROLLING_STOCK_KEY, 'car3').set('opsCut', 't-local'));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => rec(d, ROLLING_STOCK_KEY, 'car4').set('opsCut', 'cut-main'));
    // A new cut made of a car that isn't theirs, or put where they can't reach.
    refusedWhole(r, r.person('vic', 'viewer'), (d) => trains(d).set('cut-x', new Y.Map<unknown>(Object.entries(cut('cut-x', 'B-can', ['car3'])))));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => trains(d).set('cut-x', new Y.Map<unknown>(Object.entries(cut('cut-x', 'B-main', ['car4'])))));
    // A cut with cars deleted; a train made, not a cut.
    refusedWhole(r, r.person('vic', 'viewer'), (d) => trains(d).delete('cut-can'));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => trains(d).set('t-x', new Y.Map<unknown>(Object.entries(cut('t-x', 'B-can', [], { cut: false })))));
    refusedWhole(r, r.person('vic', 'viewer'), (d) => trains(d).set('t-x', new Y.Map<unknown>(Object.entries({ ...cut('t-x', 'B-can', []), cut: undefined }).filter(([, v]) => v !== undefined))));
  });

  it('a yardmaster moves the yard’s cuts and flips its switches; a dispatcher, any', () => {
    const r = room();
    taken(r, r.person('yan', 'viewer'), (d) => rec(d, TRAINS_KEY, 'cut-yard').set('position', pos('B-yard2', 4)));
    taken(r, r.person('yan', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-yard2/1', 2));
    refusedWhole(r, r.person('yan', 'viewer'), (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 4)));
    refusedWhole(r, r.person('yan', 'viewer'), (d) => rec(d, TRAINS_KEY, 't-local').set('position', pos('B-main', 4)));
    refusedWhole(r, r.person('yan', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-main/0', 1));
    taken(r, r.person('dan', 'viewer'), (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 9)));
    taken(r, r.person('dan', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-main/0', 1));
    taken(r, r.person('dan', 'viewer'), (d) => trains(d).delete('cut-yard'));
  });

  it('a crew whose job isn’t out, and someone not in the crew, move nothing', () => {
    const r = room();
    refusedWhole(r, r.person('wes', 'viewer'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-yard1/0', 1));
    // Someone not in the crew: dropped, as any viewer's edit was before sessions.
    const before = json(r.doc);
    expect(r.person('zed', 'viewer').edit((d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 4)))).toBe('');
    expect(json(r.doc)).toBe(before);
  });

  it('joining (a sync step 2 with nothing new) is never refused, for a viewer or an editor, while a session runs', () => {
    const r = room();
    for (const [who, role] of [['vic', 'viewer'], ['zed', 'viewer'], ['ed', 'editor'], ['alice', 'owner']] as const) {
      const p = r.person(who, role);
      const before = json(r.doc);
      expect(p.sendBytes(Y.encodeStateAsUpdate(p.d))).toBe('');
      expect(json(r.doc)).toBe(before);
    }
  });

  it('nothing else: track, modules, places, waybills, jobs, sessions, layout settings, a car’s other fields, a nearby key', () => {
    const r = room();
    const edits: [string, (d: Y.Doc) => void][] = [
      ['a part', (d) => ((d.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>).get(0).set('partNumber', '3001')],
      ['a sheet', (d) => d.getArray('layers').push([new Y.Map()])],
      ['a module', (d) => meta(d).set('cache', { schemaVersion: 1, bbmHashSha256: '', modules: [] })],
      ['a waybill', (d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can')],
      ['a job’s status', (d) => rec(d, OPS_JOBS_KEY, 'j2').set('status', 'out')],
      ['the session’s crew', (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('crew', [...CREW, { userId: 'zed', name: 'Z', role: 'dispatcher', places: [], job: '' }])],
      ['a session', (d) => (meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).set('s2', new Y.Map([['status', 'running']]))],
      ['the train scale', (d) => meta(d).set('trainScale', 20)],
      ['a car’s name', (d) => rec(d, ROLLING_STOCK_KEY, 'car2').set('number', 'X')],
      ['a car’s load', (d) => rec(d, ROLLING_STOCK_KEY, 'car2').set('opsLoad', 'loaded')],
      ['where a car is, by place', (d) => rec(d, ROLLING_STOCK_KEY, 'car2').set('opsAt', 'pl-can')],
      ['a nearby field of a cut', (d) => rec(d, TRAINS_KEY, 'cut-can').set('positions', pos('B-can'))],
      ['a cut’s name', (d) => rec(d, TRAINS_KEY, 'cut-can').set('name', 'Mine')],
      ['a cut’s color', (d) => rec(d, TRAINS_KEY, 'cut-can').set('color', '#000000')],
      ['a cut no longer a cut', (d) => rec(d, TRAINS_KEY, 'cut-can').set('cut', false)],
      ['a field taken away', (d) => rec(d, TRAINS_KEY, 'cut-can').delete('position')],
      ['a nested value for a place', (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', new Y.Map(Object.entries(pos('B-can'))))],
      ['text for a switch', (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<unknown>).set('B-can/0', new Y.Text('1'))],
      ['the trains replaced', (d) => meta(d).set(TRAINS_KEY, new Y.Map())],
      ['the switches replaced', (d) => meta(d).set(SWITCH_STATES_KEY, new Y.Map())],
      ['the log replaced', (d) => meta(d).set(OPS_LOG_KEY, new Y.Map())],
      ['a key of its own', (d) => meta(d).set('opsCut', 'x')],
      ['a root of its own', (d) => d.getMap('elsewhere').set('x', 1)],
      ['a log entry in someone else’s name', (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'alice'))],
      ['a log entry with no author', (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', new Y.Map([['session', 's1']]))],
      ['a log entry for another session', (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'vic', { session: 's9' }))],
      ['a log entry changed', (d) => rec(d, OPS_LOG_KEY, 'log-1').set('note', 'x')],
      ['a log entry deleted', (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).delete('log-1')],
      ['a log entry put over another', (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-1', logEntry('log-1', 'vic'))],
    ];
    for (const [what, fn] of edits) {
      const before = json(r.doc);
      expect(r.person('vic', 'viewer').edit(fn), what).toBe(OPS_REFUSED_REASON);
      expect(json(r.doc), what).toBe(before);
      expect(reopened(r.doc), what).toBe(before);
    }
  });

  it('a whole edit that is partly allowed is refused whole', () => {
    const r = room();
    refusedWhole(r, r.person('vic', 'viewer'), (d) => {
      rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 4));
      rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can');
    });
  });
});

/**
 * A yard on loose track: end, y1, y2 (the spot), y3 and y4 in a line to the
 * switch SW, whose other two connections go on to m1, m2 (the main line)
 * and n1 (the mill's track, its spot on n2). Yan is its yardmaster.
 */
function looseRoom(extra = 0) {
  const r = room();
  const conn = (id: string, linkedTo = '') => ({ id, linkedTo });
  const links: Record<string, { id: string; linkedTo: string }[]> = {
    end: [conn('end.0', 'y1.0')],
    y1: [conn('y1.0', 'end.0'), conn('y1.1', 'y2.0')],
    y2: [conn('y2.0', 'y1.1'), conn('y2.1', 'y3.0')],
    y3: [conn('y3.0', 'y2.1'), conn('y3.1', 'y4.0')],
    y4: [conn('y4.0', 'y3.1'), conn('y4.1', 'SW.0')],
    SW: [conn('SW.0', 'y4.1'), conn('SW.1', 'm1.0'), conn('SW.2', 'n1.0')],
    m1: [conn('m1.0', 'SW.1'), conn('m1.1', 'm2.0')],
    m2: [conn('m2.0', 'm1.1'), conn('m2.1')],
    n1: [conn('n1.0', 'SW.2'), conn('n1.1', 'n2.0')],
    n2: [conn('n2.0', 'n1.1'), conn('n2.1')],
    // Track that isn't joined to anything yet.
    z1: [conn('z1.0'), conn('z1.1')],
  };
  // (A very long line of its own.)
  for (let i = 0; i < extra; i++) links[`r${i}`] = [conn(`r${i}.0`, i > 0 ? `r${i - 1}.1` : ''), conn(`r${i}.1`, i < extra - 1 ? `r${i + 1}.0` : '')];
  const place = (id: string, brick: string) => ({ ...millPlace, id, spots: [{ id: 'sp', name: 'Track 1', track: { brick, from: 0, to: 1 } }] });
  r.doc.transact(() => {
    bricksOf(r.doc).push(Object.entries(links).map(([id, connexions]) => new Y.Map<unknown>([['id', id], ['partNumber', '2865.8'], ['connexions', connexions]])));
    writePlace(r.doc, place('pl-loose', 'y2'));
    writePlace(r.doc, place('pl-n', 'n2'));
    if (extra) writePlace(r.doc, place('pl-long', 'r0'));
    for (const [id, brick] of [['far', 'y4'], ['near', 'end'], ['sw', 'SW'], ['m', 'm1'], ['n', 'n1'], ['nn', 'n2'], ['z', 'z1']]) {
      writeRecord(r.doc, ROLLING_STOCK_KEY, { id: `car-${id}`, number: id!, length: 32, opsCut: `cut-${id}` });
      writeRecord(r.doc, TRAINS_KEY, cut(`cut-${id}`, brick!, [`car-${id}`]));
    }
    rec(r.doc, OPS_SESSIONS_KEY, 's1').set('crew', [
      { userId: 'yan', name: 'Yan', role: 'yardmaster', places: ['pl-loose'], job: '' },
      { userId: 'nia', name: 'Nia', role: 'yardmaster', places: ['pl-n'], job: '' },
      { userId: 'lou', name: 'Lou', role: 'yardmaster', places: ['pl-long'], job: '' },
    ]);
  });
  return r;
}
const bricksOf = (d: Y.Doc) => (d.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>;
const brickOf = (d: Y.Doc, id: string) => bricksOf(d).toArray().find((b) => b.get('id') === id)!;
const flip = (key: string) => (d: Y.Doc) => void (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set(key, 1);
const put = (id: string, brick: string, s = 7) => (d: Y.Doc) => void rec(d, TRAINS_KEY, id).set('position', pos(brick, s));

describe('a yard on loose track: its spot’s piece and the track joined to it, to the switch', () => {
  const both = ['viewer', 'editor'] as const;

  it('its yardmaster moves cars anywhere on that track and sets the switch into it', () => {
    for (const role of both) {
      const r = looseRoom();
      const yan = r.person('yan', role);
      taken(r, yan, put('cut-far', 'y1'));
      taken(r, yan, put('cut-far', 'end'));
      taken(r, yan, put('cut-near', 'y4'));
      taken(r, yan, flip('SW/0'));
      // A cut made of a car standing there.
      taken(r, yan, (d) => {
        trains(d).set('cut-new', new Y.Map<unknown>(Object.entries(cut('cut-new', 'y3', ['car-far']))));
        rec(d, TRAINS_KEY, 'cut-far').set('units', []);
        rec(d, ROLLING_STOCK_KEY, 'car-far').set('opsCut', 'cut-new');
      });
    }
  });

  it('nothing past the switch, on another place’s track or on track that isn’t joined', () => {
    for (const role of both) {
      const r = looseRoom();
      const no = (fn: (d: Y.Doc) => void) => refusedWhole(r, r.person('yan', role), fn);
      for (const [id, brick] of [['cut-m', 'm1'], ['cut-n', 'n1'], ['cut-nn', 'n2'], ['cut-z', 'z1']] as const) {
        no(put(id, brick));
        no(put(id, 'y2'));
        no(put('cut-far', brick));
        no(flip(`${brick}/0`));
        // Its car into a cut of theirs.
        no((d) => rec(d, ROLLING_STOCK_KEY, id.replace('cut', 'car')).set('opsCut', 'cut-far'));
        no((d) => rec(d, TRAINS_KEY, 'cut-far').set('units', [{ stock: 'car-far', reversed: false }, { stock: id.replace('cut', 'car'), reversed: false }]));
      }
      // The other yard's yardmaster: as far as the switch from their side.
      taken(r, r.person('nia', role), put('cut-n', 'n2'));
      taken(r, r.person('nia', role), flip('SW/0'));
      refusedWhole(r, r.person('nia', role), put('cut-far', 'y3'));
    }
  });

  it('an update can’t join more track to the yard and use it, nor join it first and use it next', () => {
    const joins: [string, (d: Y.Doc) => void][] = [
      ['the end to loose track', (d) => {
        brickOf(d, 'end').set('connexions', [{ id: 'end.0', linkedTo: 'y1.0' }, { id: 'end.1', linkedTo: 'z1.0' }]);
        brickOf(d, 'z1').set('connexions', [{ id: 'z1.0', linkedTo: 'end.1' }, { id: 'z1.1', linkedTo: '' }]);
      }],
      ['a switch with a connection less', (d) => brickOf(d, 'SW').set('connexions', [{ id: 'SW.0', linkedTo: 'y4.1' }, { id: 'SW.1', linkedTo: 'm1.0' }])],
      ['a new part over the switch', (d) => bricksOf(d).push([new Y.Map<unknown>([['id', 'SW'], ['connexions', []]])])],
      ['another sheet', (d) => d.getMap('layerData').set('brick-9', new Y.Map())],
    ];
    for (const role of both)
      for (const [, join] of joins) {
        const r = looseRoom();
        for (const [id, at] of [['cut-m', 'm1'], ['cut-z', 'z1']] as const)
          refusedWhole(r, r.person('yan', role), (d) => {
            join(d);
            put(id, at)(d);
          });
        refusedWhole(r, r.person('yan', role), join);
        refusedWhole(r, r.person('yan', role), put('cut-m', 'm1'));
        refusedWhole(r, r.person('yan', role), put('cut-z', 'z1'));
      }
  });

  it('a spot moved in the same update gives nothing: the places are read as they were', () => {
    const r = looseRoom();
    for (const role of both)
      refusedWhole(r, r.person('yan', role), (d) => {
        rec(d, PLACES_KEY, 'pl-loose').set('spots', [{ id: 'sp', name: 'Track 1', track: { brick: 'm2', from: 0, to: 1 } }]);
        put('cut-m', 'm1')(d);
      });
  });

  it('a very long line: no more than the limit, and still the room’s track after it changes', () => {
    const r = looseRoom(20_000);
    const reach = () => roomReach(r.doc, LAYOUT, 'lou', false).bricks;
    expect(reach().size).toBe(1001);
    expect(reach().has('r1000')).toBe(true);
    // The links are kept between updates; a change to the track (the session paused, say) is seen at once.
    brickOf(r.doc, 'r3').set('connexions', [{ id: 'r3.0', linkedTo: 'r2.1' }, { id: 'r3.1', linkedTo: '' }]);
    expect([...reach()].sort()).toEqual(['r0', 'r1', 'r2', 'r3']);
  });
});

describe('when the session isn’t running, or the role is gone', () => {
  const move = (d: Y.Doc) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 6));
  it('no session, a paused one, an ended one: a viewer’s writes are refused', () => {
    for (const status of ['setup', 'paused', 'ended']) {
      const r = room(status);
      refusedWhole(r, r.person('vic', 'viewer'), move);
    }
  });

  it('a write made while it ran, landing after it ended or the role went, is refused (dropped, once they are out of every crew)', () => {
    for (const [end, why] of [
      [(d: Y.Doc) => rec(d, OPS_SESSIONS_KEY, 's1').set('status', 'ended'), OPS_REFUSED_REASON],
      [(d: Y.Doc) => rec(d, OPS_SESSIONS_KEY, 's1').set('status', 'paused'), OPS_REFUSED_REASON],
      [(d: Y.Doc) => rec(d, OPS_SESSIONS_KEY, 's1').set('crew', CREW.filter((c) => c.userId !== 'vic')), ''],
      [(d: Y.Doc) => rec(d, OPS_JOBS_KEY, 'j1').set('status', 'done'), OPS_REFUSED_REASON],
      [(d: Y.Doc) => rec(d, OPS_SESSIONS_KEY, 's1').set('layout', 'another'), OPS_REFUSED_REASON],
    ] as const) {
      const r = room();
      const vic = r.person('vic', 'viewer');
      // Vic's edit, made on their copy, not yet sent.
      const sv = Y.encodeStateVector(vic.d);
      vic.d.transact(() => move(vic.d));
      const queued = Y.encodeStateAsUpdate(vic.d, sv);
      expect(r.person('alice', 'owner').edit(end)).toBe('');
      const before = json(r.doc);
      expect(vic.sendBytes(queued)).toBe(why);
      expect(json(r.doc)).toBe(before);
      expect(reopened(r.doc)).toBe(before);
    }
  });

  it('a read-only token or a suspended person (held to viewer) gets nothing: dropped as before', () => {
    const r = room();
    const vic = r.person('vic', 'viewer', { crew: false });
    const before = json(r.doc);
    expect(vic.edit(move)).toBe('');
    expect(json(r.doc)).toBe(before);
  });

  it('two sessions running: nobody gets crew rights, and a second can’t be started', () => {
    const r = room();
    const alice = r.person('alice', 'owner');
    refusedWhole(r, alice, (d) => (meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).set('s2', new Y.Map(Object.entries(session('s2', 'running')))));
    // Two at once (an older server's room): no rights.
    const two = room();
    two.doc.transact(() => writeRecord(two.doc, OPS_SESSIONS_KEY, session('s2', 'running')));
    refusedWhole(two, two.person('dan', 'viewer'), move);
  });

  it('a session copied into another layout gives its crew nothing', () => {
    const r = room();
    r.doc.transact(() => writeRecord(r.doc, OPS_SESSIONS_KEY, { id: 's1', layout: 'the-original' }));
    refusedWhole(r, r.person('dan', 'viewer'), move);
  });
});

describe('a move and its log entry, sent one after the other', () => {
  /** The update their app sends for `fn`: that change's own. */
  const made = (who: ReturnType<ReturnType<typeof room>['person']>, fn: (d: Y.Doc) => void): Uint8Array => {
    let sent: Uint8Array = new Uint8Array();
    const on = (u: Uint8Array) => void (sent = u);
    who.d.on('update', on);
    who.d.transact(() => fn(who.d));
    who.d.off('update', on);
    return sent;
  };
  const logIn = (d: Y.Doc) => [...(meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).keys()].sort();
  const log = (d: Y.Doc) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'vic'));

  it('each is taken alone, the entry later too: the connection may drop between them', () => {
    for (const role of ['viewer', 'editor'] as const) {
      const r = room();
      const vic = r.person('vic', role);
      const move = made(vic, (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 5)));
      made(vic, log);
      expect(vic.sendBytes(move)).toBe('');
      expect(rec(r.doc, TRAINS_KEY, 'cut-can').get('position')).toEqual(pos('B-can', 5));
      expect(logIn(r.doc)).toEqual(['log-1']);
      // Back again: what the layout lacks is sent.
      expect(vic.sendBytes(Y.encodeStateAsUpdate(vic.d, Y.encodeStateVector(r.doc)))).toBe('');
      expect(logIn(r.doc)).toEqual(['log-1', 'log-2']);
      expect(reopened(r.doc)).toBe(json(vic.d));
    }
  });

  it('a move that is refused leaves no entry, sent after it or with it', () => {
    for (const role of ['viewer', 'editor'] as const) {
      const r = room();
      const before = json(r.doc);
      const vic = r.person('vic', role);
      const move = made(vic, (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 4)));
      const entry = made(vic, log);
      for (const update of [move, entry, Y.encodeStateAsUpdate(vic.d, Y.encodeStateVector(r.doc))]) {
        expect(vic.sendBytes(update)).toBe(OPS_REFUSED_REASON);
        expect(json(r.doc)).toBe(before);
        expect(reopened(r.doc)).toBe(before);
      }
    }
    // An editor's entry that also names what the move took away waits for the move (ws/held.ts): not in the layout either, nor once the move is refused.
    const r = room();
    const before = json(r.doc);
    const vic = r.person('vic', 'editor');
    const move = made(vic, (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 4)));
    const sv = Y.encodeStateVector(vic.d);
    made(vic, log);
    expect(vic.sendBytes(Y.encodeStateAsUpdate(vic.d, sv))).toBe('');
    expect(json(r.doc)).toBe(before);
    expect(vic.sendBytes(move)).toBe(OPS_REFUSED_REASON);
    expect(json(r.doc)).toBe(before);
    expect(reopened(r.doc)).toBe(before);
  });

  it('an undo of the move is taken, and the entry stays', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    const undo = new Y.UndoManager([meta(vic.d)], { trackedOrigins: new Set(['mine']), captureTimeout: 0 });
    const send = (fn: () => void) => {
      const sv = Y.encodeStateVector(vic.d);
      fn();
      return vic.sendBytes(Y.encodeStateAsUpdate(vic.d, sv));
    };
    const was = rec(r.doc, TRAINS_KEY, 'cut-can').get('position');
    expect(send(() => vic.d.transact(() => rec(vic.d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 5)), 'mine'))).toBe('');
    expect(send(() => vic.d.transact(() => log(vic.d)))).toBe('');
    expect(send(() => void undo.undo())).toBe('');
    expect(rec(r.doc, TRAINS_KEY, 'cut-can').get('position')).toEqual(was);
    expect(logIn(r.doc)).toEqual(['log-1', 'log-2']);
    undo.destroy();
  });
});

describe('how a viewer’s update arrives', () => {
  const move = (d: Y.Doc) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 6));
  it('out of order: the second of two edits, alone, is refused and nothing is held', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    const sv = Y.encodeStateVector(vic.d);
    vic.d.transact(() => move(vic.d));
    const sv2 = Y.encodeStateVector(vic.d);
    vic.d.transact(() => rec(vic.d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 7)));
    const second = Y.encodeStateAsUpdate(vic.d, sv2);
    const before = json(r.doc);
    expect(vic.sendBytes(second)).toBe(OPS_REFUSED_REASON);
    expect(json(r.doc)).toBe(before);
    expect(r.doc.store.pendingStructs).toBeNull();
    expect(r.s.held.count).toBe(0);
    // Both, in order, are taken.
    const both = r.person('vic', 'viewer', { clientId: vic.d.clientID });
    expect(both.sendBytes(Y.encodeStateAsUpdate(vic.d, sv))).toBe('');
  });

  it('a change left waiting before the session started can’t be landed by a viewer', () => {
    const r = room('paused');
    // An editor's change waits in the room for one it lacks.
    const ed = r.person('ed', 'editor');
    ed.d.transact(() => meta(ed.d).set('a', 1));
    const sv2 = Y.encodeStateVector(ed.d);
    ed.d.transact(() => meta(ed.d).set('b', 2));
    expect(ed.sendBytes(Y.encodeStateAsUpdate(ed.d, sv2))).toBe('');
    expect(r.doc.store.pendingStructs).not.toBeNull();
    r.doc.transact(() => writeRecord(r.doc, OPS_SESSIONS_KEY, { id: 's1', status: 'running' }));
    // A viewer forging the editor's missing change (same client) to land the rest.
    const vic = r.person('vic', 'viewer');
    vic.writeAs(ed.d.clientID);
    const before = json(r.doc);
    expect(vic.edit(move)).toBe(OPS_REFUSED_REASON);
    expect(json(r.doc)).toBe(before);
    expect(reopened(r.doc)).toBe(before);
  });

  it('two structs for one id: refused', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    const one = Y.encodeStateAsUpdate(vic.d, Y.encodeStateVector(vic.d));
    void one;
    const a = new Y.Doc();
    a.clientID = vic.d.clientID;
    Y.applyUpdate(a, Y.encodeStateAsUpdate(r.doc));
    const b = new Y.Doc();
    b.clientID = vic.d.clientID;
    Y.applyUpdate(b, Y.encodeStateAsUpdate(r.doc));
    const sva = Y.encodeStateVector(a);
    // (New keys only: no deletions, so each update is one client's block and an empty delete set.)
    a.transact(() => (meta(a).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-can/0', 1));
    b.transact(() => rec(b, WAYBILLS_KEY, 'w1').set('to3', 'pl-can'));
    const ua = Y.encodeStateAsUpdate(a, sva);
    const ub = Y.encodeStateAsUpdate(b, sva);
    // One update carrying both blocks of one client at the same clock.
    const x = ua.subarray(1, ua.length - 1);
    const y = ub.subarray(1, ub.length - 1);
    for (const u of [new Uint8Array([2, ...x, ...y, 0]), new Uint8Array([2, ...y, ...x, 0])]) {
      expect(decodeIncoming(u)?.overlapping).toBe(true);
      const before = json(r.doc);
      expect(vic.sendBytes(u)).toBe(OPS_REFUSED_REASON);
      expect(json(r.doc)).toBe(before);
      expect(reopened(r.doc)).toBe(before);
    }
  });

  it('one new cut written twice in one update: refused', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    const a = new Y.Doc();
    Y.applyUpdate(a, Y.encodeStateAsUpdate(r.doc));
    a.clientID = vic.d.clientID;
    const sv = Y.encodeStateVector(a);
    a.transact(() => {
      trains(a).set('cut-new', new Y.Map<unknown>(Object.entries(cut('cut-new', 'B-can', []))));
      trains(a).set('cut-new', new Y.Map<unknown>(Object.entries({ ...cut('cut-new', 'B-can', []), cut: false })));
    });
    const before = json(r.doc);
    expect(vic.sendBytes(Y.encodeStateAsUpdate(a, sv))).toBe(OPS_REFUSED_REASON);
    expect(json(r.doc)).toBe(before);
  });

  it('another person’s client id, one the layout knows, or one without their presence: refused', () => {
    const r = room();
    const alice = r.person('alice', 'owner');
    expect(alice.edit((d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'))).toBe('');
    // Vic writing as Alice's client (the layout knows it; their presence isn't Vic's).
    const asAlice = r.person('vic', 'viewer', { present: false });
    asAlice.writeAs(alice.d.clientID);
    refusedWhole(r, asAlice, move);
    // With a presence of their own but a client the layout knows.
    const known = r.person('vic', 'viewer');
    known.writeAs(alice.d.clientID);
    refusedWhole(r, known, move);
    // A client another viewer claimed.
    const yan = r.person('yan', 'viewer');
    taken(r, yan, (d) => rec(d, TRAINS_KEY, 'cut-yard').set('position', pos('B-yard2', 2)));
    const stolen = r.person('dan', 'viewer');
    stolen.writeAs(yan.d.clientID);
    refusedWhole(r, stolen, move);
    // Their own, again (a new connection): fine.
    const again = r.person('yan', 'viewer');
    again.writeAs(yan.d.clientID);
    taken(r, again, (d) => rec(d, TRAINS_KEY, 'cut-yard').set('position', pos('B-yard2', 3)));
  });

  it('a stale copy: a viewer’s edit made on an old copy of a cut that has since left their reach', () => {
    const r = room();
    const vic = r.person('vic', 'viewer');
    // The dispatcher moves the cannery's cut to the main line.
    expect(r.person('dan', 'viewer').edit((d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-main', 2)))).toBe('');
    refusedWhole(r, vic, (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 2)));
  });

  it('growth: a log entry too big', () => {
    const r = room();
    const before = json(r.doc);
    const why = r.person('vic', 'viewer').edit((d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'vic', { note: 'x'.repeat(5000) })));
    expect(why).not.toBe('');
    expect(json(r.doc)).toBe(before);
  });

  it('a check that throws refuses, but for an editor’s update that can’t touch anything a session gates', () => {
    const boom = () => {
      throw new Error('boom');
    };
    const who = (role: 'viewer' | 'editor') => ({ userId: role === 'viewer' ? 'vic' : 'ed', role, crew: role === 'viewer', ownsClient: boom, claims: new Map<number, string>() });
    const upd = (doc: Y.Doc, fn: (d: Y.Doc) => void) => {
      const d = new Y.Doc();
      Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
      const sv = Y.encodeStateVector(d);
      d.transact(() => fn(d));
      const u = Y.encodeStateAsUpdate(d, sv);
      return { u, decoded: decodeIncoming(u)! };
    };
    const verdict = (doc: Y.Doc, role: 'viewer' | 'editor', fn: (d: Y.Doc) => void) => {
      const { u, decoded } = upd(doc, fn);
      // (The guard's own work throws: a client id check, which every update in a running session or from a viewer reaches; elsewhere a struct read.)
      const thrower = new Proxy(decoded, { get: (t, k) => (k === 'overlapping' ? boom() : (t as never)[k]) });
      return opsProblemSafe(doc, thrower, LAYOUT, who(role), u);
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    // With sessions: everything refuses, a viewer's too.
    const r = room();
    expect(verdict(r.doc, 'viewer', move)).toMatch(/can’t be checked/);
    expect(verdict(r.doc, 'editor', (d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'))).toMatch(/can’t be checked/);
    // No session records: an editor's edit of something else goes through; one naming the gated keys doesn't.
    const plain = room();
    plain.doc.transact(() => (plain.doc.getMap('meta').get(OPS_SESSIONS_KEY) as Y.Map<unknown>).delete('s1'));
    expect(verdict(plain.doc, 'editor', (d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'))).toBeNull();
    expect(verdict(plain.doc, 'editor', (d) => meta(d).set('title', 'Mine'))).toBeNull();
    const gated = [
      (d: Y.Doc) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 2)),
      (d: Y.Doc) => rec(d, ROLLING_STOCK_KEY, 'car1').set('opsCut', ''),
      (d: Y.Doc) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-can/0', 1),
      (d: Y.Doc) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-9', logEntry('log-9', 'ed')),
      (d: Y.Doc) => (meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).set('s9', new Y.Map(Object.entries(session('s9', 'setup')))),
    ];
    expect(gated.map((fn) => /can’t be checked/.test(verdict(plain.doc, 'editor', fn) ?? ''))).toEqual(gated.map(() => true));
    // (A viewer in no session's crew is dropped before anything that could throw.)
    expect(verdict(plain.doc, 'viewer', (d) => meta(d).set('title', 'Mine'))).toBe(VIEWER_DROPPED);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('everyone while a session runs', () => {
  const part = (d: Y.Doc) => ((d.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>).get(0);
  it('the sheets are locked, the host’s and the owner’s too; paused, they aren’t', () => {
    const r = room();
    refusedWhole(r, r.person('alice', 'owner'), (d) => part(d).set('partNumber', '3001'));
    refusedWhole(r, r.person('ed', 'editor'), (d) => ((d.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<unknown>).delete(0));
    refusedWhole(r, r.person('ed', 'editor'), (d) => d.getArray('layers').push([new Y.Map()]));
    const paused = room('paused');
    taken(paused, paused.person('ed', 'editor'), (d) => part(d).set('partNumber', '3001'));
  });

  it('an editor who isn’t crew can’t move cars or flip switches; the host and the owner can; other edits go through', () => {
    const r = room();
    refusedWhole(r, r.person('ed', 'editor'), (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 6)));
    refusedWhole(r, r.person('ed', 'editor'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-can/0', 1));
    taken(r, r.person('ed', 'editor'), (d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'));
    taken(r, r.person('ed', 'editor'), (d) => rec(d, ROLLING_STOCK_KEY, 'car1').set('number', '42'));
    taken(r, r.person('alice', 'editor'), (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 6)));
    taken(r, r.person('olga', 'owner'), (d) => (meta(d).get(SWITCH_STATES_KEY) as Y.Map<number>).set('B-main/0', 1));
    // An editor in the crew: their role's reach.
    taken(r, r.person('eve', 'editor'), (d) => rec(d, TRAINS_KEY, 'cut-can').set('position', pos('B-can', 8)));
    refusedWhole(r, r.person('eve', 'editor'), (d) => rec(d, TRAINS_KEY, 'cut-main').set('position', pos('B-main', 8)));
  });
});

describe('the log and the host, for everyone', () => {
  it('a log entry is by whoever sends it; it isn’t changed or deleted while its session is live', () => {
    const r = room();
    refusedWhole(r, r.person('alice', 'owner'), (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'vic')));
    taken(r, r.person('alice', 'owner'), (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-2', logEntry('log-2', 'alice')));
    refusedWhole(r, r.person('alice', 'owner'), (d) => rec(d, OPS_LOG_KEY, 'log-1').set('by', 'bob'));
    refusedWhole(r, r.person('alice', 'owner'), (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).delete('log-1'));
  });

  it('an ended session’s log goes with it, and its history can be brought in from a file', () => {
    const r = room('ended');
    taken(r, r.person('ed', 'editor'), (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).delete('log-1'));
    const f = room('ended');
    taken(f, f.person('ed', 'editor'), (d) => {
      (meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).set('s-old', new Y.Map(Object.entries(session('s-old', 'ended', { host: '' }))));
      (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-9', logEntry('log-9', 'sam', { session: 's-old' }));
    });
    // …but not into a session that is live, nor one that ends later.
    refusedWhole(f, f.person('ed', 'editor'), (d) => (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).set('log-10', logEntry('log-10', 'sam', { session: 's-new' })));
    refusedWhole(f, f.person('ed', 'editor'), (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('status', 'running'));
  });

  describe('a past session deleted with its log, in one change', () => {
    const remove = (id: string) => (d: Y.Doc) => {
      (meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).delete(id);
      const log = meta(d).get(OPS_LOG_KEY) as Y.Map<Y.Map<unknown>>;
      for (const [k, e] of [...log.entries()]) if (e.get('session') === id) log.delete(k);
    };
    /** A past session `s-old` with `n` log entries, beside s1. */
    const withPast = (status: string, n: number) => {
      const r = room(status);
      r.doc.transact(() => {
        writeRecord(r.doc, OPS_SESSIONS_KEY, session('s-old', 'ended'));
        for (let i = 0; i < n; i++) writeRecord(r.doc, OPS_LOG_KEY, { id: `log-old-${i}`, session: 's-old', at: i, by: 'alice', kind: 'move', what: 'cut-can', from: pos('B-can', i), to: pos('B-can', i + 1), note: '' });
      });
      return r;
    };
    const left = (d: Y.Doc) => [[...(meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>).keys()], [...(meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).keys()]];

    it('an editor and the owner may, also when the next one has started meanwhile; someone who views can’t', () => {
      for (const [who, role] of [['ed', 'editor'], ['olga', 'owner']] as const)
        for (const status of ['ended', 'setup', 'paused', 'running']) {
          const r = withPast(status, 3);
          taken(r, r.person(who, role), remove('s-old'));
          expect(left(r.doc)).toEqual([['s1'], ['log-1']]);
        }
      for (const status of ['ended', 'running']) {
        const r = withPast(status, 3);
        for (const [who, crew] of [['vic', true], ['vic', false], ['stranger', true]] as const) {
          r.person(who, 'viewer', { crew }).edit(remove('s-old'));
          expect(left(r.doc)[0]).toContain('s-old');
          expect(left(r.doc)[1]).toHaveLength(4);
        }
      }
    });

    it('the log of a session that runs or is paused stays, whoever asks', () => {
      for (const status of ['running', 'paused'])
        for (const [who, role] of [['ed', 'editor'], ['eve', 'editor'], ['alice', 'editor'], ['olga', 'owner'], ['vic', 'viewer']] as const) {
          const r = withPast(status, 1);
          refusedWhole(r, r.person(who, role), remove('s1'));
          // …nor along with one that is over.
          refusedWhole(r, r.person(who, role), (d) => {
            remove('s-old')(d);
            (meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>).delete('log-1');
          });
        }
    });

    it('two people deleting the same one: the second changes nothing and isn’t refused', () => {
      const r = withPast('ended', 3);
      const [a, b] = [r.person('ed', 'editor'), r.person('olga', 'owner')];
      expect(a.edit(remove('s-old'))).toBe('');
      expect(b.edit(remove('s-old'))).toBe('');
      expect(left(r.doc)).toEqual([['s1'], ['log-1']]);
    });

    it('20,000 entries go at once, also while the next session runs', () => {
      for (const status of ['ended', 'running']) {
        const r = withPast(status, 20_000);
        const ed = r.person('ed', 'editor');
        const t = performance.now();
        expect(ed.edit(remove('s-old'))).toBe('');
        // (About a second on a slow machine; each entry looked up in all the others took minutes.)
        expect(performance.now() - t).toBeLessThan(15_000);
        expect(left(r.doc)).toEqual([['s1'], ['log-1']]);
      }
    }, 60_000);
  });

  describe('a session can be deleted once it has ended', () => {
    const all = (d: Y.Doc) => meta(d).get(OPS_SESSIONS_KEY) as Y.Map<unknown>;
    const log = (d: Y.Doc) => meta(d).get(OPS_LOG_KEY) as Y.Map<unknown>;
    const status = (v: unknown) => (d: Y.Doc) => rec(d, OPS_SESSIONS_KEY, 's1').set('status', v);
    const people = [['alice', 'editor'], ['olga', 'owner'], ['ed', 'editor'], ['eve', 'editor'], ['vic', 'viewer']] as const;
    const shapes: [string, (d: Y.Doc) => void][] = [
      ['its record', (d) => all(d).delete('s1')],
      ['its record with its log', (d) => { all(d).delete('s1'); log(d).delete('log-1'); }],
      ['its record replaced by the same one', (d) => all(d).set('s1', new Y.Map(Object.entries(session('s1', 'running'))))],
      ['its record replaced by one that has ended', (d) => all(d).set('s1', new Y.Map(Object.entries(session('s1', 'ended'))))],
      ['its record replaced by a plain value', (d) => all(d).set('s1', session('s1', 'running'))],
      ['no status', (d) => rec(d, OPS_SESSIONS_KEY, 's1').delete('status')],
      ['a status set, then none', (d) => { status('paused')(d); rec(d, OPS_SESSIONS_KEY, 's1').delete('status'); }],
      ['back to setting up', status('setup')],
      ['a status that is none', status('x')],
      ['a status that is a map', (d) => status(new Y.Map())(d)],
      ['the sessions gone', (d) => meta(d).delete(OPS_SESSIONS_KEY)],
      ['the sessions replaced', (d) => meta(d).set(OPS_SESSIONS_KEY, new Y.Map())],
      ['the sessions replaced by a plain value', (d) => meta(d).set(OPS_SESSIONS_KEY, {})],
      ['its record deleted after other edits', (d) => { rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'); all(d).set('s2', new Y.Map(Object.entries(session('s2', 'setup')))); all(d).delete('s1'); }],
    ];
    it.each(shapes)('not while it runs or is paused: %s', (_what, fn) => {
      for (const live of ['running', 'paused'])
        for (const [who, role] of people) {
          const r = room(live);
          refusedWhole(r, r.person(who, role), fn);
        }
    });

    it('nor with an offline copy that comes back, or in parts that arrive the wrong way round', () => {
      for (const live of ['running', 'paused']) {
        // Deleted offline, while the layout went on.
        const r = room(live);
        const ed = r.person('ed', 'editor');
        ed.d.transact(() => rec(ed.d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'));
        ed.d.transact(() => all(ed.d).delete('s1'));
        expect(r.person('olga', 'owner').edit((d) => rec(d, WAYBILLS_KEY, 'w1').set('note1', 'x'))).toBe('');
        ed.sync();
        const before = json(r.doc);
        expect(ed.sendBytes(Y.encodeStateAsUpdate(ed.d, Y.encodeStateVector(r.doc)))).toBe(OPS_REFUSED_REASON);
        expect(json(r.doc)).toBe(before);
        // The second of two changes first, then the one before it.
        const q = room(live);
        const eve = q.person('ed', 'editor');
        const sent: Uint8Array[] = [];
        eve.d.on('update', (u: Uint8Array) => void sent.push(u));
        eve.d.transact(() => meta(eve.d).set('a', 1));
        eve.d.transact(() => all(eve.d).set('s1', new Y.Map(Object.entries(session('s1', 'setup')))));
        eve.sendBytes(sent[1]!);
        eve.sendBytes(sent[0]!);
        expect(rec(q.doc, OPS_SESSIONS_KEY, 's1').get('status')).toBe(live);
        expect(log(q.doc).has('log-1')).toBe(true);
      }
    });

    it('the host and the owner pause, carry on and end it as before, also several at once from an offline copy', () => {
      for (const [who, role] of [['alice', 'editor'], ['olga', 'owner']] as const) {
        const r = room();
        const host = r.person(who, role);
        taken(r, host, status('paused'));
        taken(r, host, (d) => { status('running')(d); rec(d, OPS_SESSIONS_KEY, 's1').set('host', who); });
        const sv = Y.encodeStateVector(host.d);
        for (const s of ['paused', 'running', 'ended']) host.d.transact(() => status(s)(host.d));
        expect(host.sendBytes(Y.encodeStateAsUpdate(host.d, sv))).toBe('');
        expect(rec(r.doc, OPS_SESSIONS_KEY, 's1').get('status')).toBe('ended');
        // Over: now it can go, with its log.
        taken(r, host, (d) => { all(d).delete('s1'); log(d).delete('log-1'); });
      }
      // Both at once: one pauses it, the other ends it.
      const r = room();
      const [a, b] = [r.person('alice', 'editor'), r.person('olga', 'owner')];
      expect(a.edit(status('paused'))).toBe('');
      expect(b.edit(status('ended'))).toBe('');
      expect(['paused', 'ended']).toContain(rec(r.doc, OPS_SESSIONS_KEY, 's1').get('status'));
    });

    it('one that is only set up can be changed and deleted, also beside one that is paused', () => {
      const r = room('setup');
      taken(r, r.person('ed', 'editor'), (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('name', 'Friday'));
      taken(r, r.person('ed', 'editor'), (d) => all(d).delete('s1'));
      const p = room('paused');
      taken(p, p.person('ed', 'editor'), (d) => all(d).set('s2', new Y.Map(Object.entries(session('s2', 'setup', { host: '' })))));
      taken(p, p.person('ed', 'editor'), (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('name', 'Friday'));
      taken(p, p.person('ed', 'editor'), (d) => all(d).delete('s2'));
    });

    it('needs a copy of the layout only for an update that writes a live session', () => {
      const r = room('paused');
      const ed = r.person('ed', 'editor');
      const copies = guardWork.docCopies;
      expect(ed.edit((d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'))).toBe('');
      expect(guardWork.docCopies).toBe(copies);
      expect(r.person('alice', 'editor').edit(status('ended'))).toBe('');
      expect(guardWork.docCopies).toBe(copies + 1);
    });
  });

  it('whoever starts a session is its host', () => {
    const r = room('setup');
    refusedWhole(r, r.person('ed', 'editor'), (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('status', 'running'));
    taken(r, r.person('ed', 'editor'), (d) => {
      rec(d, OPS_SESSIONS_KEY, 's1').set('status', 'running');
      rec(d, OPS_SESSIONS_KEY, 's1').set('host', 'ed');
    });
    refusedWhole(r, r.person('ed', 'editor'), (d) => rec(d, OPS_SESSIONS_KEY, 's1').set('host', 'alice'));
  });

  it('a layout with no sessions: an editor’s edits pay nothing and go through as before', () => {
    const r = room();
    taken(r, r.person('ed', 'editor'), (d) => rec(d, WAYBILLS_KEY, 'w1').set('to1', 'pl-can'));
  });
});
