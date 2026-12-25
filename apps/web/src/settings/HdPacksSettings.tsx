// Settings › HD pictures: a switch for each HD pack the server has, and who
// made its pictures. Not there at all while the server has none.

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { HdPack } from '../parts/hdPictures';
import { usePreferences } from '../theme/PrefsProvider';
import { LoadFailed } from '../ui/LoadFailed';
import { useEscape } from '../editor/useEscape';
import { Switch } from './Switch';

export function HdPacksSettings({ packs }: { packs: readonly HdPack[] }) {
  const { prefs, setPrefs } = usePreferences();
  const [details, setDetails] = useState<HdPack | null>(null);
  const on = prefs.hdPacks ?? [];
  // A pack that is away now stays chosen: it counts again if it comes back.
  const turn = (ids: string[], show: boolean) => setPrefs({ hdPacks: [...on.filter((id) => !ids.includes(id)), ...(show ? ids : [])] });
  const all = packs.map((p) => p.id);
  const everyOn = all.every((id) => on.includes(id));
  return (
    <>
      <div className="text-sm text-muted">
        Sharper pictures for the parts on your maps, in lists, prints and pictures you share. Only you see the change, and layouts stay as they are.
      </div>
      {packs.length > 1 && (
        <Row title="All of them" hint="They take a little longer to load the first time.">
          <Switch label="Show all HD pictures" checked={everyOn} onChange={(v) => turn(all, v)} />
        </Row>
      )}
      <ul className="flex flex-col gap-3">
        {packs.map((p) => {
          const n = Object.keys(p.pictures).length;
          return (
            <li key={p.id} data-testid={`hd-pack-${p.id}`}>
              <Row
                title={p.name}
                hint={
                  <>
                    {n === 1 ? '1 picture' : `${n} pictures`} for the {p.parent} parts ·{' '}
                    <button type="button" className="font-semibold text-accent-text underline" aria-label={`Who made ${p.name}`} onClick={() => setDetails(p)}>
                      Who made them
                    </button>
                  </>
                }
              >
                <Switch label={`Show ${p.name}`} checked={on.includes(p.id)} onChange={(v) => turn([p.id], v)} />
              </Row>
            </li>
          );
        })}
      </ul>
      {details && <HdCredits id={details.id} name={details.name} onClose={() => setDetails(null)} />}
    </>
  );
}

function Row({ title, hint, children }: { title: string; hint: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-[15px] font-semibold">{title}</div>
        <div className="text-sm text-muted">{hint}</div>
      </div>
      {children}
    </div>
  );
}

/** Who made what a pack's pictures were drawn from: their licenses (CC BY) ask to say so. */
export function HdCredits({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  useEscape(onClose);
  const q = useQuery({ queryKey: ['hd-pack', id], queryFn: () => api.parts.hdPack(id) });
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Who made ${name}`}
        className="flex max-h-[85dvh] w-full max-w-lg flex-col gap-3 rounded-section border border-line bg-panel p-5 text-ink shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-display text-lg font-bold">Who made {name}</h2>
        {q.isLoading && <p className="text-sm text-muted">Loading…</p>}
        {q.isError && <LoadFailed what="The names" query={q} />}
        {q.data && (
          <>
            <p className="text-sm text-muted">
              {q.data.pictures === 1 ? '1 picture' : `${q.data.pictures} pictures`} for the {q.data.parent} parts, version {q.data.version}. They were
              drawn from:
            </p>
            <ul className="flex min-h-0 flex-col gap-3 overflow-y-auto text-sm" data-testid="hd-credits">
              {q.data.credits.map((c, i) => (
                <li key={i}>
                  <div className="font-semibold">
                    {c.source ? (
                      <a href={c.source} target="_blank" rel="noreferrer" className="text-accent-text underline">
                        {c.author}
                      </a>
                    ) : (
                      c.author
                    )}
                  </div>
                  <div className="text-muted">License: {c.license}</div>
                  {c.changes && <div className="text-muted">Changes: {c.changes}</div>}
                  <div className="break-words text-xs text-muted">
                    {c.parts.length === q.data.pictures && c.parts.length > 1 ? 'For all the pictures' : `For: ${c.parts.join(', ')}`}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        <button type="button" onClick={onClose} className="min-h-11 self-end rounded-control border border-border px-4 text-sm font-semibold hover:bg-soft">
          Close
        </button>
      </div>
    </div>
  );
}
