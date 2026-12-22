// Venue Properties dialog — port of VenueDialog.cpp.
// Edits name, enabled toggle, min walkway (ft), and per-edge kind/door-width/label.
// Also exposes a "Clear Venue" button.

import { useState, type FormEvent } from 'react';
import type * as Y from 'yjs';
import type { Venue, VenueEdge } from '@cld/bbm';
import { setVenue } from './mutations';
import { newVenue } from './venueValidator';
import { askConfirm } from '../ui/ConfirmDialog';
import { useEscape } from './useEscape';

const STUDS_PER_FOOT = 38.09814081;

const EDGE_KINDS = ['Wall', 'Door', 'Open'] as const;

interface Props {
  doc: Y.Doc;
  venue: Venue | null;
  onClose: () => void;
}

export function VenuePropertiesDialog({ doc, venue, onClose }: Props) {
  useEscape(onClose);
  const initial = venue ?? newVenue();

  const [name, setName] = useState(initial.name);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [walkwayFt, setWalkwayFt] = useState((initial.minWalkwayStuds / STUDS_PER_FOOT).toFixed(2));
  const [edges, setEdges] = useState<VenueEdge[]>(initial.edges.map((e) => ({ ...e })));

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: Venue = {
      ...initial,
      name: name.trim(),
      enabled,
      minWalkwayStuds: (parseFloat(walkwayFt) || 0) * STUDS_PER_FOOT,
      edges,
    };
    setVenue(doc, next);
    onClose();
  }

  async function clearVenue() {
    if (!(await askConfirm({
      title: 'Remove the venue from this layout?',
      removes: 'The venue’s outline, walls, doors and obstacles leave this layout.',
      keeps: 'Your parts stay where they are, and the venue stays in the Venue library if you saved it there.',
      undo: 'You can undo this with Ctrl+Z.',
      confirmLabel: 'Remove',
    }))) return;
    setVenue(doc, null);
    onClose();
  }

  function patchEdge(i: number, patch: Partial<VenueEdge>) {
    setEdges((prev) => prev.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));
  }

  const inputCls = 'w-full rounded-lg border border-border bg-soft px-2 py-1.5 text-sm';
  const labelCls = 'block text-xs text-muted mb-0.5';

  return (
    <div role="dialog" aria-label="Venue properties" aria-modal="true" className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 overflow-y-auto">
      <form
        onSubmit={submit}
        className="w-full max-w-2xl space-y-4 rounded-lg border border-line bg-panel p-6 text-sm"
      >
        <h3 className="text-lg font-semibold">Venue Properties</h3>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={labelCls}>Name</span>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block">
            <span className={labelCls}>Min walkway (ft)</span>
            <input
              type="number"
              min="0"
              step="0.1"
              className={inputCls}
              value={walkwayFt}
              onChange={(e) => setWalkwayFt(e.target.value)}
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="accent-accent"
          />
          Render this venue
        </label>

        {edges.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
              Edges
            </p>
            <div className="overflow-auto rounded-lg border border-line">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th className="w-6 px-2 py-1">#</th>
                    <th className="px-2 py-1">Kind</th>
                    <th className="px-2 py-1">Door width (ft)</th>
                    <th className="px-2 py-1">Label</th>
                  </tr>
                </thead>
                <tbody>
                  {edges.map((edge, i) => (
                    <tr key={i} className="border-b border-line">
                      <td className="px-2 py-1 text-muted">{i + 1}</td>
                      <td className="px-2 py-1">
                        <select
                          aria-label={`Edge ${i + 1}: kind`}
                          value={edge.kind}
                          onChange={(e) => patchEdge(i, { kind: Number(e.target.value) as 0|1|2 })}
                          className="rounded-lg border border-border bg-soft px-1 py-0.5"
                        >
                          {EDGE_KINDS.map((k, v) => (
                            <option key={v} value={v}>{k}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1">
                        <input
                          aria-label={`Edge ${i + 1}: door width in feet`}
                          type="number"
                          min="0"
                          step="0.5"
                          disabled={edge.kind !== 1}
                          value={(edge.doorWidthStuds / STUDS_PER_FOOT).toFixed(2)}
                          onChange={(e) =>
                            patchEdge(i, { doorWidthStuds: (parseFloat(e.target.value) || 0) * STUDS_PER_FOOT })
                          }
                          className="w-24 rounded-lg border border-border bg-soft px-1 py-0.5 disabled:opacity-40"
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          aria-label={`Edge ${i + 1}: label`}
                          value={edge.label}
                          onChange={(e) => patchEdge(i, { label: e.target.value })}
                          className="w-full rounded-lg border border-border bg-soft px-1 py-0.5"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {initial.obstacles.length > 0 && (
          <p className="text-xs text-muted">
            <strong>{initial.obstacles.length}</strong> obstacle polygon(s) drawn.
          </p>
        )}

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            onClick={clearVenue}
            className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-danger hover:bg-red-950"
          >
            Clear Venue
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border px-4 py-1.5 text-sm hover:bg-soft"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-accent text-accent-ink px-4 py-1.5 text-sm hover:bg-accent-hover"
            >
              OK
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
