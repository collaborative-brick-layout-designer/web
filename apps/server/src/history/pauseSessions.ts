// An operating session runs in the layout and at the time it was started
// in (Live Ops design 4). A copy of the layout, or a file opened as a new
// one, can hold one that was running then: its host may be someone else,
// and only the host ends it, so the track would stay locked for everyone
// else. It is paused instead: whoever may edit
// the layout carries on with it or ends it.

import { randomUUID } from 'node:crypto';
import type * as Y from 'yjs';
import { OPS_LOG_KEY, OPS_SESSIONS_KEY, readRecordsFromDoc, writeRecord } from '@cld/ydoc';
import { asLogEntry, asSession } from '@cld/parts-catalog/browser';

/** Pause every running session in `doc`, its clock stopped at the last thing its log says. Returns how many. */
export function pauseSessions(doc: Y.Doc): number {
  const running = readRecordsFromDoc(doc, OPS_SESSIONS_KEY).map((r) => asSession(r)).filter((s) => s.status === 'running');
  if (running.length === 0) return 0;
  const log = readRecordsFromDoc(doc, OPS_LOG_KEY).map((r) => asLogEntry(r));
  doc.transact(() => {
    for (const s of running) {
      const at = log.reduce((t, e) => (e.session === s.id ? Math.max(t, e.at) : t), s.startedAt);
      if (s.host !== '') writeRecord(doc, OPS_LOG_KEY, { id: `log-${randomUUID()}`, session: s.id, at, by: s.host, kind: 'status', what: s.id, from: 'running', to: 'paused', note: '' });
      writeRecord(doc, OPS_SESSIONS_KEY, { id: s.id, status: 'paused' });
    }
  });
  return running.length;
}
