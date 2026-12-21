// Live Ops paperwork and the phone crew view (Live Ops Phase 5), on
// tight-corner.bbm with a cannery and a mill on one straight siding and
// the wider world off the layout: three cars, their waybills and two jobs.
// Ada (the owner) sets a session up with a fast clock and Ben, who only
// views the layout, as the Cannery Turn's crew, and prints the switch
// lists: a page per job, each with its stops' rows and its map. She starts
// the session; on his phone Ben's crew view shows the same rows and the
// fast clock. Ada moves a car into the cannery, and Ben's list says
// "updated" and lights up the rows that came with it.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import * as Y from 'yjs';
import { mapMenu, signIn } from '../../helpers';

const BBM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/bbm/tests/fixtures/tight-corner.bbm'), 'utf-8');
const ts = Date.now();
const ADA = `j-paper-ada-${ts}@example.com`;
const BEN = `j-paper-ben-${ts}@example.com`;
// Both places on one siding (bricks 1372 and 1339, x 456, y 144 to 240), each spot one car long: the cannery y 152 to 184, the mill 200 to 232.
const place = (id: string, name: string, spot: string, brick: string | null, kind = 'industry') => ({ id, name, kind, spots: brick ? [{ id: 's1', name: spot, track: { brick, from: 0, to: 1 }, capacity: 1 }] : [], accepts: [], ships: [], tags: [], notes: '' });
const car = (id: string, number: string, more: object = {}) => ({ id, number, name: '', kind: 'car', type: 'boxcar', owner: 'Club', trackKind: 'rail', length: 20, width: 6, bodyLength: 18, trucks: [{ at: 5, swivelMax: 30 }, { at: -5, swivelMax: 30 }], ...more });
const cut = (id: string, brick: string, s: number) => ({ id: `cut-${id}`, name: '', cut: true, units: [{ stock: id, reversed: false }], position: { brick, from: 0, to: 1, s, facing: 'to' }, over: {}, color: '#B40000', speed: 40, trackKind: 'rail' });
const waybill = (id: string, carId: string, to: string, load: string) => ({ id, car: carId, from: '', leg: 1, to1: to, spot1: '', load1: load, note1: '', to2: '', spot2: '', load2: '', note2: '', to3: '', spot3: '', load3: '', note3: '', to4: '', spot4: '', load4: '', note4: '' });
const SIDECAR = JSON.stringify({
  schemaVersion: 1,
  bbmHashSha256: '',
  layoutPlaces: [place('cannery', 'Acme Cannery', 'Dock', '1372'), place('mill', 'Mill', 'Siding', '1339'), place('world', 'The world', '', null, 'interchange')],
  // c1 at the mill, bound for the world; c2 out in the world, bound for the cannery; c3 between the two spots (at neither), bound for the mill.
  rollingStock: [car('c1', '101', { opsWaybill: 'w1', opsLoad: 'loaded', opsCut: 'cut-c1' }), car('c2', '102', { opsWaybill: 'w2', opsLoad: 'empty', opsAt: 'world' }), car('c3', '103', { opsWaybill: 'w3', opsLoad: 'empty', opsCut: 'cut-c3' })],
  trains: [cut('c1', '1339', 8), cut('c3', '1369', 5)],
  waybills: [waybill('w1', 'c1', 'world', 'loaded'), waybill('w2', 'c2', 'cannery', 'empty'), waybill('w3', 'c3', 'mill', 'loaded')],
  opsJobs: [
    { id: 'j1', name: 'Cannery Turn', kind: 'turn', train: '', order: 1, stop_a: { place: 'cannery', at: 1 }, stop_b: { place: 'mill', at: 2 }, stop_c: { place: 'world', at: 3 } },
    { id: 'j2', name: 'Mill Job', kind: 'local', train: '', order: 2, stop_a: { place: 'world', at: 1 }, stop_b: { place: 'cannery', at: 2 } },
  ],
});

async function post(page: Page, url: string, data: object): Promise<Record<string, string>> {
  const res = await page.request.post(url, { data });
  expect(res.ok(), `${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as Record<string, string>;
}

/** Where each cut's head stands on the server. */
async function cutsOnServer(page: Page, id: string): Promise<Record<string, string>> {
  const res = await page.request.get(`/api/layouts/${id}/snapshot`);
  if (!res.ok()) return {};
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await res.body()));
  const trains = ((doc.getMap('meta').get('trains') as Y.Map<unknown> | undefined)?.toJSON() ?? {}) as Record<string, { position: { brick: string; s: number } | null }>;
  return Object.fromEntries(Object.entries(trains).map(([k, t]) => [k, t.position ? `${t.position.brick}@${Math.round(t.position.s)}` : 'off']));
}

type N = { name: () => string; id: () => string; x: () => number; y: () => number; find: (f: (n: N) => boolean) => N[] };
function cars(page: Page): Promise<Record<string, { x: number; y: number }>> {
  return page.evaluate(() => {
    const st = (window as unknown as { Konva?: { stages: N[] } }).Konva?.stages[0];
    return st ? Object.fromEntries(st.find((n) => n.name() === 'car-hit').map((n) => [n.id(), { x: n.x() / 8, y: n.y() / 8 }])) : {};
  });
}
/** A point on the map (studs) on the screen. */
function onScreen(page: Page, x: number, y: number) {
  return page.evaluate(([sx, sy]) => {
    type St = { getAbsoluteTransform: () => { point: (p: { x: number; y: number }) => { x: number; y: number } }; container: () => HTMLElement };
    const st = (window as unknown as { Konva: { stages: St[] } }).Konva.stages[0]!;
    const p = st.getAbsoluteTransform().point({ x: sx! * 8, y: sy! * 8 });
    const box = st.container().getBoundingClientRect();
    return { x: box.left + p.x, y: box.top + p.y };
  }, [x, y]);
}
/** Zoom in with the wheel over a car (the map zooms about the pointer). */
async function zoomAt(page: Page, id: string) {
  const at = (await cars(page))[id]!;
  const p = await onScreen(page, at.x, at.y);
  await page.mouse.move(p.x, p.y);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -200);
  await page.waitForTimeout(500);
}
/** Press on a car and pull it along the track. */
async function dragCar(page: Page, id: string, dx: number, dy: number) {
  const at = (await cars(page))[id]!;
  const a = await onScreen(page, at.x, at.y);
  const b = await onScreen(page, at.x + dx, at.y + dy);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

test('paperwork and the phone: the switch lists printed, the same on a viewer crew’s phone, and a move shows there at once', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, ADA, 'Ada Host');
  const benContext = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const ben = await benContext.newPage();
  await signIn(ben, BEN, 'Ben Crew');
  const layout = await post(page, '/api/layouts', { title: `Paper night ${ts}`, bbm: BBM, sidecar: SIDECAR });
  const invite = await post(page, `/api/layouts/${layout.id}/invites`, { email: BEN, role: 'viewer' });
  await post(ben, `/api/invites/${invite.token}`, {});

  // Ada sets a session up: a fast clock at ×4 from 06:00, Ben the Cannery Turn's crew.
  await page.goto(`/editor/${layout.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);
  await page.keyboard.press('f');
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  const panel = page.getByTestId('ops-panel');
  // The cards' short ids are in the panel too.
  await expect(panel.getByTestId('ops-car-short')).toHaveText(['C-1', 'C-2', 'C-3']);
  await panel.getByTestId('ops-tab-session').click();
  await panel.getByTestId('ops-session-new').click();
  await panel.getByLabel('Fast clock', { exact: true }).selectOption('4');
  await expect(panel.getByLabel('Fast clock starts at')).toHaveValue('06:00');
  await panel.getByTestId('ops-crew-pick').selectOption({ label: 'Ben Crew' });
  await panel.getByTestId('ops-crew-add').click();
  await panel.getByLabel('Ben Crew’s job').selectOption({ label: 'Cannery Turn' });

  // Print… › Switch lists: a page per job, Letter for feet and inches.
  await panel.getByTestId('ops-print').click();
  const dialog = page.getByTestId('print-paperwork');
  await expect(dialog.getByTestId('paper-size')).toHaveValue('letter');
  await dialog.locator('[data-paper="switchLists"]').getByRole('radio').check();
  await expect(dialog.locator('[data-paper="switchLists"]').getByTestId('paper-what')).toHaveText('2 jobs, a page or more each: 2 pages');
  const [paper] = await Promise.all([page.waitForEvent('popup'), dialog.getByTestId('paper-print').click()]);
  await expect(paper.locator('section.page')).toHaveCount(2, { timeout: 20000 });
  await expect(page.getByTestId('print-paperwork')).toHaveCount(0);
  const turn = paper.locator('section.page[data-job="j1"]');
  await expect(turn).toContainText('Cannery Turn · Turn');
  await expect(turn).toContainText('fast clock from 06:00 (×4)');
  await expect(turn).toContainText('Crew: Ben Crew');
  await expect(turn).toContainText('1. Acme Cannery');
  await expect(turn).toContainText('Nothing to do here.');
  const printed = await turn.locator('.row').evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent).join(' | ')));
  expect(printed).toEqual(['Pick up | C-1 | 101 | boxcar | Loaded | Siding → The world', 'Set out | C-1 | 101 | boxcar | Loaded | Train → Any spot']);
  await expect(turn).toContainText(/Printed \d{4}-\d\d-\d\d \d\d:\d\d · Paper night \d+ · page 1 of 1/);
  // Its map: the places' track, from the map's own picture.
  await expect(turn.locator('img.thumb')).toHaveAttribute('src', /^blob:/);
  const mill = paper.locator('section.page[data-job="j2"]');
  expect(await mill.locator('.row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-car')))).toEqual(['c2', 'c2']);
  await paper.close();

  await panel.getByTestId('ops-session-start').click();
  await expect(page.getByTestId('ops-session-banner')).toContainText('you’re the Host');
  await expect(page.getByTestId('ops-session-banner').getByTestId('ops-fast-clock')).toHaveText(/^Fast clock 06:0\d \(×4\)$/);

  // Ben, on his phone: his crew view, with the same rows and the clock.
  await ben.goto(`/editor/${layout.id}`);
  await expect(ben.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  const crew = ben.getByTestId('crew-view');
  await expect(crew.getByTestId('crew-banner')).toContainText('you’re the Crew · Cannery Turn', { timeout: 15000 });
  await expect(crew.getByTestId('ops-fast-clock')).toHaveText(/^Fast clock 0[67]:\d\d \(×4\)$/);
  await expect(crew.getByTestId('crew-moves')).toHaveText('2 moves');
  await crew.getByTestId('crew-toggle').click();
  const rows = crew.locator('[data-crew-row]');
  await expect(rows).toHaveCount(2);
  expect(await rows.evaluateAll((r) => r.map((e) => `${e.getAttribute('data-kind')} ${e.getAttribute('data-crew-row')}`))).toEqual(['pickUp c1', 'setOut c1']);
  await expect(rows.first()).toContainText('Pick up C-1 101 · boxcar · Loaded');
  await expect(rows.first()).toContainText('Siding → The world');
  expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Ada moves the car between the spots into the cannery: on Ben's phone the list says "updated", and its new rows light up.
  await expect.poll(async () => Object.keys(await cars(page)).sort(), { timeout: 30000 }).toEqual(['c1', 'c3']);
  const before = (await cutsOnServer(page, layout.id!))['cut-c3'];
  await zoomAt(page, 'c3');
  await dragCar(page, 'c3', 0, -12);
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c3'], { timeout: 15000 }).not.toBe(before);
  await expect(crew.getByTestId('crew-updated')).toHaveText('updated', { timeout: 15000 });
  await expect(crew.locator('[data-crew-row="c3"][data-kind="pickUp"][data-changed="true"]')).toBeVisible();
  await expect(crew.getByTestId('crew-moves')).toHaveText('4 moves');
  // It fades.
  await expect(crew.getByTestId('crew-updated')).toHaveText('', { timeout: 6000 });
  await benContext.close();
});
