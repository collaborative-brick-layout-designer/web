// Live Ops paperwork, the crew view and the fast clock (Live Ops Phase 5):
// Print… with nothing to print says why and where to make it; each kind
// opens its pages in a print window and prints from here (no inline
// script); the switch lists carry their job's map; the C-/W- ids show in
// the panel; the crew view follows every move and lights up what changed;
// the fast clock runs, stops while paused, and is set up in the Session tab.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as Y from 'yjs';
import networkFile from '../../../../../fixtures/contracts/route-search.json?raw';
import type { Place } from '@cld/bbm';
import { ensureRecordMaps, OPS_SESSIONS_KEY, writeRecord } from '@cld/ydoc';
import { asStock, placeTrain, TrackNetwork, trackRuns, type OpsSession } from '@cld/parts-catalog/browser';
import { putCarsOnTrack, readStanding } from '../cuts';
import { CrewView, crewJobs, inCrew } from '../CrewView';
import type { ExportHandle } from '../ExportImageDialog';
import { FastClock } from '../FastClock';
import { LiveOpsPanel } from '../LiveOpsPanel';
import { addJob, addStop, addWaybill, opsView, readOps, saveJob, saveWaybill } from '../ops';
import { OpsSessionTab } from '../OpsSessionTab';
import { paperworkHtml } from '../paperwork';
import { placeGroups, savePlace, spotKey, spotNow } from '../places';
import { PrintPaperworkDialog } from '../PrintPaperworkDialog';
import { endSession, newSession, pauseSession, readSessionState, setSession, startSession } from '../sessions';
import { saveStock } from '../trains';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const net0 = JSON.parse(networkFile) as { parts: Record<string, never>; bricks: { id: string; part: string; points: number[][]; connexions: never }[] };
const net = new TrackNetwork(net0.bricks.map((b) => ({ id: b.id, partKey: b.part, conns: net0.parts[b.part]!, points: b.points.flat(), orientation: 0, connexions: b.connexions })));
const runs = trackRuns(net);
const MILL = net0.bricks.map((b) => b.id).find((id) => id !== 'M' && net.path(id, 0, 1).length > 1 && net.pathLength(id, 0, 1) > 12 && Math.hypot(net.path(id, 0, 1)[0]!.p.x - net.path('M', 0, 1)[0]!.p.x, net.path(id, 0, 1)[0]!.p.y - net.path('M', 0, 1)[0]!.p.y) > 60)!;
const car = (id: string, more: object = {}) => asStock({ id, number: id.toUpperCase(), type: 'Boxcar', owner: 'Sam', length: 12, trucks: [{ at: 3 }, { at: -3 }], ...more });
const place = (id: string, brick: string | null, over: Partial<Place> = {}): Place => ({ id, name: id, kind: 'industry', spots: brick ? [{ id: 's1', name: 'Dock', track: { brick, from: 0, to: 1 }, capacity: 3 }] : [], accepts: [], ships: [], tags: [], notes: '', ...over });

/** Cannery on M (a and b stand there), Mill along the track; a's waybill goes to the mill. */
function layout(): { doc: Y.Doc; job: string; wb: string } {
  const doc = new Y.Doc();
  doc.getMap('meta').set('version', 5);
  ensureRecordMaps(doc);
  for (const id of ['a', 'b', 'c']) saveStock(doc, car(id, id === 'a' ? { opsLoad: 'loaded' } : {}));
  savePlace(doc, null, place('cannery', 'M'));
  savePlace(doc, null, place('mill', MILL));
  putCarsOnTrack(doc, net, {}, ['a', 'b'], { brick: 'M', from: 0, to: 1, s: 30, facing: 'to' });
  const wb = addWaybill(doc, 'a')!;
  saveWaybill(doc, wb, { to1: 'mill', load1: 'loaded', to2: 'cannery', load2: 'empty' });
  const job = addJob(doc)!;
  saveJob(doc, job, { name: 'Cannery Turn', kind: 'turn' });
  addStop(doc, job, 'cannery');
  addStop(doc, job, 'mill');
  return { doc, job, wb };
}
const view = (doc: Y.Doc) => {
  const { trains, stock } = readStanding(doc);
  const groups = placeGroups(doc);
  const spots = new Map(groups.flatMap((g) => g.places.flatMap((p) => p.spots.map((s) => [spotKey(g.owner, p.id, s.id), spotNow(net, runs, g.owner, p, s)] as const))));
  return opsView({ records: readOps(doc), groups, spots, net, stock, trains, placed: new Map(trains.map((t) => [t.id, t.position ? placeTrain(net, t, stock) : null])) });
};
const empty = () => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('version', 5);
  ensureRecordMaps(doc);
  return doc;
};

/** A print window: its document, where the pages go. */
function printWindow() {
  const d = document.implementation.createHTMLDocument('print');
  let html = '';
  const print = vi.fn();
  const win = {
    document: Object.assign(d, { write: (s: string) => { html += s; }, close: vi.fn() }),
    closed: false,
    close: vi.fn(),
    setTimeout: (fn: () => void) => { fn(); return 0; },
    print,
    addEventListener: vi.fn(),
  };
  // Stubbed: vitest's own createObjectURL can't read jsdom 31.3's Blobs.
  let n = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:map/${++n}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(window, 'open').mockReturnValue(win as unknown as Window);
  return { win, d, print, html: () => html };
}

/** The map's export renderer: a picture of any region (jsdom has no canvas). */
function handle() {
  const strokes: unknown[] = [];
  const ctx = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: () => strokes.push(1), lineCap: '', lineJoin: '', strokeStyle: '', lineWidth: 0 };
  const render = vi.fn(() => ({ canvas: { width: 1000, height: 300, getContext: () => ctx, toBlob: (cb: (b: Blob) => void) => cb(new Blob(['png'])) } as unknown as HTMLCanvasElement, pixelRatio: 1 }));
  const ref = { current: { render, sceneSize: () => ({ width: 100, height: 100 }) } as unknown as ExportHandle };
  return { ref, render, strokes };
}

describe('Print…', () => {
  it('says why each kind can’t be printed yet, and opens where to make it', () => {
    const doc = empty();
    const onTrains = vi.fn();
    const onClose = vi.fn();
    const opened = vi.fn();
    window.addEventListener('cld:open-live-ops', opened);
    render(<PrintPaperworkDialog view={view(doc)} session={null} layoutTitle="Club" exportImageRef={handle().ref} onClose={onClose} onTrains={onTrains} />);
    const kind = (k: string) => document.querySelector(`[data-paper="${k}"]`) as HTMLElement;
    for (const k of ['carCards', 'waybills', 'switchLists']) expect(within(kind(k)).getByRole('radio')).toHaveProperty('disabled', true);
    expect(within(kind('carCards')).getByTestId('paper-why').textContent).toContain('There are no cars on this layout yet.');
    expect(screen.getByTestId('paper-print')).toHaveProperty('disabled', true);
    fireEvent.click(within(kind('carCards')).getByRole('button', { name: 'Open Trains' }));
    expect(onTrains).toHaveBeenCalled();
    fireEvent.click(within(kind('switchLists')).getByRole('button', { name: 'Open Jobs' }));
    expect((opened.mock.calls.at(-1)![0] as CustomEvent).detail).toEqual({ tab: 'jobs' });
    window.removeEventListener('cld:open-live-ops', opened);
  });

  it('switch lists: a page per job with each stop’s rows, its train, its map and the footer; printed from here', async () => {
    const { doc, job } = layout();
    const { d, print, html } = printWindow();
    const h = handle();
    const s = readSessionState(doc, 'u1', 'L1', true);
    render(<PrintPaperworkDialog view={view(doc)} session={s.current} layoutTitle="Club layout" exportImageRef={h.ref} onClose={() => {}} onTrains={() => {}} />);
    expect(screen.getByTestId('paper-size')).toHaveProperty('value', 'letter');
    expect(document.querySelector('[data-paper="switchLists"] [data-testid="paper-what"]')!.textContent).toBe('1 job, a page or more each: 1 page');
    await act(async () => {
      fireEvent.click(screen.getByTestId('paper-print'));
    });
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    // No script in the page: the CSP allows none.
    expect(html()).not.toMatch(/<script/i);
    expect(html()).toContain('@page { size: 215.9mm 279.4mm; margin: 0; }');
    const pages = [...d.querySelectorAll('section.page')];
    expect(pages).toHaveLength(1);
    expect(pages[0]!.getAttribute('data-job')).toBe(job);
    const text = pages[0]!.textContent!;
    expect(text).toContain('Cannery Turn · Turn');
    expect(text).toContain('1. cannery');
    expect(text).toContain('2. mill');
    const rows = [...pages[0]!.querySelectorAll('.row')].map((r) => [r.getAttribute('data-kind'), r.getAttribute('data-car'), [...r.children].map((c) => c.textContent).join(' | ')]);
    expect(rows).toEqual([
      ['pickUp', 'a', 'Pick up | C-1 | A | Boxcar | Loaded | Dock → mill'],
      ['setOut', 'a', 'Set out | C-1 | A | Boxcar | Loaded | Train → Dock'],
    ]);
    expect(text).toContain('No train yet: give this job a train on the Jobs tab.');
    expect(text).toMatch(/Printed \d{4}-\d\d-\d\d \d\d:\d\d · Club layout · page 1 of 1/);
    // Its map: the places' track, drawn over the map's own picture.
    expect(h.render).toHaveBeenCalledTimes(1);
    expect(h.strokes.length).toBe(2);
    expect(d.querySelector('img.thumb')!.getAttribute('src')).toBe('blob:map/1');
  });

  it('car cards 8 to a page with cut lines, and waybills with the leg it’s on marked, on A4 when asked', async () => {
    const { doc } = layout();
    for (const id of ['d', 'e', 'f', 'g', 'h', 'i']) saveStock(doc, car(id));
    const { d, print } = printWindow();
    render(<PrintPaperworkDialog view={view(doc)} session={null} layoutTitle="Club" exportImageRef={handle().ref} onClose={() => {}} onTrains={() => {}} />);
    fireEvent.change(screen.getByTestId('paper-size'), { target: { value: 'a4' } });
    fireEvent.click(within(document.querySelector('[data-paper="carCards"]') as HTMLElement).getByRole('radio'));
    expect(document.querySelector('[data-paper="carCards"] [data-testid="paper-what"]')!.textContent).toBe('9 cars, 8 to a page: 2 pages');
    await act(async () => {
      fireEvent.click(screen.getByTestId('paper-print'));
    });
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const pages = [...d.querySelectorAll('section.page')];
    expect(pages.map((p) => p.querySelectorAll('.cut').length)).toEqual([8, 1]);
    const first = pages[0]!.querySelector('.cut') as HTMLElement;
    expect(first.style.borderLeftWidth).toBe('0.3mm');
    expect(first.style.width).toBe('95mm');
    expect(pages[0]!.textContent).toContain('C-1');
    expect(pages[0]!.textContent).toContain('Waybill: W-1');
    expect(pages[0]!.textContent).toContain('No waybill');
  });

  it('waybills: four legs, the one it’s on with a heavy border, blank ones drawn with a dash', async () => {
    const { doc } = layout();
    const { d, print } = printWindow();
    render(<PrintPaperworkDialog view={view(doc)} session={null} layoutTitle="Club" exportImageRef={handle().ref} onClose={() => {}} onTrains={() => {}} />);
    fireEvent.click(within(document.querySelector('[data-paper="waybills"]') as HTMLElement).getByRole('radio'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('paper-print'));
    });
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const legs = [...d.querySelectorAll('.leg')].map((l) => l.className);
    expect(legs).toEqual(['leg now', 'leg', 'leg blank', 'leg blank']);
    expect(d.body.textContent).toContain('W-1');
    expect(d.body.textContent).toContain('For C-1 A');
    expect(d.body.textContent).toContain('Leg 1 · Now');
  });

  it('says so when pop-ups are blocked', async () => {
    const { doc } = layout();
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<PrintPaperworkDialog view={view(doc)} session={null} layoutTitle="Club" exportImageRef={handle().ref} onClose={() => {}} onTrains={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('paper-print'));
    });
    expect(screen.getByRole('alert').textContent).toContain('Pop-up blocked');
  });

  it('the page escapes the title', () => {
    expect(paperworkHtml('<b>&', 'a4')).toContain('<title>&lt;b&gt;&amp;</title>');
  });
});

describe('the Live Ops panel', () => {
  it('has Print…, and shows the C- and W- ids the cards carry', () => {
    const { doc } = layout();
    const onPrint = vi.fn();
    render(<LiveOpsPanel doc={doc} net={net} states={{}} view={view(doc)} isViewer={true} open={null} onTrains={() => undefined} onPrint={onPrint} />);
    fireEvent.click(screen.getByTestId('ops-print'));
    expect(onPrint).toHaveBeenCalled();
    expect(screen.getAllByTestId('ops-car-short').map((e) => e.textContent)).toEqual(['C-1', 'C-2', 'C-3']);
    fireEvent.click(screen.getByTestId('ops-tab-waybills'));
    expect(screen.getAllByTestId('ops-waybill-short').map((e) => e.textContent)).toEqual(['W-1']);
  });
});

function runningSession(doc: Y.Doc, job: string, now: number, clock = { clockFast: 4, clockStart: '06:00' }) {
  const id = newSession(doc, null, now);
  setSession(doc, id, { crew: [{ userId: 'ben', name: 'Ben', role: 'crew', places: [], job }], ...clock });
  startSession(doc, id, 'host', 'L1', now);
  return id;
}

describe('the crew view', () => {
  beforeEach(() => {
    vi.spyOn(window, 'dispatchEvent');
  });

  it('is for the session’s crew: their job’s stops and rows, and Show me', () => {
    const { doc, job } = layout();
    runningSession(doc, job, Date.now());
    const state = readSessionState(doc, 'ben', 'L1', false);
    expect(inCrew(state, 'ben')).toBe(true);
    expect(inCrew(state, 'ada')).toBe(false);
    expect(crewJobs(state, view(doc), 'ben')).toEqual([job]);
    render(<CrewView view={view(doc)} state={state} userId="ben" />);
    expect(screen.getByTestId('crew-banner').textContent).toMatch(/running|Session 1/);
    expect(screen.getByTestId('crew-banner').textContent).toContain('you’re the Crew · Cannery Turn');
    expect(screen.getByTestId('crew-moves').textContent).toBe('2 moves');
    expect(screen.getByTestId('ops-fast-clock').textContent).toBe('Fast clock 06:00 (×4)');
    // Folded to its banner at first, so the map stays free.
    expect(screen.queryByTestId('crew-list')).toBeNull();
    fireEvent.click(screen.getByTestId('crew-toggle'));
    const list = screen.getByTestId('crew-list');
    expect([...list.querySelectorAll('[data-crew-row]')].map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      'Pick up C-1 A · Boxcar · LoadedDock → millShow me',
      'Set out C-1 A · Boxcar · LoadedTrain → DockShow me',
    ]);
    fireEvent.click(within(list.querySelector('[data-crew-row]') as HTMLElement).getByRole('button', { name: 'Show me' }));
    expect(screen.queryByTestId('crew-list')).toBeNull();
    expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'cld:show-spot' }));
  });

  it('tells a dispatcher there are no jobs yet, not something about a yard', () => {
    const { doc } = layout();
    const id = newSession(doc);
    setSession(doc, id, { crew: [{ userId: 'dan', name: 'Dan', role: 'dispatcher', places: [], job: '' }] });
    startSession(doc, id, 'host', 'L1');
    render(<CrewView view={{ ...view(doc), jobs: [] }} state={readSessionState(doc, 'dan', 'L1', false)} userId="dan" open />);
    expect(screen.getByTestId('crew-list').textContent).toBe('There are no jobs on this layout yet.');
  });

  it('stays while the session is paused, its clock frozen; not once it has ended', () => {
    const { doc, job } = layout();
    const t0 = Date.now() - 600_000;
    const id = runningSession(doc, job, t0);
    pauseSession(doc, id, 'host', t0 + 60_000);
    const state = readSessionState(doc, 'ben', 'L1', false);
    expect(inCrew(state, 'ben')).toBe(true);
    render(<CrewView view={view(doc)} state={state} userId="ben" />);
    expect(screen.getByTestId('crew-banner').textContent).toContain('(paused) · you’re the Crew');
    expect(screen.getByTestId('ops-fast-clock').textContent).toBe('Fast clock 06:04 (×4) · paused');
    endSession(doc, id, 'host', false);
    expect(inCrew(readSessionState(doc, 'ben', 'L1', false), 'ben')).toBe(false);
  });

  it('shows “updated” for a moment when the list changes, and lights the changed row once', () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { doc, job } = layout();
    runningSession(doc, job, Date.now());
    const state = () => readSessionState(doc, 'ben', 'L1', false);
    const r = render(<CrewView view={view(doc)} state={state()} userId="ben" open />);
    expect(screen.getByTestId('crew-updated').textContent).toBe('');
    // Someone gives car b a waybill to the mill: a new pick-up at the cannery.
    const wb = addWaybill(doc, 'b')!;
    saveWaybill(doc, wb, { to1: 'mill', load1: 'empty' });
    r.rerender(<CrewView view={view(doc)} state={state()} userId="ben" open />);
    expect(screen.getByTestId('crew-updated').textContent).toBe('updated');
    const lit = [...document.querySelectorAll('[data-changed="true"]')].map((e) => [e.getAttribute('data-kind'), e.getAttribute('data-crew-row')]);
    expect(lit).toEqual([['pickUp', 'b'], ['setOut', 'b']]);
    act(() => vi.advanceTimersByTime(2100));
    expect(document.querySelectorAll('[data-changed="true"]')).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('crew-updated').textContent).toBe('');
  });
});

describe('the fast clock', () => {
  it('runs from the start, stops while paused, and is set up in the Session tab', () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const t0 = new Date('2026-12-21T19:00:00Z').getTime();
    vi.setSystemTime(t0);
    const { doc, job } = layout();
    const id = newSession(doc, null, t0);
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const tab = () => {
      const st = readSessionState(doc, 'host', 'L1', true);
      return (
        <QueryClientProvider client={client}>
          <OpsSessionTab doc={doc} view={view(doc)} state={st} canEdit userId="host" layoutId="L1" touch={false} />
        </QueryClientProvider>
      );
    };
    const r = render(tab());
    // Set up: off, then ×4 from 06:00 when turned on.
    expect(screen.getByLabelText('Fast clock')).toHaveProperty('value', '0');
    fireEvent.change(screen.getByLabelText('Fast clock'), { target: { value: '4' } });
    r.rerender(tab());
    expect(screen.getByLabelText('Fast clock starts at')).toHaveProperty('value', '06:00');
    fireEvent.change(screen.getByLabelText('Fast clock starts at'), { target: { value: '07:30' } });
    setSession(doc, id, { crew: [{ userId: 'ben', name: 'Ben', role: 'crew', places: [], job }] });
    startSession(doc, id, 'host', 'L1', t0);
    r.rerender(tab());
    expect(screen.queryByLabelText('Fast clock')).toBeNull();
    expect(screen.getByTestId('ops-fast-clock').textContent).toBe('Fast clock 07:30 (×4)');
    // It ticks: 2 minutes are 8 on the fast clock.
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByTestId('ops-fast-clock').textContent).toBe('Fast clock 07:38 (×4)');
    pauseSession(doc, id, 'host', t0 + 120_000);
    act(() => vi.advanceTimersByTime(600_000));
    r.rerender(tab());
    expect(screen.getByTestId('ops-fast-clock').textContent).toBe('Fast clock 07:38 (×4) · paused');
  });

  it('shows nothing without one', () => {
    const { doc, job } = layout();
    runningSession(doc, job, Date.now(), { clockFast: 0, clockStart: '' });
    const st = readSessionState(doc, 'ben', 'L1', false);
    render(<FastClock session={st.running as OpsSession} log={st.log} />);
    expect(screen.queryByTestId('ops-fast-clock')).toBeNull();
    // (A session record with no clock at all reads as none.)
    writeRecord(doc, OPS_SESSIONS_KEY, { id: st.running!.id, clockFast: 'fast' });
    expect(readSessionState(doc, 'ben', 'L1', false).running!.clockFast).toBe(0);
  });
});
