// Deleting a great many things at once (a past session with its log of
// 20,000 entries) without a pause. After such a change Yjs swaps each
// deleted struct for an empty one and joins those next to each other, taking
// the joined ones out of one long list a few at a time: seconds of work for
// 200,000 structs, in every open tab. For a change that big it is left out:
// this tab then holds on to the deleted contents until the layout is opened
// again (the server's copy has them swept). Nothing that is sent, saved or
// shown differs.

import type * as Y from 'yjs';

/** Changes that delete more structs than this (their clock lengths added up) aren't swept. */
export const SWEEP_MAX = 20_000;

/** Follow `doc` for as long as it lives. */
export function skipSweepAfterBigDeletes(doc: Y.Doc): void {
  let skipped = false;
  // (Sent right before the sweep, which looks at `doc.gc`.)
  doc.on('beforeObserverCalls', (tr: Y.Transaction) => {
    if (!doc.gc) return;
    let n = 0;
    for (const ranges of tr.deleteSet.clients.values()) for (const r of ranges) n += r.len;
    if (n <= SWEEP_MAX) return;
    doc.gc = false;
    skipped = true;
  });
  doc.on('afterTransactionCleanup', () => {
    if (!skipped) return;
    skipped = false;
    doc.gc = true;
  });
}
