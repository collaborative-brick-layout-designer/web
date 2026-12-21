// Live Ops paperwork in the browser (Live Ops design 5, phase 5): car cards,
// waybills and switch lists, laid out by the shared page table
// (packages/parts-catalog paperwork.ts, which the desktop's PDFs use too),
// written into a new window and printed from here: the window inherits the
// app's CSP, which allows no inline script (as ExportImageDialog's print).
// Each switch list carries a small map of the job's places, highlighted,
// made with the map's own export renderer.

import {
  carCardLines, carCards, footerText, gridPages, lineMm, PAPER_SIZES, PAPERWORK, printedStamp, switchListColumns, switchListPages, switchLists, waybillCards, waybillLayout,
  type Box, type ListLine, type LogEntry, type OpsSession, type PaperSize, type PaperworkInput, type SwitchList, type TextLine,
  isEngine,
} from '@cld/parts-catalog/browser';
import type { ExportHandle } from './ExportImageDialog';
import type { StudRect } from './exportRender';
import type { OpsView } from './ops';
import { stockLabel } from './trains';

export type PaperKind = 'carCards' | 'waybills' | 'switchLists';

/** What the shared builders read, from the Live Ops panel's view and the session. */
export function paperworkInput(view: OpsView, session: OpsSession | null): PaperworkInput {
  return {
    cars: [...view.stock.values()].map((s) => ({
      id: s.id,
      label: stockLabel(s),
      type: s.type,
      owner: s.owner,
      tags: s.tags,
      home: s.opsHome ?? '',
      load: s.opsLoad ?? '',
      waybill: s.opsWaybill ?? '',
      at: view.at.get(s.id) ?? null,
      ...(isEngine(s) ? { engine: true } : {}),
    })),
    waybills: [...view.waybills.values()],
    places: view.places.map((p) => ({ id: p.id, name: p.name, spots: p.place.spots.map((s) => ({ id: s.id, name: s.name })) })),
    jobs: view.jobs,
    trains: view.trains.map((t) => ({ id: t.id, name: t.name, units: t.units.map((u) => u.stock) })),
    routing: { cars: Object.fromEntries(view.routing.cars), lists: Object.fromEntries(view.routing.lists) },
    session,
  };
}

/** How many of each there are to print. */
export function paperCounts(input: PaperworkInput): Record<PaperKind, number> {
  return { carCards: carCards(input).length, waybills: waybillCards(input).length, switchLists: switchLists(input).length };
}

/** How many pages each comes to. */
export function paperPages(input: PaperworkInput, paper: PaperSize): Record<PaperKind, number> {
  const c = paperCounts(input);
  return {
    carCards: gridPages('carCards', paper, c.carCards).pages.length,
    waybills: gridPages('waybills', paper, c.waybills).pages.length,
    switchLists: switchListPages(switchLists(input), paper).length,
  };
}

export const PAPER_KIND_TITLE: Record<PaperKind, string> = { carCards: 'Car cards', waybills: 'Waybills', switchLists: 'Switch lists' };

/** The print window's page, before the pages are in. */
export function paperworkHtml(title: string, paper: PaperSize): string {
  const { width, height } = PAPER_SIZES[paper];
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  @page { size: ${width}mm ${height}mm; margin: 0; }
  body { background: #888; color: #000; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .page { position: relative; width: ${width}mm; height: ${height}mm; overflow: hidden; background: #fff; margin: 0 auto 6mm; break-after: page; break-inside: avoid; }
  .page:last-child { break-after: auto; }
  .cut { position: absolute; border: 0 dashed #777; break-inside: avoid; }
  .t { position: absolute; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .b { font-weight: 700; }
  .muted { color: #555; }
  .leg { position: absolute; border: 0.3mm solid #999; }
  .leg.now { border: 0.9mm solid #000; }
  .leg.blank { border-style: dotted; }
  .thumb { position: absolute; object-fit: contain; border: 0.3mm solid #999; }
  #making { font: 16px sans-serif; color: #fff; padding: 16px; }
  @media print { body { background: #fff; } .page { margin: 0; } #making { display: none; } }
</style>
</head>
<body>
<p id="making">Making the pages… The print box opens when they’re all here.</p>
</body>
</html>`;
}

const mm = (v: number) => `${v}mm`;

/** A line of text at a place on the page. */
function text(d: Document, at: { x: number; w: number } & TextLine, words: string, cls = ''): HTMLElement {
  const el = d.createElement('div');
  el.className = `t ${cls}`.trim();
  Object.assign(el.style, { left: mm(at.x), top: mm(at.y), width: mm(at.w), height: mm(at.h), lineHeight: mm(at.h), fontSize: `${at.pt}pt` });
  el.textContent = words;
  return el;
}

function page(d: Document): HTMLElement {
  const p = d.createElement('section');
  p.className = 'page';
  return p;
}

/** A card's box with its cut lines: right and bottom always, left and top on the page's first column and row. */
function cutBox(d: Document, b: Box, first: { col: boolean; row: boolean }, data: Record<string, string>): HTMLElement {
  const el = d.createElement('div');
  el.className = 'cut';
  Object.assign(el.style, { left: mm(b.x), top: mm(b.y), width: mm(b.w), height: mm(b.h), borderRightWidth: '0.3mm', borderBottomWidth: '0.3mm', borderLeftWidth: first.col ? '0.3mm' : '0', borderTopWidth: first.row ? '0.3mm' : '0' });
  for (const [k, v] of Object.entries(data)) el.dataset[k] = v;
  return el;
}

const firsts = (b: Box) => ({ col: b.x <= PAPERWORK.margin + 1e-6, row: b.y <= PAPERWORK.margin + 1e-6 });

/** The car cards' pages, into `d`. */
export function carCardPages(d: Document, input: PaperworkInput, paper: PaperSize): HTMLElement[] {
  const cards = carCards(input);
  const pad = PAPERWORK.pad;
  return gridPages('carCards', paper, cards.length).pages.map((pg) => {
    const p = page(d);
    p.dataset.kind = 'carCards';
    for (const b of pg.boxes) {
      const c = cards[b.item]!;
      const box = cutBox(d, b, firsts(b), { car: c.car });
      box.className += ' card';
      p.append(box);
      const lines = carCardLines(b, c.lines.length);
      const w = b.w - 2 * pad;
      p.append(text(d, { x: b.x + pad, w, ...lines[0]! }, c.title, 'b'));
      c.lines.forEach((l, k) => p.append(text(d, { x: b.x + pad, w, ...lines[k + 1]! }, l, k === 0 ? 'b' : '')));
    }
    return p;
  });
}

/** The waybills' pages, into `d`. */
export function waybillPages(d: Document, input: PaperworkInput, paper: PaperSize): HTMLElement[] {
  const cards = waybillCards(input);
  const { pad, legPad } = PAPERWORK;
  return gridPages('waybills', paper, cards.length).pages.map((pg) => {
    const p = page(d);
    p.dataset.kind = 'waybills';
    for (const b of pg.boxes) {
      const c = cards[b.item]!;
      const box = cutBox(d, b, firsts(b), { waybill: c.waybill });
      box.className += ' waybill';
      p.append(box);
      const lay = waybillLayout(b);
      const w = b.w - 2 * pad;
      p.append(text(d, { x: b.x + pad, w, ...lay.title }, c.title, 'b'));
      c.sub.forEach((s, k) => p.append(text(d, { x: b.x + pad, w, ...lay.sub[k]! }, s, k === 0 ? '' : 'muted')));
      c.legs.forEach((l, k) => {
        const at = lay.legs[k]!;
        const panel = d.createElement('div');
        panel.className = `leg${l.now ? ' now' : ''}${l.used ? '' : ' blank'}`;
        panel.dataset.leg = String(l.n);
        Object.assign(panel.style, { left: mm(at.x), top: mm(at.y), width: mm(at.w), height: mm(at.h) });
        p.append(panel);
        const lw = at.w - 2 * legPad;
        p.append(text(d, { x: at.x + legPad, w: lw, ...at.head }, l.head, 'b'));
        l.lines.slice(0, at.lines.length).forEach((t, j) => p.append(text(d, { x: at.x + legPad, w: lw, ...at.lines[j]! }, t)));
      });
    }
    return p;
  });
}

/** A switch list's map: its picture (a blob URL), or none. */
export type ThumbFor = (list: SwitchList) => string | null;

/** The switch lists' pages, into `d`. */
export function switchListPagesHtml(d: Document, input: PaperworkInput, paper: PaperSize, opts: { title: string; printed: string; thumb?: ThumbFor }): HTMLElement[] {
  const lists = switchLists(input);
  const byJob = new Map(lists.map((l) => [l.job, l]));
  const pages = switchListPages(lists, paper);
  const { width } = PAPER_SIZES[paper];
  const m = PAPERWORK.margin;
  const inner = width - 2 * m;
  const col = switchListColumns(paper);
  const span = (from: number, to: number) => ({ x: from, w: to - from - 1 });
  const thumbs = new Map<string, string | null>();
  return pages.map((pg) => {
    const list = byJob.get(pg.job)!;
    const p = page(d);
    p.dataset.kind = 'switchList';
    p.dataset.job = list.job;
    for (const l of pg.lines) p.append(...listLine(d, list, l));
    p.append(text(d, { x: m, w: inner, ...pg.footer }, footerText(opts.printed, opts.title, pg.page, pg.of), 'muted'));
    return p;
  });

  function listLine(d2: Document, list: SwitchList, l: ListLine): HTMLElement[] {
    const full = { x: m, w: inner };
    switch (l.kind) {
      case 'title':
        return [text(d2, { ...full, ...l }, l.continued ? `${list.title} (continued)` : list.title, 'b')];
      case 'meta':
        return [text(d2, { ...full, ...l }, list.meta[l.meta ?? 0] ?? '', 'muted')];
      case 'stop': {
        const el = text(d2, { ...full, ...l }, list.stops.find((s) => s.index === l.stop)?.title ?? '', 'b');
        el.dataset.stop = String(l.stop);
        return [el];
      }
      case 'row': {
        const st = list.stops.find((s) => s.index === l.stop)!;
        if (l.row === -1) return [text(d2, { x: col.car, w: inner, ...l }, st.empty, 'muted')];
        const r = st.rows[l.row ?? 0]!;
        const row = d2.createElement('div');
        row.className = 'row';
        row.dataset.car = r.car;
        row.dataset.kind = r.kind;
        row.append(
          text(d2, { ...span(col.action, col.car), ...l }, r.action),
          text(d2, { ...span(col.car, col.label), ...l }, r.short, 'b'),
          text(d2, { ...span(col.label, col.type), ...l }, r.label),
          text(d2, { ...span(col.type, col.load), ...l }, r.type),
          text(d2, { ...span(col.load, col.fromTo), ...l }, r.load),
          text(d2, { x: col.fromTo, w: m + inner - col.fromTo, ...l }, `${r.from} → ${r.to}`),
        );
        return [row];
      }
      case 'trainHead':
        return [text(d2, { ...full, ...l }, list.train.title, 'b')];
      case 'train': {
        if (l.row === -1) return [text(d2, { x: col.car, w: inner, ...l }, list.train.empty, 'muted')];
        const r = list.train.rows[l.row ?? 0]!;
        const row = d2.createElement('div');
        row.className = 'train-row';
        row.dataset.stock = r.stock;
        row.append(
          text(d2, { ...span(col.action, col.car), ...l }, `${(l.row ?? 0) + 1}.`),
          text(d2, { ...span(col.car, col.label), ...l }, r.short, 'b'),
          text(d2, { ...span(col.label, col.type), ...l }, r.label),
          text(d2, { ...span(col.type, col.load), ...l }, r.type),
          text(d2, { ...span(col.load, col.fromTo), ...l }, r.load),
        );
        return [row];
      }
      case 'thumb': {
        if (!thumbs.has(list.job)) thumbs.set(list.job, opts.thumb?.(list) ?? null);
        const src = thumbs.get(list.job);
        if (!src) return [text(d2, { ...full, y: l.y, h: lineMm(9), pt: 9 }, 'No map: the places it stops at aren’t on the track.', 'muted')];
        const img = d2.createElement('img');
        img.className = 'thumb';
        img.alt = `Map of ${list.title}`;
        img.src = src;
        Object.assign(img.style, { left: mm(m), top: mm(l.y), width: mm(inner), height: mm(l.h) });
        return [img];
      }
    }
  }
}

/** Now, as the pages say it. */
export function printedNow(now = new Date()): string {
  return printedStamp({ year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), hour: now.getHours(), minute: now.getMinutes() });
}

// ---- the switch list's map -----------------------------------------------------------

/** Pixels across the map on paper (about 150 dpi). */
const THUMB_DPI = 150;

/** The region (studs) a job's map shows: its places' track, a little round it, at the map box's shape; null when none is on the track. */
export function thumbRegion(lines: readonly { line: readonly { x: number; y: number }[] }[], box: { w: number; h: number }): StudRect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const l of lines)
    for (const p of l.line) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  if (!Number.isFinite(x0)) return null;
  const pad = 32;
  let w = x1 - x0 + 2 * pad;
  let h = y1 - y0 + 2 * pad;
  const want = box.w / box.h;
  if (w / h < want) w = h * want;
  else h = w / want;
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, width: w, height: h };
}

/** A job's map: the export renderer's picture of its places, with their track drawn over in orange. */
export function renderThumb(handle: ExportHandle, lines: readonly { line: readonly { x: number; y: number }[] }[], paper: PaperSize): HTMLCanvasElement | null {
  const box = { w: PAPER_SIZES[paper].width - 2 * PAPERWORK.margin, h: PAPERWORK.thumbHeight };
  const region = thumbRegion(lines, box);
  if (!region) return null;
  const px = Math.round((box.w / 25.4) * THUMB_DPI);
  const out = handle.render({ pixelRatio: Math.max(0.02, px / (region.width * 8)), transparent: false, regionStuds: region });
  if (!out) return null;
  const ctx = out.canvas.getContext('2d');
  if (ctx) {
    const k = 8 * out.pixelRatio;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(234, 88, 12, 0.85)';
    ctx.lineWidth = Math.max(6, out.canvas.width / 120);
    for (const l of lines) {
      ctx.beginPath();
      l.line.forEach((p, i) => {
        const x = (p.x - region.x) * k;
        const y = (p.y - region.y) * k;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (l.line.length === 1) ctx.lineTo((l.line[0]!.x - region.x) * k + 0.1, (l.line[0]!.y - region.y) * k);
      ctx.stroke();
    }
  }
  return out.canvas;
}

/** The status entries the fast clock reads. */
export function clockLog(log: readonly LogEntry[], session: string): LogEntry[] {
  return log.filter((e) => e.session === session && e.kind === 'status');
}
