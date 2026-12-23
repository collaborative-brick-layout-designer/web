// Edits that arrive in another order than they were made in: parts of them
// wait in the room (ws/pending.ts), and land once nothing is missing before
// them, live and when the layout is opened again, like any other edit.

import '../fuzz/env.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from '@fastify/websocket';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { TRAINS_KEY } from '@cld/ydoc';
import { SESSION_ROOM, SHARED_ROOM, roomStates } from '../fuzz/room.js';
import { DocSession } from './docHub.js';
import { drawingProblems } from './gridGuard.js';
import { handleMessage, landReady, type Sender } from './handler.js';
import { copyBudget, newPace, resetCopyBudgets } from './pacing.js';
import { MAX_PENDING_BYTES, hasReady, pendingBytes, readyBytes } from './pending.js';

beforeAll(() => {
  process.env.FUZZ_SERVER_DIR ??= process.cwd();
});
let open: DocSession[] = [];
beforeEach(() => {
  resetCopyBudgets();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) {
    s.awareness.destroy();
    s.doc.destroy();
  }
  open = [];
});

const ME = 999;
const NOBODY = 4242;

function copyOf(state: Uint8Array, id: number): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  d.clientID = id;
  return d;
}

/** A room with one editor connected, and someone watching. */
function room(state: Uint8Array) {
  const s = new DocSession('arrival-order');
  open.push(s);
  s.load(state, []);
  const log: Uint8Array[] = [];
  s.doc.on('update', (u: Uint8Array) => log.push(u));
  const join = (userId: string) => {
    let closed: string | null = null;
    const ws = { OPEN: 1, readyState: 1, send: () => {}, close: (code: number, why: string) => void (closed ??= `${code} ${why}`) } as unknown as WebSocket;
    s.clients.add(ws);
    s.clientUsers.set(ws, userId);
    const sender: Sender = { layoutId: s.layoutId, userId, client: 'test', noted: new Set(), pace: newPace() };
    return {
      closed: () => closed,
      leave: () => {
        s.clients.delete(ws);
        s.clientUsers.delete(ws);
      },
      send: (u: Uint8Array) => {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, 0);
        syncProtocol.writeUpdate(enc, u);
        handleMessage(ws, s, encoding.toUint8Array(enc), 'editor', sender);
      },
    };
  };
  return { s, log, join };
}

/** Opened again from what was stored: the layout as it was, and the edits since. */
function openedAgain(state: Uint8Array, stored: Uint8Array[]): DocSession {
  const s = new DocSession('arrival-order');
  open.push(s);
  s.load(state, stored);
  landReady(s);
  return s;
}

/** The update without its list of deletions (what replaces a value says so by itself). */
function insertsOnly(update: Uint8Array): Uint8Array {
  const { ds } = Y.decodeUpdate(update);
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, ds.clients.size);
  for (const [client, ranges] of ds.clients) {
    encoding.writeVarUint(enc, client);
    encoding.writeVarUint(enc, ranges.length);
    for (const r of ranges) {
      encoding.writeVarUint(enc, r.clock);
      encoding.writeVarUint(enc, r.len);
    }
  }
  return new Uint8Array([...update.subarray(0, update.length - encoding.length(enc)), 0]);
}

/**
 * Three steps of one editor on `state`: a note, a list entry, and `edit`.
 * The entry exists in two forms: next to an entry of somebody the room
 * hasn't heard from, and as `plain`, with nothing before it.
 */
function threeSteps(state: Uint8Array, edit: (d: Y.Doc) => void, id = ME) {
  const mine = copyOf(state, id);
  const steps: Uint8Array[] = [];
  mine.on('update', (u: Uint8Array) => steps.push(u));
  mine.getMap('notes').set('first', 1);
  const first = Y.encodeStateAsUpdate(mine);
  mine.getMap('notes').set('entry', 1);
  mine.transact(() => edit(mine));
  const nobody = copyOf(state, NOBODY);
  nobody.getArray('entries').push(['theirs']);
  const next = copyOf(first, id);
  Y.applyUpdate(next, Y.encodeStateAsUpdate(nobody, Y.encodeStateVector(copyOf(state, 1))));
  const before = Y.encodeStateVector(next);
  next.getArray('entries').push(['mine']);
  const [note, plain, last] = steps;
  return { note: note!, entry: Y.encodeStateAsUpdate(next, before), plain: plain!, last: insertsOnly(last!), nobody: Y.encodeStateAsUpdate(nobody) };
}

const empty = () => Y.encodeStateAsUpdate(new Y.Doc());
const keep = (d: Y.Doc) => void d.getMap('notes').set('last', 'kept');

describe('edits that arrive out of order', () => {
  it('land when the one before them comes in another form, for everyone, and are still there when opened again', () => {
    const { note, entry, plain, last } = threeSteps(empty(), keep);
    const { s, log, join } = room(empty());
    const me = join('ann');
    for (const u of [entry, last, note]) me.send(u);
    expect(s.doc.getMap('notes').toJSON()).toEqual({ first: 1 });
    const stored = Y.encodeStateAsUpdate(s.doc);
    const since = log.length;
    me.send(plain);
    expect(me.closed()).toBeNull();
    expect(s.doc.getMap('notes').toJSON()).toEqual({ first: 1, entry: 1, last: 'kept' });
    // Everyone gets it, and so does the store.
    const watcher = new Y.Doc();
    for (const u of log) Y.applyUpdate(watcher, u);
    expect(watcher.getMap('notes').toJSON()).toEqual(s.doc.getMap('notes').toJSON());
    for (const again of [openedAgain(Y.encodeStateAsUpdate(s.doc), []), openedAgain(stored, log.slice(since))]) {
      expect(again.doc.getMap('notes').toJSON()).toEqual({ first: 1, entry: 1, last: 'kept' });
    }
  });

  it('land on opening, when the server stopped before they did', () => {
    const { note, entry, plain, last } = threeSteps(empty(), keep);
    const before = room(empty());
    const me = before.join('ann');
    for (const u of [entry, last]) me.send(u);
    const again = openedAgain(Y.encodeStateAsUpdate(before.s.doc), [note, plain]);
    expect(again.doc.getMap('notes').toJSON()).toEqual({ first: 1, entry: 1, last: 'kept' });
    expect(hasReady(again.doc)).toBe(false);
  });

  it('keep waiting through a closed room, and land when what is missing arrives', () => {
    const { note, entry, last, nobody } = threeSteps(empty(), keep);
    const first = room(empty());
    const me = first.join('ann');
    for (const u of [entry, last, note]) me.send(u);
    const second = room(Y.encodeStateAsUpdate(first.s.doc));
    expect(second.s.doc.getMap('notes').toJSON()).toEqual({ first: 1 });
    expect(pendingBytes(second.s.doc)).toBeGreaterThan(0);
    second.join('ben').send(nobody);
    expect(second.s.doc.getArray('entries').toArray()).toEqual(['theirs', 'mine']);
    expect(second.s.doc.getMap('notes').toJSON()).toEqual({ first: 1, last: 'kept' });
    expect(pendingBytes(second.s.doc)).toBe(0);
  });

  it('of someone who was offline land whole, at once or in any order', () => {
    const base = roomStates()[1]!;
    const d = copyOf(base, ME);
    const parts: Uint8Array[] = [];
    d.on('update', (u: Uint8Array) => parts.push(u));
    for (let i = 0; i < 12; i++) d.getMap('notes').set(`n${i}`, i);
    const want = d.getMap('notes').toJSON();
    const orders = [[Y.encodeStateAsUpdate(d)], parts, [...parts].reverse(), [...parts.slice(6), ...parts.slice(0, 6)], [...parts, ...parts]];
    for (const order of orders) {
      const { s, join } = room(base);
      const me = join('ann');
      for (const u of order) me.send(u);
      expect(me.closed()).toBeNull();
      expect(s.doc.getMap('notes').toJSON()).toEqual(want);
      expect(pendingBytes(s.doc)).toBe(0);
      expect(openedAgain(Y.encodeStateAsUpdate(s.doc), []).doc.getMap('notes').toJSON()).toEqual(want);
    }
  });
});

const partOf = (d: Y.Doc, sheet: string) => ((d.getMap('layerData').get(sheet) as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>).get(0);
const grid = (d: Y.Doc) => [...(d.getMap('layerData') as Y.Map<Y.Map<unknown>>).values()].find((l) => l.get('type') === 'grid')!;
const cut = (d: Y.Doc) => (d.getMap('meta').get(TRAINS_KEY) as Y.Map<Y.Map<unknown>>).get('cut-yard')!;
/** What a layout keeps to, whatever order edits arrive in: the room, an edit outside it, and what must stay as it was. */
const RULES: Record<string, { index: number; edit: (d: Y.Doc) => void; stays: (d: Y.Doc) => unknown }> = {
  'a shared module’s parts': { index: SHARED_ROOM.index, edit: (d) => partOf(d, SHARED_ROOM.sheet).set('partNumber', '9999.1'), stays: (d) => partOf(d, SHARED_ROOM.sheet).get('partNumber') },
  'a grid’s cell size': { index: 2, edit: (d) => grid(d).set('gridSizeInStud', 0), stays: (d) => [...drawingProblems(d)] },
  'the sheets while a session runs': { index: SESSION_ROOM.index, edit: (d) => partOf(d, SESSION_ROOM.sheet).set('orientation', 33), stays: (d) => partOf(d, SESSION_ROOM.sheet).get('orientation') },
  'where the cars stand while a session runs': { index: SESSION_ROOM.index, edit: (d) => cut(d).set('position', { brick: SESSION_ROOM.parts[2], from: 0, to: 1, s: 9, facing: 'to' }), stays: (d) => cut(d).get('position') },
};

describe('what a layout keeps to holds in any order', () => {
  for (const [name, { index, edit, stays }] of Object.entries(RULES)) {
    it(name, () => {
      const base = roomStates()[index]!;
      const was = stays(copyOf(base, 1));
      const steps = threeSteps(base, edit);
      expect(stays(copyOf(Y.mergeUpdates([base, steps.note, steps.plain, steps.last]), 1)), 'the edit is one that matters').not.toEqual(was);

      // The room as it is left with edits that wait (stored so, for the ones a session wouldn't take now).
      const waiting = new Y.Doc();
      for (const u of [base, steps.entry, steps.last]) Y.applyUpdate(waiting, u);
      const stored = Y.encodeStateAsUpdate(waiting);

      const { s, log, join } = room(stored);
      const me = join('mel');
      for (const u of [steps.note, steps.plain]) me.send(u);
      const ben = join('ben');
      const other = copyOf(base, 55);
      other.getMap('notes').set('ben', 1);
      ben.send(Y.encodeStateAsUpdate(other, Y.encodeStateVector(copyOf(base, 1))));
      expect(stays(s.doc), 'live').toEqual(was);
      expect(ben.closed()).toBeNull();
      expect(s.doc.getMap('notes').get('ben')).toBe(1);

      for (const again of [openedAgain(Y.encodeStateAsUpdate(s.doc), []), openedAgain(stored, log), openedAgain(stored, [steps.note, steps.plain])]) {
        expect(stays(again.doc), 'opened again').toEqual(was);
      }
    });
  }
});

describe('edits that can’t be looked at yet', () => {
  const base = () => roomStates()[SESSION_ROOM.index]!;
  const moved = { brick: SESSION_ROOM.parts[2], from: 0, to: 1, s: 9, facing: 'to' };
  /** A running session where `who` has moved a cut, but has used up what may be worked out for them for now. */
  function moveLater(who: string) {
    const steps = threeSteps(base(), (d) => cut(d).set('position', moved));
    const waiting = new Y.Doc();
    for (const u of [base(), steps.note, steps.entry, steps.last]) Y.applyUpdate(waiting, u);
    const r = room(Y.encodeStateAsUpdate(waiting));
    const author = r.join(who);
    copyBudget(who).charge(1e12);
    author.send(steps.plain);
    expect(author.closed()).toBeNull();
    expect(hasReady(r.s.doc)).toBe(true);
    let n = 0;
    /** An edit of `other`'s that has nothing to do with it. */
    const edit = (other: { send: (u: Uint8Array) => void }) => {
      const d = new Y.Doc();
      d.getMap('notes').set(`other${n++}`, 1);
      other.send(Y.encodeStateAsUpdate(d));
    };
    return { ...r, author, edit };
  }

  it('wait, and land as their own author’s, whoever edits next', () => {
    // Mel has no part in the session, Alice runs it: her edits don't bring Mel's in, before or after.
    const mel = moveLater('mel');
    const was = cut(mel.s.doc).get('position');
    const alice = mel.join('alice');
    mel.edit(alice);
    expect(hasReady(mel.s.doc)).toBe(true);
    resetCopyBudgets();
    mel.edit(alice);
    expect(hasReady(mel.s.doc)).toBe(false);
    expect(cut(mel.s.doc).get('position')).toEqual(was);
    expect([alice.closed(), mel.author.closed()]).toEqual([null, null]);

    // The other way round: Alice's lands with an edit of Mel's.
    const host = moveLater('alice');
    const other = host.join('mel');
    host.edit(other);
    expect(cut(host.s.doc).get('position')).toEqual(was);
    resetCopyBudgets();
    host.edit(other);
    expect(cut(host.s.doc).get('position')).toEqual(moved);
    expect(hasReady(host.s.doc)).toBe(false);
  });

  it('are nobody’s in particular once their author has left', () => {
    const host = moveLater('alice');
    const was = cut(host.s.doc).get('position');
    host.author.leave();
    resetCopyBudgets();
    host.edit(host.join('mel'));
    expect(hasReady(host.s.doc)).toBe(false);
    expect(cut(host.s.doc).get('position')).toEqual(was);
  });

  it('count towards what a room holds waiting', () => {
    const long = 'x'.repeat(Math.ceil(MAX_PENDING_BYTES * 0.6));
    const { s, join } = room(empty());
    const people = ['ann', 'ben'].map((who, i) => ({ who, me: join(who), steps: threeSteps(empty(), (d) => void d.getMap('notes').set(`long${i}`, long), ME + i) }));
    for (const { who, me, steps } of people) {
      for (const u of [steps.note, Y.mergeUpdates([steps.entry, steps.last])]) me.send(u);
      copyBudget(who).charge(1e12);
      me.send(steps.plain);
      expect(readyBytes(s.doc) + pendingBytes(s.doc)).toBeLessThanOrEqual(MAX_PENDING_BYTES);
    }
    expect(readyBytes(s.doc)).toBeGreaterThan(long.length);
    expect(people.map(({ me }) => me.closed())).toEqual([null, '1008 unreadable_update']);
    // What was taken in lands once it can be looked at.
    resetCopyBudgets();
    const d = new Y.Doc();
    d.getMap('notes').set('carl', 1);
    join('carl').send(Y.encodeStateAsUpdate(d));
    expect(s.doc.getMap('notes').get('long0')).toBe(long);
    expect(readyBytes(s.doc)).toBe(0);
  });
});
