// Live Ops › Print… (Live Ops design 5, phase 5): car cards (8 to a page),
// waybills (4 to a page) or switch lists (a page or more per job), on
// Letter or A4. The pages are laid out by the shared page table, so the
// desktop's PDFs match them, and printed from a new window. Nothing is a
// dead end: a choice with nothing to print says why and where to make it.

import { useMemo, useRef, useState } from 'react';
import { paperFor, switchLists, type OpsSession, type PaperSize, type SwitchList } from '@cld/parts-catalog/browser';
import { HelpButton } from '../help/HelpButton';
import { useLengthUnit } from '../theme/PrefsProvider';
import type { ExportHandle } from './ExportImageDialog';
import { openLiveOps, type OpsView } from './ops';
import {
  carCardPages, paperCounts, paperPages, paperworkHtml, paperworkInput, PAPER_KIND_TITLE, printedNow, renderThumb, switchListPagesHtml, waybillPages, type PaperKind,
} from './paperwork';
import { useEscape } from './useEscape';

interface Props {
  view: OpsView;
  session: OpsSession | null;
  layoutTitle: string;
  exportImageRef: React.MutableRefObject<ExportHandle | null>;
  onClose: () => void;
  /** Open the Trains panel (to add cars). */
  onTrains: () => void;
}

const btn = 'rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-50';
const primary = 'h-9 rounded-control bg-accent px-3 text-xs font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-50';

const HELP: Record<PaperKind, 'ops.carCard' | 'ops.waybillCard' | 'ops.switchList'> = { carCards: 'ops.carCard', waybills: 'ops.waybillCard', switchLists: 'ops.switchList' };
const WHAT: Record<PaperKind, (n: number, pages: number) => string> = {
  carCards: (n, p) => `${n === 1 ? '1 car' : `${n} cars`}, 8 to a page: ${pages(p)}`,
  waybills: (n, p) => `${n === 1 ? '1 waybill' : `${n} waybills`}, 4 to a page: ${pages(p)}`,
  switchLists: (n, p) => `${n === 1 ? '1 job' : `${n} jobs`}, a page or more each: ${pages(p)}`,
};
const pages = (p: number) => (p === 1 ? '1 page' : `${p} pages`);

/** The canvas as a PNG file. */
function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

export function PrintPaperworkDialog({ view, session, layoutTitle, exportImageRef, onClose, onTrains }: Props) {
  useEscape(onClose);
  const unit = useLengthUnit();
  const [paper, setPaper] = useState<PaperSize>(() => paperFor(unit));
  const input = useMemo(() => paperworkInput(view, session), [view, session]);
  const counts = useMemo(() => paperCounts(input), [input]);
  const pageCounts = useMemo(() => paperPages(input, paper), [input, paper]);
  const first = (['switchLists', 'carCards', 'waybills'] as const).find((k) => counts[k] > 0) ?? 'switchLists';
  const [kind, setKind] = useState<PaperKind>(first);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const urls = useRef<string[]>([]);

  const why: Record<PaperKind, { text: string; fix: string; go: () => void } | null> = {
    carCards: counts.carCards > 0 ? null : { text: 'There are no cars on this layout yet.', fix: 'Open Trains', go: () => { onClose(); onTrains(); } },
    waybills: counts.waybills > 0 ? null : { text: 'No waybills yet.', fix: 'Open Waybills', go: () => { onClose(); openLiveOps({ tab: 'waybills' }); } },
    switchLists: counts.switchLists > 0 ? null : { text: 'No jobs yet.', fix: 'Open Jobs', go: () => { onClose(); openLiveOps({ tab: 'jobs' }); } },
  };
  const chosen = why[kind] ? null : kind;

  async function print() {
    if (!chosen) return;
    // Opened now, while the click still counts (a window opened later would be blocked).
    const win = window.open('', '_blank');
    if (!win) {
      setError('Pop-up blocked: allow pop-ups for this site and try again.');
      return;
    }
    const title = `${PAPER_KIND_TITLE[chosen]} · ${layoutTitle || 'Layout'}`;
    win.document.write(paperworkHtml(title, paper));
    win.document.close();
    setBusy(true);
    setError('');
    const free = () => {
      for (const u of urls.current) URL.revokeObjectURL(u);
      urls.current = [];
    };
    try {
      const d = win.document;
      let made: HTMLElement[];
      if (chosen === 'carCards') made = carCardPages(d, input, paper);
      else if (chosen === 'waybills') made = waybillPages(d, input, paper);
      else {
        // Each job's map first (a file each), then the pages.
        const thumbs = new Map<string, string | null>();
        const handle = exportImageRef.current;
        if (handle?.picturesReady) await handle.picturesReady();
        for (const list of switchLists(input)) {
          if (win.closed) return;
          const lines = view.spotLines.filter((l) => list.places.includes(l.place));
          const canvas = handle && lines.length > 0 ? renderThumb(handle, lines, paper) : null;
          const blob = canvas ? await canvasBlob(canvas) : null;
          const url = blob ? URL.createObjectURL(blob) : null;
          if (url) urls.current.push(url);
          thumbs.set(list.job, url);
          await new Promise((res) => setTimeout(res, 0));
        }
        made = switchListPagesHtml(d, input, paper, { title: layoutTitle, printed: printedNow(), thumb: (l: SwitchList) => thumbs.get(l.job) ?? null });
      }
      if (win.closed) {
        free();
        return;
      }
      d.body.append(...made);
      d.getElementById('making')?.remove();
      win.addEventListener('pagehide', free, { once: true });
      // Printed from here, not from a <script> in the page: the CSP allows none.
      win.setTimeout(() => win.print(), 400);
      onClose();
    } catch (e) {
      free();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-label="Print the paperwork" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" onClick={onClose}>
      <div className="flex w-[26rem] max-w-full flex-col gap-3 rounded-lg border border-border bg-panel p-5 text-sm shadow-xl" onClick={(e) => e.stopPropagation()} data-testid="print-paperwork">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">Print the paperwork</h2>
          <HelpButton helpKey="ops.print" />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">What to print</legend>
          {(['carCards', 'waybills', 'switchLists'] as const).map((k) => {
            const no = why[k];
            return (
              <div key={k} className={`rounded-card border p-2 ${kind === k && !no ? 'border-accent' : 'border-line'}`} data-paper={k}>
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 font-semibold">
                    <input type="radio" name="paper-kind" checked={kind === k} disabled={!!no} onChange={() => setKind(k)} />
                    {PAPER_KIND_TITLE[k]}
                  </label>
                  <HelpButton helpKey={HELP[k]} />
                </div>
                {no ? (
                  <p className="mt-1 flex flex-wrap items-center gap-2 pl-6 text-xs text-muted" data-testid="paper-why">
                    {no.text}
                    <button type="button" className={btn} onClick={no.go}>
                      {no.fix}
                    </button>
                  </p>
                ) : (
                  <p className="mt-1 pl-6 text-xs text-muted" data-testid="paper-what">{WHAT[k](counts[k], pageCounts[k])}</p>
                )}
              </div>
            );
          })}
        </fieldset>
        <label className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold">Paper</span>
          <select aria-label="Paper" className="rounded border border-border bg-bg px-2 py-1 text-sm" value={paper} onChange={(e) => setPaper(e.target.value as PaperSize)} data-testid="paper-size">
            <option value="letter">Letter (8.5 × 11 in)</option>
            <option value="a4">A4 (210 × 297 mm)</option>
          </select>
        </label>
        <p className="-mt-2 text-xs text-muted">{unit === 'ftin' ? 'Letter, because your units are feet and inches.' : 'A4, because your units aren’t feet and inches.'} Change it here for this print.</p>
        {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primary} disabled={!chosen || busy} onClick={() => void print()} data-testid="paper-print">
            {busy ? 'Working…' : 'Open print preview'}
          </button>
        </div>
      </div>
    </div>
  );
}
