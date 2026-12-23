// A change that deletes a great many things isn't swept (bigDeletes.ts); any other is, as before.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SWEEP_MAX, skipSweepAfterBigDeletes } from '../bigDeletes';

/** A doc with a log of `n` entries of ten structs each, loaded as the editor loads one. */
function withLog(n: number): Y.Doc {
  const made = new Y.Doc();
  made.transact(() => {
    const log = new Y.Map<Y.Map<number>>();
    made.getMap('meta').set('log', log);
    for (let i = 0; i < n; i++) {
      const e = new Y.Map<number>();
      for (let f = 0; f < 9; f++) e.set(`f${f}`, i);
      log.set(`e${i}`, e);
    }
  });
  const doc = new Y.Doc();
  skipSweepAfterBigDeletes(doc);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(made));
  return doc;
}
const log = (doc: Y.Doc) => doc.getMap('meta').get('log') as Y.Map<Y.Map<number>>;
const empty = (doc: Y.Doc, n: number) => doc.transact(() => { for (let i = 0; i < n; i++) log(doc).delete(`e${i}`); });
const structs = (doc: Y.Doc) => [...doc.store.clients.values()].flat();

describe('deleting a great many things at once', () => {
  it('leaves the deleted ones as they are, and sends and shows the same', () => {
    const n = SWEEP_MAX / 10 + 1;
    const doc = withLog(n);
    const before = structs(doc).length;
    let sent: Uint8Array | null = null;
    doc.on('update', (u: Uint8Array) => (sent = u));
    empty(doc, n);
    expect(log(doc).size).toBe(0);
    expect(structs(doc).length).toBe(before);
    expect(sent!.length).toBeLessThan(100);
    // The next change is swept as usual.
    expect(doc.gc).toBe(true);
    log(doc).set('x', new Y.Map<number>([['a', 1]]));
    log(doc).delete('x');
    expect(structs(doc).filter((s) => s instanceof Y.GC)).toHaveLength(1);
  });

  it('an ordinary delete is swept', () => {
    const doc = withLog(50);
    empty(doc, 50);
    // Each entry's nine fields are one empty struct.
    expect(structs(doc).filter((s) => s instanceof Y.GC)).toHaveLength(50);
  });
});
