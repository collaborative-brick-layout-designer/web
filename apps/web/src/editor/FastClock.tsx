// The fast clock (Live Ops design 5, phase 5): "Fast clock 07:42 (×4)",
// worked out from the session's start and its log's pauses
// (fastClockAt, shared with the desktop), never written to the doc. Only
// this small part ticks, so nothing round it is drawn again each second.

import { useEffect, useState } from 'react';
import { fastClockText, type LogEntry, type OpsSession } from '@cld/parts-catalog/browser';

/** The clock's words now, again each second while it runs ('' when there's none). */
export function useFastClock(session: OpsSession | null, log: readonly LogEntry[]): string {
  const ticking = !!session && session.status === 'running' && session.clockFast > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [ticking]);
  return session ? fastClockText(session, log, ticking ? now : Date.now()) : '';
}

export function FastClock({ session, log, className = '', prefix = '' }: { session: OpsSession | null; log: readonly LogEntry[]; className?: string; prefix?: string }) {
  const text = useFastClock(session, log);
  if (!text) return null;
  return (
    <span className={className} data-testid="ops-fast-clock">
      {prefix}
      {text}
    </span>
  );
}
