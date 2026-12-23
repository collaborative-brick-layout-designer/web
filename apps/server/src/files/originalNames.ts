// A layout remembers which files it was made from: a module's `sourceFile`,
// and the background picture's `path` when a desktop set it. Only their
// names are kept and given out here. Desktops before 2.1.22 send where the
// file is on the computer it came from; what they send is cut to the name.
//
//   withNames(bytes)    a stored or uploaded document, as it is given out:
//                       the same document, names only
//   keepNames(doc)      a live room takes changes in with names only. The
//                       change itself is cut, under its own Yjs id: no
//                       second edit for the desktop to answer, and its undo
//                       stays its own. Everyone else, and the database, get
//                       the cut one.
//   settleNames(doc)    a document stored before this, as its room opens: an
//                       edit of the server's, so an open page that still has
//                       the old one follows. Stored with the next save.

import * as Y from 'yjs';
import { cutToName, nameOf, sidecarBlobHash, sidecarWithNames } from '@cld/ydoc';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Y.AbstractType);

/** The parts of a Yjs item this needs. */
interface Entry {
  parentSub: string | null;
  deleted: boolean;
  content: { arr?: unknown[] };
}

/** Cut what one map entry holds: the sidecar (`meta.cache`) or a module of it (`sidecarItems` `m:<id>`). */
function cutEntry(e: Entry, hashes: WeakMap<object, string>): boolean {
  const key = e.parentSub;
  const arr = e.content?.arr;
  if (!key || !arr || (key !== 'cache' && !key.startsWith('m:'))) return false;
  let changed = false;
  arr.forEach((v, i) => {
    if (!isObj(v)) return;
    const next = key === 'cache' ? sidecarWithNames(v) : cutToName(v, 'sourceFile');
    if (next === v) return;
    if (key === 'cache') hashes.set(next, sidecarBlobHash(v));
    arr[i] = next;
    changed = true;
  });
  return changed;
}

/** Keep names only in `doc` from now on, in every change it takes in. `onCut`: something was cut. */
export function keepNames(doc: Y.Doc, onCut?: () => void): void {
  /** Each cut sidecar, with what `sidecarItems.__blob` calls it before the cut. */
  const hashes = new WeakMap<object, string>();
  doc.on('beforeObserverCalls', (tr: Y.Transaction) => {
    let changed = false;
    for (const [client, now] of tr.afterState) {
      const before = tr.beforeState.get(client) ?? 0;
      if (now === before) continue;
      const structs = doc.store.clients.get(client) ?? [];
      for (let i = structs.length - 1; i >= 0; i--) {
        const s = structs[i]!;
        if (s.id.clock + s.length <= before) break;
        if (cutEntry(s as unknown as Entry, hashes)) changed = true;
      }
    }
    // The items name the sidecar they go with by its hash (@cld/ydoc): it has another one now.
    const cache = doc.getMap('meta').get('cache');
    const was = isObj(cache) ? hashes.get(cache) : undefined;
    if (was !== undefined) {
      const blob = (doc.getMap('sidecarItems') as unknown as { _map: Map<string, Entry> })._map.get('__blob');
      const arr = blob && !blob.deleted ? blob.content.arr : undefined;
      if (arr && arr[arr.length - 1] === was) {
        arr[arr.length - 1] = sidecarBlobHash(cache);
        changed = true;
      }
    }
    if (changed) onCut?.();
  });
}

/**
 * Who settleNames writes as: fixed, so that doing it again after a restart,
 * before it was stored, makes the same edit; and lower than any app's, so an
 * edit somebody made meanwhile wins over it (as @cld/ydoc RECORD_MAPS, whose
 * clients are 1 to 9; never change or reuse it).
 */
const NAMES_CLIENT = 10;

/** Put names in a stored document that has places. Makes no change when there is nothing to cut. Returns true when it changed anything. */
export function settleNames(doc: Y.Doc): boolean {
  const meta = doc.getMap('meta');
  const items = doc.getMap('sidecarItems');
  const cache = meta.get('cache');
  const next = isObj(cache) ? sidecarWithNames(cache) : cache;
  const modules: [string, Obj][] = [];
  for (const key of [...items.keys()].filter((k) => k.startsWith('m:')).sort()) {
    const v = items.get(key);
    if (!isObj(v)) continue;
    const cutTo = cutToName(v, 'sourceFile');
    if (cutTo !== v) modules.push([key, cutTo]);
  }
  if (next === cache && modules.length === 0) return false;
  // The items still go with the sidecar, under its new hash (@cld/ydoc sidecarBlobHash).
  const together = isObj(cache) && items.get('__blob') === sidecarBlobHash(cache);
  const as = doc.clientID;
  if (!Y.decodeStateVector(Y.encodeStateVector(doc)).has(NAMES_CLIENT)) doc.clientID = NAMES_CLIENT;
  try {
    doc.transact(() => {
      for (const [key, v] of modules) items.set(key, v);
      if (next !== cache) {
        meta.set('cache', next);
        if (together) items.set('__blob', sidecarBlobHash(next));
      }
    });
  } finally {
    doc.clientID = as;
  }
  return true;
}

/** Whether a document's bytes may hold a file's place: most don't, and aren't opened. */
function mayHavePlaces(bytes: Buffer): boolean {
  const looksCuttable = (key: string): boolean => {
    for (let at = bytes.indexOf(key); at >= 0; at = bytes.indexOf(key, at + key.length)) {
      let p = at + key.length;
      // As plain JSON text (older documents): open it.
      if (bytes[p] === 0x22) return true;
      // A string follows: its length (7 bits a byte), then its UTF-8.
      if (bytes[p++] !== 119) continue;
      let length = 0;
      for (let shift = 0; shift < 28; shift += 7) {
        const b = bytes[p++] ?? 0;
        length += (b & 0x7f) << shift;
        if (b < 0x80) break;
      }
      const text = bytes.toString('utf8', p, p + length);
      if (nameOf(text) !== text) return true;
    }
    return false;
  };
  return looksCuttable('sourceFile') || (bytes.includes('backgroundImage') && looksCuttable('path'));
}

/** A document (y-update bytes) with names only: the same bytes when there is nothing to cut, or when they can't be read. */
export function withNames(bytes: Uint8Array): Uint8Array {
  if (!mayHavePlaces(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) return bytes;
  const doc = new Y.Doc();
  try {
    let changed = false;
    keepNames(doc, () => (changed = true));
    Y.applyUpdate(doc, bytes);
    return changed ? Y.encodeStateAsUpdate(doc) : bytes;
  } catch {
    return bytes;
  } finally {
    doc.destroy();
  }
}
