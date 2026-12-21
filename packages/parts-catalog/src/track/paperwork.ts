// Live Ops paperwork and the fast clock (Live Ops design 5, phase 5): what
// is printed on each car card, waybill and switch list, where it goes on
// the page (in mm, the same table in both apps), the short ids people find
// cars and waybills by ("C-3", "W-2"), and the fast clock's time.
//
// Both apps print the same pages with the same words in the same order:
// the web as HTML for the browser's print box, the desktop as a PDF
// (QPdfWriter). Worked out from the records alone; nothing is stored.
//
// The desktop's src/track/Paperwork.cpp is the twin; both check
// fixtures/contracts/ops-paperwork.json.

import { currentSlot, jobsInOrder, type Job, type ListStop, type Waybill } from './ops.js';
import { SESSION_LIMITS, type LogEntry, type OpsSession } from './opsSession.js';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Millimetres to a thousandth (both apps round the same). */
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

// ---- the page --------------------------------------------------------------------

export const PAPER_SIZES = {
  letter: { width: 215.9, height: 279.4 },
  a4: { width: 210, height: 297 },
} as const;
export type PaperSize = keyof typeof PAPER_SIZES;

/** Letter for an account in feet and inches, A4 otherwise. */
export function paperFor(lengthUnit: string): PaperSize {
  return lengthUnit === 'ftin' ? 'letter' : 'a4';
}

/** Every size the pages are drawn from: mm, and type sizes in pt. */
export const PAPERWORK = {
  /** Round the page, each side. */
  margin: 10,
  /** Inside a card or waybill, each side. */
  pad: 4,
  /** Inside a waybill's leg panel, each side. */
  legPad: 2,
  /** Between a waybill's leg panels. */
  legGap: 2,
  carCards: { cols: 2, rows: 4 },
  waybills: { cols: 2, rows: 2 },
  /** A line is its type's size times this. */
  lineHeight: 1.25,
  /** Above a switch list's stop, its train's cars and its map. */
  blockGap: 2,
  /** The switch list's map. */
  thumbHeight: 60,
  /** Where each switch-list column starts, as parts of the page's width inside the margins. */
  columns: { action: 0, car: 0.12, label: 0.22, type: 0.5, load: 0.64, fromTo: 0.75 },
  fonts: {
    cardTitle: 18,
    cardLine: 11,
    waybillTitle: 18,
    waybillSub: 10,
    legHead: 9,
    legLine: 10,
    listTitle: 16,
    listMeta: 10,
    listStop: 12,
    listRow: 9.5,
    footer: 8,
  },
} as const;

const PT_MM = 25.4 / 72;
/** A line's height (mm) in type of `pt` points. */
export function lineMm(pt: number): number {
  return r3(pt * PAPERWORK.lineHeight * PT_MM);
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridPages {
  paper: { width: number; height: number };
  /** Each page's boxes; `item` is the card's place in the list. */
  pages: { boxes: (Box & { item: number })[] }[];
}

/** Car cards (8 to a page) or waybills (4 to a page): where each goes. The cut lines are the boxes' edges. */
export function gridPages(kind: 'carCards' | 'waybills', paper: PaperSize, count: number): GridPages {
  const { width, height } = PAPER_SIZES[paper];
  const { cols, rows } = PAPERWORK[kind];
  const m = PAPERWORK.margin;
  const w = r3((width - 2 * m) / cols);
  const h = r3((height - 2 * m) / rows);
  const per = cols * rows;
  const pages: GridPages['pages'] = [];
  for (let i = 0; i < Math.max(0, Math.floor(count)); i++) {
    const k = i % per;
    if (k === 0) pages.push({ boxes: [] });
    pages[pages.length - 1]!.boxes.push({ item: i, x: r3(m + (k % cols) * w), y: r3(m + Math.floor(k / cols) * h), w, h });
  }
  return { paper: { width, height }, pages };
}

export interface TextLine {
  y: number;
  h: number;
  pt: number;
}

/** A car card's lines in its box: the title, then `lines` lines. */
export function carCardLines(box: Box, lines: number): TextLine[] {
  const f = PAPERWORK.fonts;
  const out: TextLine[] = [{ y: r3(box.y + PAPERWORK.pad), h: lineMm(f.cardTitle), pt: f.cardTitle }];
  let y = box.y + PAPERWORK.pad + lineMm(f.cardTitle);
  for (let k = 0; k < lines; k++) {
    out.push({ y: r3(y), h: lineMm(f.cardLine), pt: f.cardLine });
    y += lineMm(f.cardLine);
  }
  return out;
}

export interface WaybillLayout {
  title: TextLine;
  /** Two lines under the title (the car, and where it starts). */
  sub: TextLine[];
  /** The four leg panels, 1 to 4: left to right, then top to bottom. */
  legs: (Box & { head: TextLine; lines: TextLine[] })[];
}

/** Lines a leg panel has room for, under its head. */
export const LEG_LINES = 5;

/** Where a waybill's parts go in its box. */
export function waybillLayout(box: Box): WaybillLayout {
  const { pad, legPad, legGap, fonts: f } = PAPERWORK;
  const title = { y: r3(box.y + pad), h: lineMm(f.waybillTitle), pt: f.waybillTitle };
  const sub = [0, 1].map((k) => ({ y: r3(box.y + pad + lineMm(f.waybillTitle) + k * lineMm(f.waybillSub)), h: lineMm(f.waybillSub), pt: f.waybillSub }));
  const top = box.y + pad + lineMm(f.waybillTitle) + 2 * lineMm(f.waybillSub) + legGap;
  const w = r3((box.w - 2 * pad - legGap) / 2);
  const h = r3((box.y + box.h - pad - top - legGap) / 2);
  const legs = [0, 1, 2, 3].map((k) => {
    const x = r3(box.x + pad + (k % 2) * (w + legGap));
    const y = r3(top + Math.floor(k / 2) * (h + legGap));
    const head = { y: r3(y + legPad), h: lineMm(f.legHead), pt: f.legHead };
    const lines = Array.from({ length: LEG_LINES }, (_, j) => ({ y: r3(y + legPad + lineMm(f.legHead) + j * lineMm(f.legLine)), h: lineMm(f.legLine), pt: f.legLine }));
    return { x, y, w, h, head, lines };
  });
  return { title, sub, legs };
}

// ---- the short ids --------------------------------------------------------------------

/** "C-<n>" for each car (not engines) and "W-<n>" for each waybill: 1-based, in id order. */
export function shortIds(cars: readonly { id: string; engine?: boolean }[], waybills: readonly { id: string }[]): { cars: Map<string, string>; waybills: Map<string, string> } {
  const number = (ids: string[], prefix: string) => new Map([...new Set(ids)].sort(cmp).map((id, i) => [id, `${prefix}-${i + 1}`]));
  return { cars: number(cars.filter((c) => !c.engine).map((c) => c.id), 'C'), waybills: number(waybills.map((w) => w.id), 'W') };
}

// ---- what is printed ---------------------------------------------------------------------

export interface PaperCar {
  id: string;
  /** Its reporting mark and number, as the app shows it. */
  label: string;
  type: string;
  owner: string;
  tags: readonly string[];
  /** Its home place's id, or ''. */
  home: string;
  /** 'loaded', 'empty' or ''. */
  load: string;
  /** The waybill it says it holds (its `opsWaybill`), or ''. */
  waybill: string;
  /** The place and spot it is at, or null. */
  at: { place: string; spot: string } | null;
  engine?: boolean;
}

export interface PaperPlace {
  id: string;
  /** The name that tells it apart, as the app shows it. */
  name: string;
  spots: readonly { id: string; name: string }[];
}

export interface PaperTrain {
  id: string;
  name: string;
  /** Its stock, front first. */
  units: readonly string[];
}

export interface PaperRouted {
  job: string;
  pickUp: number;
  setOut: number;
  spot: string;
  jobs: number;
}

export interface PaperworkInput {
  /** Every piece of rolling stock (engines marked). */
  cars: readonly PaperCar[];
  waybills: readonly Waybill[];
  places: readonly PaperPlace[];
  jobs: readonly Job[];
  trains: readonly PaperTrain[];
  /** routeCars's answer: each car's next move, and each job's switch list. */
  routing: { cars: Readonly<Record<string, PaperRouted>>; lists: Readonly<Record<string, readonly ListStop[]>> };
  /** The session running, else the one being set up or paused, else null. */
  session: OpsSession | null;
}

export const JOB_KIND_WORDS: Readonly<Record<string, string>> = { local: 'Local', yard: 'Yard job', through: 'Through freight', turn: 'Turn' };
const ROLE_WORDS = { dispatcher: 'Dispatcher', yardmaster: 'Yardmaster', crew: 'Crew' } as const;
export const PAPER_DASH = '—';
const GONE = 'A place that was deleted';

const loadWord = (load: string): string => (load === 'loaded' ? 'Loaded' : load === 'empty' ? 'Empty' : PAPER_DASH);

function namer(input: PaperworkInput) {
  const places = new Map<string, PaperPlace>();
  for (const p of input.places) if (!places.has(p.id)) places.set(p.id, p);
  const place = (id: string): string => (id ? (places.get(id)?.name || '(no name)') : PAPER_DASH);
  const known = (id: string): string => (places.has(id) ? place(id) : GONE);
  const spot = (pl: string, sp: string): string => (sp ? places.get(pl)?.spots.find((s) => s.id === sp)?.name || 'A spot' : '');
  return { place: known, spot };
}

/** The car holding this waybill (both say so), or null. */
function holderOf(input: PaperworkInput, w: Waybill): PaperCar | null {
  return input.cars.find((c) => c.id === w.car && c.waybill === w.id) ?? null;
}

export interface CarCard {
  car: string;
  title: string;
  /** In order: its C-id, type, owner, tags (if any), home, and its pocket. */
  lines: string[];
}

/** A card for each car (not engines), in C-id order. */
export function carCards(input: PaperworkInput): CarCard[] {
  const ids = shortIds(input.cars, input.waybills);
  const n = namer(input);
  const waybills = new Map(input.waybills.map((w) => [w.id, w]));
  return [...input.cars]
    .filter((c) => !c.engine && ids.cars.has(c.id))
    .sort((a, b) => cmp(a.id, b.id))
    .filter((c, i, all) => i === 0 || all[i - 1]!.id !== c.id)
    .map((c) => {
      const w = c.waybill ? waybills.get(c.waybill) : undefined;
      const pocket = w && w.car === c.id ? ids.waybills.get(w.id)! : '';
      return {
        car: c.id,
        title: c.label || 'A car',
        lines: [
          ids.cars.get(c.id)!,
          `Type: ${c.type.trim() || PAPER_DASH}`,
          `Owner: ${c.owner.trim() || PAPER_DASH}`,
          ...(c.tags.length > 0 ? [`Tags: ${c.tags.join(', ')}`] : []),
          `Home: ${c.home ? n.place(c.home) : 'none'}`,
          pocket ? `Waybill: ${pocket}` : 'No waybill',
        ],
      };
    });
}

export interface WaybillLegCard {
  n: number;
  used: boolean;
  /** The leg the car is on. */
  now: boolean;
  head: string;
  lines: string[];
}

export interface WaybillCard {
  waybill: string;
  title: string;
  /** The car it rides with, and where it starts (when it says). */
  sub: string[];
  legs: WaybillLegCard[];
}

/** A card for each waybill, in W-id order: the classic four legs. */
export function waybillCards(input: PaperworkInput): WaybillCard[] {
  const ids = shortIds(input.cars, input.waybills);
  const n = namer(input);
  const jobs = new Map(input.jobs.map((j) => [j.id, j]));
  return [...input.waybills]
    .filter((w) => ids.waybills.has(w.id))
    .sort((a, b) => cmp(a.id, b.id))
    .filter((w, i, all) => i === 0 || all[i - 1]!.id !== w.id)
    .map((w) => {
      const car = holderOf(input, w);
      const slot = currentSlot(w);
      const routed = car ? input.routing.cars[car.id] : undefined;
      const viaJob = routed && routed.jobs > 1 ? jobs.get(routed.job) : undefined;
      const via = viaJob?.stops[routed!.setOut]?.place ?? '';
      const legs: WaybillLegCard[] = [];
      for (let k = 1; k <= 4; k++) {
        const l = w.legs[k - 1] ?? null;
        const now = !!l && slot === k;
        if (!l) {
          legs.push({ n: k, used: false, now: false, head: `Leg ${k}`, lines: [PAPER_DASH] });
          continue;
        }
        legs.push({
          n: k,
          used: true,
          now,
          head: now ? `Leg ${k} · Now` : `Leg ${k}`,
          lines: [
            `To: ${n.place(l.to)}`,
            `Spot: ${n.spot(l.to, l.spot) || 'any'}`,
            `Load: ${loadWord(l.load)}`,
            ...(now && via ? [`Via: ${n.place(via)}`] : []),
            ...(l.note.trim() ? [`Note: ${l.note.trim()}`] : []),
          ],
        });
      }
      return {
        waybill: w.id,
        title: ids.waybills.get(w.id)!,
        sub: [car ? `For ${ids.cars.get(car.id) ?? ''} ${car.label || 'A car'}`.replace(/\s+/g, ' ').trim() : 'Waiting for a car', ...(w.from ? [`From ${n.place(w.from)}`] : [])],
        legs,
      };
    });
}

export interface SwitchRow {
  kind: 'setOut' | 'pickUp';
  car: string;
  action: string;
  /** Its C-id. */
  short: string;
  label: string;
  type: string;
  load: string;
  from: string;
  to: string;
}

export interface SwitchStop {
  /** Its index among the job's stops. */
  index: number;
  place: string;
  title: string;
  rows: SwitchRow[];
  /** Said when it has no rows ('' when it has). */
  empty: string;
}

export interface SwitchList {
  job: string;
  title: string;
  /** The session and its clock, and the crew by role (none without a session). */
  meta: string[];
  stops: SwitchStop[];
  train: { title: string; rows: { stock: string; short: string; label: string; type: string; load: string }[]; empty: string };
  /** The places it stops at (for its map), each once, in stop order. */
  places: string[];
}

/** Each job's switch list, in job order (only `only`'s, when given). */
export function switchLists(input: PaperworkInput, only?: readonly string[]): SwitchList[] {
  const ids = shortIds(input.cars, input.waybills);
  const n = namer(input);
  const cars = new Map<string, PaperCar>();
  for (const c of input.cars) if (!cars.has(c.id)) cars.set(c.id, c);
  const s = input.session;
  return jobsInOrder(input.jobs)
    .filter((j) => !only || only.includes(j.id))
    .map((j) => {
      const list = input.routing.lists[j.id] ?? j.stops.map((st) => ({ place: st.place, setOut: [], pickUp: [] }));
      const meta: string[] = [];
      if (s) {
        const clock = s.clockFast > 0 && parseClock(s.clockStart) !== null ? ` · fast clock from ${s.clockStart} (×${s.clockFast})` : '';
        meta.push(`${s.name || 'Session'}${clock}`);
        const stops = new Set(j.stops.map((x) => x.place));
        const who = (role: keyof typeof ROLE_WORDS) =>
          s.crew.filter((c) => c.role === role && (role === 'dispatcher' || (role === 'crew' ? c.job === j.id : c.places.some((p) => stops.has(p))))).map((c) => c.name || 'Someone');
        const parts = (['dispatcher', 'yardmaster', 'crew'] as const).flatMap((r) => (who(r).length > 0 ? [`${ROLE_WORDS[r]}: ${who(r).join(', ')}`] : []));
        meta.push(parts.length > 0 ? parts.join(' · ') : 'Crew: nobody yet');
      }
      const row = (kind: SwitchRow['kind'], car: string, from: string, to: string): SwitchRow => {
        const c = cars.get(car);
        return { kind, car, action: kind === 'setOut' ? 'Set out' : 'Pick up', short: ids.cars.get(car) ?? '', label: c ? c.label || 'A car' : 'A car that was deleted', type: c?.type.trim() || PAPER_DASH, load: loadWord(c?.load ?? ''), from, to };
      };
      const stops: SwitchStop[] = list.map((st, i) => {
        const rows = [
          ...st.setOut.map((m) => row('setOut', m.car, 'Train', n.spot(st.place, m.spot) || 'Any spot')),
          ...st.pickUp.map((m) => {
            const at = cars.get(m.car)?.at;
            return row('pickUp', m.car, (at && at.place === st.place && n.spot(st.place, at.spot)) || PAPER_DASH, n.place(m.to));
          }),
        ];
        return { index: i, place: st.place, title: `${i + 1}. ${n.place(st.place)}`, rows, empty: rows.length === 0 ? 'Nothing to do here.' : '' };
      });
      const t = j.train ? input.trains.find((x) => x.id === j.train) : undefined;
      const train: SwitchList['train'] = { title: t ? `Cars in train order: ${t.name || 'Train'}` : 'Cars in train order', rows: [], empty: '' };
      if (!j.train) train.empty = 'No train yet: give this job a train on the Jobs tab.';
      else if (!t) train.empty = 'Its train was deleted.';
      else {
        train.rows = t.units.map((u) => {
          const c = cars.get(u);
          return { stock: u, short: ids.cars.get(u) ?? '', label: c ? c.label || 'A car' : 'A car that was deleted', type: c?.engine ? 'Engine' : c?.type.trim() || PAPER_DASH, load: c?.engine ? PAPER_DASH : loadWord(c?.load ?? '') };
        });
        if (train.rows.length === 0) train.empty = 'Its train has no cars yet.';
      }
      const places = [...new Set(j.stops.map((x) => x.place))];
      return { job: j.id, title: `${j.name || 'A job'} · ${JOB_KIND_WORDS[j.kind] ?? j.kind}`, meta, stops, train, places };
    });
}

// ---- switch-list pages --------------------------------------------------------------------

export type ListLineKind = 'title' | 'meta' | 'stop' | 'row' | 'trainHead' | 'train' | 'thumb';

export interface ListLine {
  kind: ListLineKind;
  y: number;
  h: number;
  pt: number;
  /** A stop's index (stop, row), a row's index in it (-1: its "nothing to do" line), or a train row's. */
  stop?: number;
  row?: number;
  /** A title on a page after the first. */
  continued?: boolean;
  /** A meta line's index. */
  meta?: number;
}

export interface ListPage {
  job: string;
  /** 1-based, and how many the job's list has. */
  page: number;
  of: number;
  lines: ListLine[];
  footer: TextLine;
}

/** Where the switch-list columns start (mm from the page's left). */
export function switchListColumns(paper: PaperSize): Record<keyof typeof PAPERWORK.columns, number> {
  const inner = PAPER_SIZES[paper].width - 2 * PAPERWORK.margin;
  const out = {} as Record<keyof typeof PAPERWORK.columns, number>;
  for (const [k, v] of Object.entries(PAPERWORK.columns)) out[k as keyof typeof PAPERWORK.columns] = r3(PAPERWORK.margin + v * inner);
  return out;
}

/**
 * Each switch list on as many pages as it needs: its title and meta, each
 * stop with its rows, the cars in train order, and the map. A stop's or
 * the train's heading never ends a page; a page after the first starts
 * with the title again ("continued"). `thumb`: whether it has a map.
 */
export function switchListPages(lists: readonly SwitchList[], paper: PaperSize, thumb: (list: SwitchList) => boolean = (l) => l.places.length > 0): ListPage[] {
  const { margin: m, blockGap, thumbHeight, fonts: f } = PAPERWORK;
  const H = PAPER_SIZES[paper].height;
  const footer = { y: r3(H - m - lineMm(f.footer)), h: lineMm(f.footer), pt: f.footer };
  const bottom = footer.y - blockGap;
  const out: ListPage[] = [];
  for (const list of lists) {
    type Want = Omit<ListLine, 'y'> & { gap: boolean };
    const want: Want[] = [];
    const line = (kind: ListLineKind, pt: number, extra: Partial<ListLine> = {}, gap = false): Want => ({ kind, h: kind === 'thumb' ? thumbHeight : lineMm(pt), pt, gap, ...extra });
    list.meta.forEach((_, k) => want.push(line('meta', f.listMeta, { meta: k })));
    for (const st of list.stops) {
      want.push(line('stop', f.listStop, { stop: st.index }, true));
      if (st.rows.length === 0) want.push(line('row', f.listRow, { stop: st.index, row: -1 }));
      st.rows.forEach((_, r) => want.push(line('row', f.listRow, { stop: st.index, row: r })));
    }
    want.push(line('trainHead', f.listStop, {}, true));
    if (list.train.rows.length === 0) want.push(line('train', f.listRow, { row: -1 }));
    list.train.rows.forEach((_, r) => want.push(line('train', f.listRow, { row: r })));
    if (thumb(list)) want.push(line('thumb', 0, {}, true));

    const pages: ListLine[][] = [];
    let y = 0;
    const newPage = (continued: boolean) => {
      const t: ListLine = { kind: 'title', y: r3(m), h: lineMm(f.listTitle), pt: f.listTitle, ...(continued ? { continued: true } : {}) };
      pages.push([t]);
      y = m + t.h;
    };
    newPage(false);
    for (let i = 0; i < want.length; i++) {
      const w = want[i]!;
      const page = pages[pages.length - 1]!;
      const gapHere = w.gap && page.length > 1 ? blockGap : 0;
      // A heading keeps its first line with it.
      const next = w.kind === 'stop' || w.kind === 'trainHead' ? (want[i + 1]?.h ?? 0) : 0;
      if (y + gapHere + w.h + next > bottom + 1e-9 && page.length > 1) {
        newPage(true);
        i--;
        continue;
      }
      const { gap: _gap, ...rest } = w;
      page.push({ ...rest, y: r3(y + gapHere) });
      y += gapHere + w.h;
    }
    pages.forEach((lines, k) => out.push({ job: list.job, page: k + 1, of: pages.length, lines, footer }));
  }
  return out;
}

/** "Printed 2026-12-21 19:42 · Club layout · page 1 of 2". */
export function footerText(printed: string, title: string, page: number, of: number): string {
  return `Printed ${printed} · ${title || 'Layout'} · page ${page} of ${of}`;
}

/** The time a page is printed, as both apps write it: "2026-12-21 19:42" (local time). */
export function printedStamp(t: { year: number; month: number; day: number; hour: number; minute: number }): string {
  const p = (v: number) => String(v).padStart(2, '0');
  return `${t.year}-${p(t.month)}-${p(t.day)} ${p(t.hour)}:${p(t.minute)}`;
}

// ---- the fast clock --------------------------------------------------------------------

/** "HH:MM" as minutes after midnight, or null when it isn't a time. */
export function parseClock(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** How long (ms) a session has run, up to `nowMs`: from its start, less the time it was paused (from its log's status entries). */
export function sessionRunMs(session: OpsSession, log: readonly LogEntry[], nowMs: number): number {
  if (session.startedAt <= 0 || session.status === 'setup') return 0;
  const status = log
    .filter((e) => e.session === session.id && e.kind === 'status' && e.at >= session.startedAt)
    .sort((a, b) => a.at - b.at || cmp(a.id, b.id));
  // Where the time stops: now while it runs; its end; else (paused) the last time it stopped.
  let upTo = nowMs;
  if (session.status === 'ended') upTo = session.endedAt > 0 ? session.endedAt : (status.at(-1)?.at ?? session.startedAt);
  else if (session.status === 'paused') upTo = [...status].reverse().find((e) => e.to === 'paused')?.at ?? status.at(-1)?.at ?? session.startedAt;
  let ran = 0;
  let since: number | null = session.startedAt;
  for (const e of status) {
    if (e.at > upTo) break;
    if ((e.to === 'paused' || e.to === 'ended') && since !== null) {
      ran += e.at - since;
      since = null;
    } else if (e.to === 'running' && since === null) since = e.at;
  }
  if (since !== null && upTo > since) ran += upTo - since;
  return Math.max(0, ran);
}

/** The fast clock's time ("HH:MM") at `nowMs`, or null: no fast clock, no start time, or not started. */
export function fastClockAt(session: OpsSession, log: readonly LogEntry[], nowMs: number): string | null {
  const fast = Math.min(SESSION_LIMITS.clockFast, session.clockFast);
  const start = parseClock(session.clockStart);
  if (!(fast > 0) || start === null || session.status === 'setup' || session.startedAt <= 0) return null;
  const minutes = Math.floor((sessionRunMs(session, log, nowMs) * fast) / 60_000);
  const t = (((start + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** "Fast clock 07:42 (×4)", with " · paused" when it is; '' when there's none to show (no clock, or not running or paused). */
export function fastClockText(session: OpsSession, log: readonly LogEntry[], nowMs: number): string {
  if (session.status !== 'running' && session.status !== 'paused') return '';
  const t = fastClockAt(session, log, nowMs);
  return t ? `Fast clock ${t} (×${session.clockFast})${session.status === 'paused' ? ' · paused' : ''}` : '';
}
