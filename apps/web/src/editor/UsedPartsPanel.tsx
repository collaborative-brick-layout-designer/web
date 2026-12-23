// Used Parts panel — port of PartUsagePanel.cpp.
// Aggregates brick counts from all layers, shows a sortable table of
// part # / count / budget / description, and a summary line. The filter
// matches part # or description; "over" shows only over-budget parts.
// Double-click selects all bricks of that part.

import { useOnScreen } from './menuPosition';
import { useMenuRoles } from '../ui/menu/useMenuRoles';
import { rowKeys } from '../ui/rowKeys';
import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';
import type { BbmMap } from '@cld/model';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useEditorStore } from './editorStore';
import { useDocMap } from './useDocMap';
import { limitFor } from './budgetUsage';
import { indexParts } from './partIndex';
import { filterUsedParts, usedPartsSummary, type UsedPartRow } from './usedParts';

type SortKey = 'partNumber' | 'count' | 'description' | 'budget';
type SortDir = 'asc' | 'desc';

type Row = UsedPartRow;

export function UsedPartsPanel({ doc, budgetLimits = new Map() }: { doc: Y.Doc; budgetLimits?: Map<string, number> }) {
  const map = useDocMap(doc);

  const catalog = useQuery({
    queryKey: ['parts-catalog'],
    queryFn: api.parts.catalog,
    staleTime: 5 * 60 * 1000,
  });

  const descByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const [k, p] of indexParts(catalog.data?.parts)) m.set(k, p.description || p.partNumber);
    return m;
  }, [catalog.data]);

  const rows = useMemo(() => buildRows(map, descByKey), [map, descByKey]);

  const [filter, setFilter] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('count');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  /** The row the keyboard was on last: the list's one Tab stop. */
  const [lastRow, setLastRow] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ partNumber: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStyle = useOnScreen(menuRef, ctxMenu);
  useMenuRoles(menuRef, !!ctxMenu, ctxMenu ? `Part ${ctxMenu.partNumber}` : 'Part', () => setCtxMenu(null));

  useEffect(() => {
    if (!ctxMenu) return;
    function onDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setCtxMenu(null);
    }
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [ctxMenu]);

  const setSelection = useEditorStore((s) => s.setSelection);

  const filtered = useMemo(() => filterUsedParts(rows, filter, budgetLimits), [rows, filter, budgetLimits]);

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      let cmp: number;
      if (sortKey === 'count') cmp = a.count - b.count;
      else if (sortKey === 'partNumber') cmp = a.partNumber.localeCompare(b.partNumber);
      else if (sortKey === 'budget') {
        const limA = limitFor(budgetLimits, a.partNumber) ?? Infinity;
        const limB = limitFor(budgetLimits, b.partNumber) ?? Infinity;
        cmp = (a.count - limA) - (b.count - limB);
      } else cmp = a.description.localeCompare(b.description);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [filtered, sortKey, sortDir, budgetLimits]);

  const total = useMemo(() => rows.reduce((s, r) => s + r.count, 0), [rows]);
  const summary = useMemo(() => usedPartsSummary(rows, budgetLimits), [rows, budgetLimits]);

  function handleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'count' ? 'desc' : 'asc'); }
  }

  function selectAll(partNumber: string) {
    if (!map) return;
    const ids: string[] = [];
    for (const layer of map.layers) {
      if (layer.type !== 'brick') continue;
      for (const b of layer.bricks) {
        if (b.partNumber === partNumber) ids.push(b.id);
      }
    }
    setSelection(ids);
  }

  function arrow(key: SortKey) {
    if (sortKey !== key) return null;
    return <span className="ml-0.5 text-muted">{sortDir === 'asc' ? '▲' : '▼'}</span>;
  }

  const ariaSort = (key: SortKey) => (sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined);

  const thCls = 'cursor-pointer select-none px-2 py-1 text-left text-[10px] uppercase tracking-wide text-muted hover:text-neutral-300';
  const hasBudget = budgetLimits.size > 0;

  return (
    <aside className="relative flex h-full min-h-0 w-full flex-col bg-panel text-sm">
      <div className="flex items-center justify-between border-b border-line px-2 py-1.5 text-xs uppercase tracking-wider text-muted">
        <span>Used Parts</span>
        <span className="text-muted">{rows.length} kinds · {total} total</span>
      </div>
      <div className="border-b border-line px-2 py-1">
        <input
          type="search"
          placeholder={hasBudget ? "Filter by part #, description, or 'over'" : 'Filter by part # or description'}
          aria-label="Filter used parts"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-full rounded-lg border border-border bg-soft px-2 py-0.5 text-xs outline-hidden placeholder:text-muted"
        />
      </div>
      <div className="flex-1 min-h-0 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-panel border-b border-line">
            <tr>
              <th scope="col" aria-sort={ariaSort('partNumber')} className={thCls}><button type="button" onClick={() => handleSort('partNumber')} className="uppercase tracking-wide hover:text-ink">Part {arrow('partNumber')}</button></th>
              <th scope="col" aria-sort={ariaSort('count')} className={thCls + ' text-right'}><button type="button" onClick={() => handleSort('count')} className="uppercase tracking-wide hover:text-ink">Count {arrow('count')}</button></th>
              {hasBudget && (
                <th scope="col" aria-sort={ariaSort('budget')} className={thCls + ' text-right'} title="Budget limit / over"><button type="button" onClick={() => handleSort('budget')} className="uppercase tracking-wide hover:text-ink">Budget {arrow('budget')}</button></th>
              )}
              <th scope="col" aria-sort={ariaSort('description')} className={thCls}><button type="button" onClick={() => handleSort('description')} className="uppercase tracking-wide hover:text-ink">Description {arrow('description')}</button></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => {
              const limit = limitFor(budgetLimits, row.partNumber);
              const over = limit !== undefined ? row.count - limit : 0;
              return (
                <tr
                  key={row.partNumber}
                  data-row
                  tabIndex={row.partNumber === lastRow || (i === 0 && !sorted.some((r) => r.partNumber === lastRow)) ? 0 : -1}
                  onFocus={() => setLastRow(row.partNumber)}
                  onKeyDown={(e) => rowKeys(e, () => selectAll(row.partNumber))}
                  onDoubleClick={() => selectAll(row.partNumber)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({ partNumber: row.partNumber, x: e.clientX, y: e.clientY });
                  }}
                  className={`cursor-pointer border-b border-line/50 hover:bg-soft/60 ${hasBudget && over > 0 ? 'bg-red-950/30' : ''}`}
                  title="Double-click, right-click or press Enter to select all of this part"
                >
                  <td className="px-2 py-1 font-mono text-neutral-300">{row.partNumber}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-ink">{row.count}</td>
                  {hasBudget && (
                    <td className={`px-2 py-1 text-right tabular-nums ${limit === undefined ? 'text-muted' : over > 0 ? 'font-semibold text-danger' : 'text-green-500'}`}>
                      {limit === undefined ? '—' : over > 0 ? `+${over}` : `${row.count}/${limit}`}
                    </td>
                  )}
                  <td className="px-2 py-1 text-muted truncate max-w-40">{row.description || '—'}</td>
                </tr>
              );
            })}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={hasBudget ? 4 : 3} className="px-2 py-4 text-center text-muted">
                  {rows.length === 0 ? 'No bricks in map' : 'No matches'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div data-testid="used-parts-summary" className="border-t border-line px-2 py-1 text-[11px] text-muted">
        {rows.length === 0 ? 'No bricks in map' : summary}
      </div>
      {ctxMenu && (
        <div
          ref={menuRef}
          style={menuStyle}
          className="min-w-[160px] rounded-lg border border-border bg-panel py-1 shadow-lg"
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            className="block w-full px-3 py-1 text-left text-xs hover:bg-neutral-700 whitespace-nowrap"
            onClick={() => { selectAll(ctxMenu.partNumber); setCtxMenu(null); }}
          >
            Select all of this part
          </button>
          <hr className="my-1 border-border" />
          <button
            className="block w-full px-3 py-1 text-left text-xs text-muted hover:bg-neutral-700 whitespace-nowrap"
            onClick={() => setCtxMenu(null)}
          >
            Cancel
          </button>
        </div>
      )}
    </aside>
  );
}

function buildRows(map: BbmMap | null, descByKey: Map<string, string>): Row[] {
  if (!map) return [];
  const counts = new Map<string, number>();
  for (const layer of map.layers) {
    if (layer.type !== 'brick') continue;
    for (const b of layer.bricks) {
      counts.set(b.partNumber, (counts.get(b.partNumber) ?? 0) + 1);
    }
  }
  const rows: Row[] = [];
  for (const [partNumber, count] of counts) {
    rows.push({
      partNumber,
      count,
      description: descByKey.get(partNumber.toLowerCase()) ?? '',
    });
  }
  return rows;
}
