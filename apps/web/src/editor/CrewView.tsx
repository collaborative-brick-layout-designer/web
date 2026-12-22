// The crew view on a phone (Live Ops design 4.4, 5; phase 5): while a
// session runs, each person in its crew gets their own switch list over
// the map: a banner with the session, their role and job and the fast
// clock, then the list as a card per stop, the same rows the printed
// switch list has (switchLists, shared with the desktop). It follows
// every move live: a change shows "updated" for a moment and the rows
// that changed light up once. Show me finds a car on the map. It starts
// folded to its banner so the map stays free for moving cars. Viewers who
// are crew get it too. `?crew=1` opens it on a bigger screen.

import { useEffect, useMemo, useRef, useState } from 'react';
import { switchLists, type OpsSession, type SwitchList } from '@cld/parts-catalog/browser';
import { HelpButton } from '../help/HelpButton';
import { showSpot } from './fitChecks';
import { FastClock } from './FastClock';
import { type OpsView } from './ops';
import { paperworkInput } from './paperwork';
import { roleName, type SessionState } from './sessions';

/** How long "updated" shows, and a changed row stays lit. */
const UPDATED_MS = 3000;
const FLASH_MS = 2000;

/** The session a crew view is for: the running one, or a paused one (its clock frozen). */
export function crewSession(state: SessionState | null): OpsSession | null {
  if (!state) return null;
  return state.running ?? (state.current?.status === 'paused' ? state.current : null);
}

/** The jobs a person's list is for: a crew's job, the jobs that stop at a yardmaster's yards, every job for a dispatcher. */
export function crewJobs(state: SessionState, view: Pick<OpsView, 'jobs'>, userId: string): string[] {
  const s = crewSession(state);
  if (!s || userId === '') return [];
  const me = s.crew.filter((c) => c.userId === userId);
  const out = new Set<string>();
  for (const j of view.jobs)
    for (const c of me)
      if (c.role === 'dispatcher' || (c.role === 'crew' && c.job === j.id) || (c.role === 'yardmaster' && j.stops.some((st) => c.places.includes(st.place)))) out.add(j.id);
  return view.jobs.filter((j) => out.has(j.id)).map((j) => j.id);
}

/** Whether you get the crew view: a session runs (or is paused) and you are in its crew. */
export function inCrew(state: SessionState | null, userId: string): boolean {
  const s = crewSession(state);
  return !!s && userId !== '' && s.crew.some((c) => c.userId === userId);
}

const rowKey = (stop: number, kind: string, car: string) => `${stop}|${kind}|${car}`;

function rowsOf(list: SwitchList | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of list?.stops ?? []) for (const r of st.rows) out.set(rowKey(st.index, r.kind, r.car), JSON.stringify(r));
  return out;
}

interface Props {
  view: OpsView;
  state: SessionState;
  userId: string;
  /** Open on its list at first (`?crew=1`). */
  open?: boolean;
}

export function CrewView({ view, state, userId, open = false }: Props) {
  const s = crewSession(state)!;
  const me = s.crew.filter((c) => c.userId === userId);
  const jobs = crewJobs(state, view, userId);
  const [picked, setPicked] = useState('');
  const job = jobs.includes(picked) ? picked : (jobs[0] ?? '');
  const [expanded, setExpanded] = useState(open);
  const list = useMemo(() => (job ? switchLists(paperworkInput(view, s), [job])[0] : undefined), [view, s, job]);
  const moves = list ? list.stops.reduce((n, st) => n + st.rows.length, 0) : 0;

  // What changed since the list was last shown: "updated", and those rows lit once.
  const last = useRef<{ job: string; rows: Map<string, string> } | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const sig = JSON.stringify(list ?? null);
  useEffect(() => {
    const rows = rowsOf(list);
    const was = last.current;
    last.current = { job, rows };
    if (!was || was.job !== job) return;
    const changed = new Set([...rows].filter(([k, v]) => was.rows.get(k) !== v).map(([k]) => k));
    const gone = [...was.rows.keys()].some((k) => !rows.has(k));
    if (changed.size === 0 && !gone) return;
    setUpdatedAt(Date.now());
    setFlash(changed);
    const t1 = window.setTimeout(() => setFlash(new Set()), FLASH_MS);
    const t2 = window.setTimeout(() => setUpdatedAt(0), UPDATED_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
    // (sig: the list's rows; `list` itself is new each time the doc changes.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, job]);

  const jobName = view.jobs.find((j) => j.id === job)?.name || (job ? 'A job' : '');
  const role = me.map((c) => roleName(c.role)).filter((r, i, all) => all.indexOf(r) === i).join(' and ');
  const show = (car: string) => {
    const p = view.points.get(car);
    if (!p) return;
    showSpot(p);
    setExpanded(false);
  };

  return (
    <section
      aria-label="Your switch list"
      data-testid="crew-view"
      data-no-gesture
      className="pointer-events-auto absolute inset-x-2 bottom-2 z-20 flex max-h-[60%] flex-col overflow-hidden rounded-card border border-line bg-panel text-sm shadow-pop"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button type="button" className="min-h-11 min-w-0 flex-1 text-left" aria-expanded={expanded} data-testid="crew-toggle" onClick={() => setExpanded(!expanded)}>
          <span className="block truncate font-semibold" data-testid="crew-banner">
            {s.name}
            {s.status === 'paused' ? ' (paused)' : ''} · you’re the {role}
            {jobName ? ` · ${jobName}` : ''}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
            <FastClock session={s} log={state.log} className="font-semibold tabular-nums text-ink" />
            <span data-testid="crew-moves">{job ? (moves === 0 ? 'Nothing to do yet' : moves === 1 ? '1 move' : `${moves} moves`) : 'No job yet'}</span>
            <span aria-hidden>{expanded ? '▾' : '▴'}</span>
          </span>
        </button>
        <span
          role="status"
          data-testid="crew-updated"
          className={`rounded-full bg-accent px-2 py-0.5 text-xs font-bold text-accent-ink transition-opacity duration-700 ${updatedAt ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
          aria-hidden={!updatedAt}
        >
          {updatedAt ? 'updated' : ''}
        </span>
        <HelpButton helpKey="ops.phone" />
      </div>
      {expanded && (
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto border-t border-line px-3 py-2" data-testid="crew-list">
          {jobs.length > 1 && (
            <label className="flex items-center gap-2 text-xs font-semibold">
              Job
              <select aria-label="Job" className="min-h-11 flex-1 rounded border border-border bg-bg px-2 text-sm font-normal" value={job} onChange={(e) => setPicked(e.target.value)}>
                {jobs.map((id) => (
                  <option key={id} value={id}>{view.jobs.find((j) => j.id === id)?.name || 'A job'}</option>
                ))}
              </select>
            </label>
          )}
          {!list ? (
            <p className="text-xs text-muted">
              {view.jobs.length === 0 ? 'There are no jobs on this layout yet.' : me.some((c) => c.role === 'crew') ? 'The host hasn’t given you a job yet.' : 'None of the jobs stop at your yard yet.'}
            </p>
          ) : (
            <>
              {list.meta.slice(1).map((m) => (
                <p key={m} className="text-xs text-muted">{m}</p>
              ))}
              <ol className="flex flex-col gap-2" aria-label="Stops">
                {list.stops.map((st) => (
                  <li key={st.index} className="rounded-card border border-line p-2" data-crew-stop={st.index}>
                    <h3 className="font-semibold">{st.title}</h3>
                    {st.rows.length === 0 ? (
                      <p className="text-xs text-muted">{st.empty}</p>
                    ) : (
                      <ul className="mt-1 flex flex-col gap-1">
                        {st.rows.map((r) => {
                          const lit = flash.has(rowKey(st.index, r.kind, r.car));
                          return (
                            <li
                              key={`${r.kind}-${r.car}`}
                              data-crew-row={r.car}
                              data-kind={r.kind}
                              data-changed={lit ? 'true' : undefined}
                              className={`flex items-center gap-2 rounded px-1 py-0.5 text-xs transition-colors duration-1000 ${lit ? 'bg-amber-200 dark:bg-amber-800' : ''}`}
                            >
                              <span className="min-w-0 flex-1">
                                <b>{r.action}</b> {r.short} {r.label} · {r.type} · {r.load}
                                <br />
                                <span className="text-muted">
                                  {r.from} → {r.to}
                                </span>
                              </span>
                              {view.points.has(r.car) && (
                                <button type="button" className="min-h-11 rounded border border-border px-2 text-xs hover:bg-soft" onClick={() => show(r.car)}>
                                  Show me
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
              <div className="rounded-card border border-line p-2">
                <h3 className="font-semibold">{list.train.title}</h3>
                {list.train.rows.length === 0 ? (
                  <p className="text-xs text-muted">{list.train.empty}</p>
                ) : (
                  <ol className="mt-1 list-decimal pl-5 text-xs">
                    {list.train.rows.map((r, i) => (
                      <li key={`${r.stock}-${i}`}>
                        {r.short} {r.label} · {r.type} · {r.load}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
