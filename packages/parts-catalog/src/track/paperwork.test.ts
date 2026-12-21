// Live Ops paperwork and the fast clock against the shared contract
// (fixtures/contracts/ops-paperwork.json): the desktop's
// tests/track/PaperworkTest.cpp checks the same, so both apps print the
// same pages, with the same words in the same places, and show the same
// fast clock.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { asJob, asWaybill } from './ops.js';
import { asLogEntry, asSession } from './opsSession.js';
import {
  carCardLines, carCards, fastClockAt, fastClockText, footerText, gridPages, PAPER_SIZES, PAPERWORK, paperFor, printedStamp, sessionRunMs, shortIds, switchListColumns, switchListPages, switchLists, waybillCards, waybillLayout,
  type Box, type PaperCar, type PaperPlace, type PaperSize, type PaperTrain, type PaperworkInput, type SwitchList,
} from './paperwork.js';

const FILE = join(dirname(fileURLToPath(import.meta.url)), '../../../../fixtures/contracts/ops-paperwork.json');
type Rec = Record<string, unknown> & { id: string };
type Shape = { meta: number; stops: number[]; train: number; places: number };
const doc = JSON.parse(readFileSync(FILE, 'utf8')) as {
  geometry: unknown;
  grid: { kind: 'carCards' | 'waybills'; paper: PaperSize; count: number; expect?: unknown }[];
  carCardLines: { box: Box; lines: number; expect?: unknown };
  waybillLayout: { box: Box; expect?: unknown }[];
  columns: { paper: PaperSize; expect?: unknown }[];
  input: {
    places: PaperPlace[];
    cars: PaperCar[];
    waybills: Rec[];
    jobs: Rec[];
    trains: PaperTrain[];
    routing: PaperworkInput['routing'];
    session: Rec;
  };
  expect?: unknown;
  noSession: unknown;
  pages: { name: string; paper: PaperSize; from?: 'input'; shape?: Shape; expect?: unknown }[];
  stamp: ({ year: number; month: number; day: number; hour: number; minute: number } & { expect?: unknown })[];
  footer: [string, string, number, number, unknown?][];
  clock: { name: string; session: Rec; log: Rec[]; now: number; expect?: unknown }[];
};
const writing = process.env.BLD_WRITE_CONTRACTS === '1';
const same = (c: { expect?: unknown }, got: unknown) => {
  if (writing) c.expect = got;
  else expect(got).toEqual(c.expect);
};
afterAll(() => {
  if (writing) writeFileSync(FILE, JSON.stringify(doc, null, 1) + '\n');
});

const input: PaperworkInput = {
  places: doc.input.places,
  cars: doc.input.cars,
  waybills: doc.input.waybills.map((r) => asWaybill(r)),
  jobs: doc.input.jobs.map((r) => asJob(r)),
  trains: doc.input.trains,
  routing: doc.input.routing,
  session: asSession(doc.input.session),
};

/** A switch list of this shape (switchListPages counts lines; their words don't matter). */
function shaped(s: Shape): SwitchList {
  const row = { kind: 'setOut' as const, car: '', action: '', short: '', label: '', type: '', load: '', from: '', to: '' };
  return {
    job: 'long',
    title: 'A long job',
    meta: Array.from({ length: s.meta }, () => ''),
    stops: s.stops.map((n, index) => ({ index, place: '', title: '', rows: Array.from({ length: n }, () => row), empty: n === 0 ? 'Nothing to do here.' : '' })),
    train: { title: '', rows: Array.from({ length: s.train }, () => ({ stock: '', short: '', label: '', type: '', load: '' })), empty: s.train === 0 ? 'x' : '' },
    places: Array.from({ length: s.places }, (_, k) => `p${k}`),
  };
}

describe('the page table', () => {
  it('is the contract’s', () => {
    const table = { papers: PAPER_SIZES, paperwork: PAPERWORK };
    if (writing) doc.geometry = table;
    expect(doc.geometry).toEqual(table);
  });
  it('is Letter for feet and inches, else A4', () => {
    expect(paperFor('ftin')).toBe('letter');
    expect(paperFor('m')).toBe('a4');
    expect(paperFor('studs')).toBe('a4');
  });
});

describe('where things go on the page', () => {
  for (const c of doc.grid) it(`${c.count} ${c.kind} on ${c.paper}`, () => same(c, gridPages(c.kind, c.paper, c.count)));
  it('a car card’s lines', () => same(doc.carCardLines, carCardLines(doc.carCardLines.box, doc.carCardLines.lines)));
  it('a waybill’s parts', () => {
    for (const c of doc.waybillLayout) same(c, waybillLayout(c.box));
  });
  it('the switch list’s columns', () => {
    for (const c of doc.columns) same(c, switchListColumns(c.paper));
  });
  it('8 car cards fill a page, the 9th starts another; 4 waybills a page', () => {
    expect(gridPages('carCards', 'letter', 9).pages.map((p) => p.boxes.length)).toEqual([8, 1]);
    expect(gridPages('waybills', 'a4', 5).pages.map((p) => p.boxes.length)).toEqual([4, 1]);
  });
});

describe('the short ids', () => {
  it('number cars (not engines) and waybills from 1, in id order', () => {
    const ids = shortIds(input.cars, input.waybills);
    expect([...ids.cars]).toEqual([['c1', 'C-1'], ['c2', 'C-2'], ['c3', 'C-3'], ['c4', 'C-4']]);
    expect([...ids.waybills]).toEqual([['w1', 'W-1'], ['w2', 'W-2'], ['w3', 'W-3'], ['w4', 'W-4']]);
  });
  it('stay with their car when cars are listed in another order', () => {
    const a = shortIds([...input.cars].reverse(), input.waybills);
    expect(a.cars.get('c3')).toBe('C-3');
  });
});

describe('what is printed', () => {
  it('car cards, waybills and switch lists', () => {
    same(doc, { carCards: carCards(input), waybills: waybillCards(input), switchLists: switchLists(input) });
    const noSession = switchLists({ ...input, session: null });
    if (writing) doc.noSession = noSession;
    else expect(noSession).toEqual(doc.noSession);
  });
  it('only the jobs asked for', () => {
    expect(switchLists(input, ['j2']).map((l) => l.job)).toEqual(['j2']);
  });
});

describe('switch-list pages', () => {
  for (const c of doc.pages)
    it(c.name, () => {
      const lists = c.from === 'input' ? switchLists(input) : [shaped(c.shape!)];
      const pages = switchListPages(lists, c.paper);
      same(c, pages);
      // Nothing runs into the footer.
      for (const p of pages) for (const l of p.lines) expect(l.y + l.h).toBeLessThanOrEqual(p.footer.y);
    });
  it('the stamp and the footer', () => {
    for (const s of doc.stamp) same(s, printedStamp(s));
    for (const f of doc.footer) {
      const got = footerText(f[0], f[1], f[2], f[3]);
      if (writing) f[4] = got;
      else expect(got).toBe(f[4]);
    }
  });
});

describe('the fast clock', () => {
  for (const c of doc.clock)
    it(c.name, () => {
      const s = asSession(c.session);
      const log = c.log.map((r) => asLogEntry(r));
      same(c, { time: fastClockAt(s, log, c.now), text: fastClockText(s, log, c.now), ranMs: sessionRunMs(s, log, c.now) });
    });
});
