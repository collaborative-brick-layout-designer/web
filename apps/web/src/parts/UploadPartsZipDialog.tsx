// Upload a zip of parts: every <name>.xml with its <name>.gif or .png becomes
// one of your custom parts, and a <name>.set.xml a set (what the desktop app's
// "Upload to server..." sends). The zip is read here in your browser; each
// part goes through the same checks as a single upload. Uploading a re-exported
// zip updates what you have under the same numbers.

import { useRef, useState, type DragEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useEscape } from '../editor/useEscape';
import { HelpButton } from '../help/HelpButton';
import { mineByNumber, scanPartsZip, sourceFromFile, uploadParts, ZipRefused, type UploadReport, type ZipScan } from './partsZip';

type Phase = 'pick' | 'reading' | 'ready' | 'sending' | 'done';

export function UploadPartsZipDialog({ onClose }: { onClose: () => void }) {
  // While parts are being sent, Esc is Stop: the box stays to say what was added.
  useEscape(() => {
    if (phase === 'sending') stop.current = true;
    else onClose();
  });
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const [phase, setPhase] = useState<Phase>('pick');
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [scan, setScan] = useState<ZipScan | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0, current: '' });
  const [report, setReport] = useState<UploadReport | null>(null);
  const stop = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  async function take(file: File | undefined) {
    if (!file) return;
    setError(null);
    setFileName(file.name);
    setPhase('reading');
    try {
      const found = await scanPartsZip(sourceFromFile(file));
      if (found.items.length === 0 && found.skipped.length === 0) throw new ZipRefused('There are no parts in that zip: it needs a .xml and a .gif or .png with the same name for each part.');
      setScan(found);
      setPhase('ready');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That zip couldn’t be read.');
      setPhase('pick');
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    void take(e.dataTransfer.files[0]);
  }

  async function send() {
    if (!scan || !me.data?.user) return;
    setPhase('sending');
    stop.current = false;
    try {
      // Fresh list: what you have now decides what is an update.
      const existing = await api.customParts.list();
      const mine = mineByNumber(existing.parts, me.data.user.id);
      const result = await uploadParts(
        scan.items,
        mine,
        api.customParts,
        (done, total, current) => setProgress({ done, total, current }),
        () => stop.current,
      );
      setReport({ ...result, skipped: [...scan.skipped, ...result.skipped] });
      setPhase('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The upload failed.');
      setPhase('ready');
    } finally {
      void qc.invalidateQueries({ queryKey: ['custom-parts'] });
      void qc.fetchQuery({ queryKey: ['parts-catalog'], queryFn: api.parts.catalog, staleTime: 0 }).catch(() => undefined);
    }
  }

  const sets = scan?.items.filter((i) => i.kind === 'set').length ?? 0;
  const parts = (scan?.items.length ?? 0) - sets;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-label="Upload a zip of parts" data-testid="parts-zip-dialog" className="w-full max-w-lg space-y-3 rounded-lg border border-line bg-panel p-6 text-sm">
        <div className="flex items-center gap-1">
          <h3 className="text-lg font-semibold">Upload a zip of parts</h3>
          <HelpButton helpKey="parts.zipUpload" />
        </div>

        {(phase === 'pick' || phase === 'reading') && (
          <>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={onDrop}
              className={`grid place-items-center gap-3 rounded-lg border-2 border-dashed p-8 text-center ${over ? 'border-accent bg-soft' : 'border-line'}`}
            >
              <p className="text-muted">{phase === 'reading' ? `Reading ${fileName}…` : 'Drop a zip of parts here'}</p>
              <button
                type="button"
                disabled={phase === 'reading'}
                onClick={() => input.current?.click()}
                data-testid="parts-zip-pick"
                className="tap-target rounded-lg bg-accent px-5 py-3 font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
              >
                Choose a zip file
              </button>
              <input
                ref={input}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                data-testid="parts-zip-input"
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => {
                  void take(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
            <p className="text-xs text-muted">
              Each part is a .xml file with a .gif or .png picture of the same name. A .set.xml file becomes a set. Parts you already have under the same number are updated.
            </p>
          </>
        )}

        {phase === 'ready' && scan && (
          <div data-testid="parts-zip-ready" className="space-y-2">
            <p>
              <span className="font-semibold">{fileName}</span> has {parts} {parts === 1 ? 'part' : 'parts'}
              {sets > 0 ? ` and ${sets} ${sets === 1 ? 'set' : 'sets'}` : ''} to upload.
            </p>
            {scan.skipped.length > 0 && <SkipList skipped={scan.skipped} lead="These will be left out:" />}
            {scan.ignored > 0 && <p className="text-xs text-muted">{scan.ignored} other {scan.ignored === 1 ? 'file is' : 'files are'} ignored.</p>}
          </div>
        )}

        {phase === 'sending' && (
          <div data-testid="parts-zip-progress" className="space-y-2">
            <progress aria-label="Parts sent" className="h-3 w-full" max={Math.max(1, progress.total)} value={progress.done} />
            <p className="text-xs text-muted">
              {progress.done} of {progress.total}
              {progress.current ? `: ${progress.current}` : ''}
            </p>
            <button type="button" onClick={() => (stop.current = true)} className="tap-target rounded-lg border border-border px-4 py-2 hover:bg-soft">
              Stop
            </button>
          </div>
        )}

        {phase === 'done' && report && (
          <div data-testid="parts-zip-report" className="space-y-2" aria-live="polite">
            <p className="font-semibold">
              {report.added.length} added, {report.updated.length} updated, {report.skipped.length} skipped.
            </p>
            {report.skipped.length > 0 && <SkipList skipped={report.skipped} lead="Skipped:" />}
          </div>
        )}

        {error && (
          <p role="alert" data-testid="parts-zip-error" className="text-xs text-danger">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          {phase !== 'sending' && (
            <button type="button" onClick={onClose} className="tap-target rounded-lg border border-border px-4 py-2 hover:bg-soft">
              {phase === 'done' ? 'Done' : 'Cancel'}
            </button>
          )}
          {phase === 'ready' && (
            <button type="button" onClick={() => setPhase('pick')} className="tap-target rounded-lg border border-border px-4 py-2 hover:bg-soft">
              Choose another zip
            </button>
          )}
          {phase === 'ready' && (
            <button
              type="button"
              onClick={send}
              disabled={!scan || scan.items.length === 0 || !me.data?.user}
              data-testid="parts-zip-upload"
              className="tap-target rounded-lg bg-accent px-4 py-2 text-accent-ink hover:bg-accent-hover disabled:opacity-50"
            >
              Upload {scan?.items.length ?? 0}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SkipList({ skipped, lead }: { skipped: { name: string; reason: string }[]; lead: string }) {
  return (
    <div className="text-xs">
      <p className="font-semibold">{lead}</p>
      <ul className="max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-muted">
        {skipped.map((s, i) => (
          <li key={`${s.name}-${i}`}>
            <span className="break-all font-medium text-ink">{s.name}</span>: {s.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
