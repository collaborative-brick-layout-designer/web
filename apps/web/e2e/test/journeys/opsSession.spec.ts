// An operating session (Live Ops Phase 4), on tight-corner.bbm with two
// places on its track: Ada (the owner) starts a session with Ben, who only
// views the layout, as the crew of the Cannery Turn, and sends the job
// out. On his phone Ben sees he is the crew, moves the car at the cannery,
// and is told why he can't move the mill's car, which stays where it is.
// The board shows the job out; while the session runs Ada can't change
// the track, and when she ends it every car goes back where it started.
// The next session starts from it, with Ben as its crew again; once that is
// over too, Ada deletes the first one, and it goes from Ben's list as well.
//
// A host who ends the session and deletes it while offline: the server
// refuses that once the connection is back, and the page keeps the host's copy.
//
// And a yard on loose track: its yardmaster moves a car standing two pieces
// of track from the yard's spot; a car past the crossover isn't theirs.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import * as Y from 'yjs';
import { mapMenu, signIn } from '../../helpers';

const BBM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/bbm/tests/fixtures/tight-corner.bbm'), 'utf-8');
const ts = Date.now();
const ADA = `j-ops-ada-${ts}@example.com`;
const BEN = `j-ops-ben-${ts}@example.com`;
const place = (id: string, name: string, brick: string) => ({ id, name, kind: 'industry', spots: [{ id: 's1', name: 'Dock', track: { brick, from: 0, to: 1 }, capacity: 2 }], accepts: [], ships: [], tags: [], notes: '' });
const car = (id: string, number: string) => ({ id, number, name: '', kind: 'car', type: 'boxcar', trackKind: 'rail', length: 20, width: 6, bodyLength: 18, trucks: [{ at: 5, swivelMax: 30 }, { at: -5, swivelMax: 30 }], opsCut: `cut-${id}` });
const cut = (id: string, brick: string) => ({ id: `cut-${id}`, name: '', cut: true, units: [{ stock: id, reversed: false }], position: { brick, from: 0, to: 1, s: 8, facing: 'to' }, over: {}, color: '#B40000', speed: 40, trackKind: 'rail' });
const SIDECAR = JSON.stringify({
  schemaVersion: 1,
  bbmHashSha256: '',
  layoutPlaces: [place('cannery', 'Acme Cannery', '1372'), place('mill', 'Mill', '1339')],
  rollingStock: [car('c1', '101'), car('c2', '102')],
  trains: [cut('c1', '1372'), cut('c2', '1339')],
  opsJobs: [
    { id: 'j1', name: 'Cannery Turn', kind: 'turn', train: '', order: 1, stop_a: { place: 'cannery', at: 1 } },
    { id: 'j2', name: 'Mill Job', kind: 'local', train: '', order: 2, stop_a: { place: 'mill', at: 1 } },
  ],
});

async function post(page: Page, url: string, data: object): Promise<Record<string, string>> {
  const res = await page.request.post(url, { data });
  expect(res.ok(), `${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as Record<string, string>;
}

/** Where each cut's head stands on the server, by its brick and distance. */
async function cutsOnServer(page: Page, id: string): Promise<Record<string, string>> {
  const res = await page.request.get(`/api/layouts/${id}/snapshot`);
  if (!res.ok()) return {};
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await res.body()));
  const trains = ((doc.getMap('meta').get('trains') as Y.Map<unknown> | undefined)?.toJSON() ?? {}) as Record<string, { position: { brick: string; s: number } | null }>;
  return Object.fromEntries(Object.entries(trains).map(([k, t]) => [k, t.position ? `${t.position.brick}@${Math.round(t.position.s)}` : 'off']));
}

/** How many sessions the server's copy has, and how many log entries of a session it doesn't. */
async function sessionsOnServer(page: Page, id: string): Promise<{ sessions: number; strays: number }> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await (await page.request.get(`/api/layouts/${id}/snapshot`)).body()));
  const all = (key: string) => ((doc.getMap('meta').get(key) as Y.Map<unknown> | undefined)?.toJSON() ?? {}) as Record<string, { session?: string }>;
  const sessions = all('opsSessions');
  return { sessions: Object.keys(sessions).length, strays: Object.values(all('opsLog')).filter((e) => !sessions[e.session ?? '']).length };
}

type N = { name: () => string; id: () => string; x: () => number; y: () => number; find: (f: (n: N) => boolean) => N[] };
function cars(page: Page): Promise<Record<string, { x: number; y: number }>> {
  return page.evaluate(() => {
    const st = (window as unknown as { Konva?: { stages: N[] } }).Konva?.stages[0];
    return st ? Object.fromEntries(st.find((n) => n.name() === 'car-hit').map((n) => [n.id(), { x: n.x() / 8, y: n.y() / 8 }])) : {};
  });
}
/** Press on a car and pull it along (a picked car, on a phone: tap it first). */
/** Zoom in with the wheel over a car (the map zooms about the pointer). */
async function zoomAt(page: Page, id: string) {
  const at = (await cars(page))[id]!;
  const p = await page.evaluate(([sx, sy]) => {
    type St = { getAbsoluteTransform: () => { point: (p: { x: number; y: number }) => { x: number; y: number } }; container: () => HTMLElement };
    const st = (window as unknown as { Konva: { stages: St[] } }).Konva.stages[0]!;
    const q = st.getAbsoluteTransform().point({ x: sx! * 8, y: sy! * 8 });
    const box = st.container().getBoundingClientRect();
    return { x: box.left + q.x, y: box.top + q.y };
  }, [at.x, at.y]);
  await page.mouse.move(p.x, p.y);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -200);
  await page.waitForTimeout(500);
}

async function dragCar(page: Page, id: string, dx: number, dy: number) {
  const at = (await cars(page))[id]!;
  const on = (x: number, y: number) =>
    page.evaluate(([sx, sy]) => {
      type St = { getAbsoluteTransform: () => { point: (p: { x: number; y: number }) => { x: number; y: number } }; container: () => HTMLElement };
      const st = (window as unknown as { Konva: { stages: St[] } }).Konva.stages[0]!;
      const p = st.getAbsoluteTransform().point({ x: sx! * 8, y: sy! * 8 });
      const box = st.container().getBoundingClientRect();
      return { x: box.left + p.x, y: box.top + p.y };
    }, [x, y]);
  const a = await on(at.x, at.y);
  const b = await on(at.x + dx, at.y + dy);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

test('a session with a viewer as crew: their car moves, another job’s doesn’t, the board, and every car put back', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, ADA, 'Ada Host');
  const benContext = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const ben = await benContext.newPage();
  await signIn(ben, BEN, 'Ben Crew');
  const layout = await post(page, '/api/layouts', { title: `Ops night ${ts}`, bbm: BBM, sidecar: SIDECAR });
  const invite = await post(page, `/api/layouts/${layout.id}/invites`, { email: BEN, role: 'viewer' });
  await post(ben, `/api/invites/${invite.token}`, {});
  const before = await cutsOnServer(page, layout.id!);
  expect(before['cut-c1']).toBe('1372@8');

  // Ada sets the session up: Ben is the Cannery Turn's crew.
  await page.goto(`/editor/${layout.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);
  await page.keyboard.press('f');
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  const panel = page.getByTestId('ops-panel');
  await panel.getByTestId('ops-tab-session').click();
  await panel.getByTestId('ops-session-new').click();
  await panel.getByTestId('ops-crew-pick').selectOption({ label: 'Ben Crew' });
  await panel.getByTestId('ops-crew-add').click();
  await panel.getByLabel('Ben Crew’s job').selectOption({ label: 'Cannery Turn' });
  await panel.getByTestId('ops-session-start').click();
  await expect(page.getByTestId('ops-session-banner')).toContainText('you’re the Host');
  // The map is locked now: the banner's Session button opens the session over the map. Send the job out.
  await page.getByTestId('ops-session-banner').getByRole('button', { name: 'Session' }).click();
  const sheet = page.getByTestId('ops-panel');
  await expect(sheet.getByTestId('ops-session')).toBeVisible();
  await sheet.locator('[data-board-job="j1"]').getByRole('button', { name: 'Send out' }).click();
  await expect(sheet.locator('[data-board-job="j1"]').getByTestId('ops-board-status')).toHaveText('Out');

  // Ben, on his phone: he is the crew; the cannery's car moves.
  await ben.goto(`/editor/${layout.id}`);
  await expect(ben.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await expect(ben.getByTestId('ops-session-banner')).toContainText('you’re the Crew', { timeout: 15000 });
  // (The track and its cars are drawn once the parts are in.)
  await expect.poll(async () => Object.keys(await cars(ben)).sort(), { timeout: 30000 }).toEqual(['c1', 'c2']);
  // (Closer, so a short pull along the track is a drag, not a tap.)
  await zoomAt(ben, 'c1');
  await dragCar(ben, 'c1', 3, 3);
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c1'], { timeout: 15000 }).not.toBe('1372@8');
  // Picked, its bar shows under the session's banner, never over it.
  await zoomAt(ben, 'c1');
  await dragCar(ben, 'c1', 0, 0);
  const [banner, bar] = [await ben.getByTestId('ops-session-banner').boundingBox(), await ben.getByTestId('car-bar').boundingBox()];
  expect(bar!.y).toBeGreaterThanOrEqual(banner!.y + banner!.height);
  await ben.getByTestId('car-bar').getByRole('button', { name: 'Close' }).click();
  // Undo puts it back, and Redo moves it again: neither is refused, nothing is loaded again.
  const moved = (await cutsOnServer(page, layout.id!))['cut-c1'];
  await ben.keyboard.press('Control+z');
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c1'], { timeout: 15000 }).toBe('1372@8');
  await ben.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c1'], { timeout: 15000 }).toBe(moved);
  await expect(ben.getByText(/wasn’t taken/)).toHaveCount(0);
  // The mill's car is another job's: it stays, and he is told why.
  await ben.getByRole('button', { name: 'Fit', exact: true }).click();
  await zoomAt(ben, 'c2');
  await dragCar(ben, 'c2', 3, 3);
  await expect(ben.getByText(/outside your role’s reach/)).toBeVisible();
  expect((await cutsOnServer(page, layout.id!))['cut-c2']).toBe(before['cut-c2']);
  // Nothing wider than his screen.
  expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Ada ends it, putting every car back where it started.
  await sheet.getByTestId('ops-session-end').click();
  await sheet.getByTestId('ops-end-back').click();
  await expect(page.getByTestId('ops-session-banner')).toHaveCount(0);
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c1'], { timeout: 15000 }).toBe('1372@8');
  await expect(ben.getByTestId('ops-session-banner')).toHaveCount(0, { timeout: 15000 });
  // The next session, from the one that ended: Ben is its crew again.
  // (The banner opened the panel over the map; it is still the one in front.)
  const front = page.getByRole('dialog', { name: 'Live Ops' });
  await front.getByTestId('ops-session-next').click();
  await expect(front.getByTestId('ops-session-status')).toHaveText('Being set up: give people their roles, then start.');
  await expect(front.getByLabel('Ben Crew’s job')).toHaveValue('j1');
  // It starts with every job waiting: the one that was out last time can be sent out again.
  await front.getByTestId('ops-session-start').click();
  await expect(front.locator('[data-board-job="j1"]').getByTestId('ops-board-status')).toHaveText('Waiting');
  await front.locator('[data-board-job="j1"]').getByRole('button', { name: 'Send out' }).click();
  await expect(front.locator('[data-board-job="j1"]').getByTestId('ops-board-status')).toHaveText('Out');
  // A past session can't be deleted while one runs, nor by someone who only views the layout.
  await expect(front.locator('[data-past]')).toHaveCount(1);
  await expect(front.getByTestId('ops-session-delete')).toHaveCount(0);
  // Ben has the sessions open too, at a computer this time.
  await ben.setViewportSize({ width: 1280, height: 800 });
  await ben.reload();
  await expect(ben.getByTestId('ops-session-banner')).toBeVisible({ timeout: 20000 });
  await ben.getByTestId('ops-session-banner').getByRole('button', { name: 'Session' }).click();
  const bens = ben.getByRole('dialog', { name: 'Live Ops' });
  await expect(bens.locator('[data-past]')).toHaveCount(1);
  await front.getByTestId('ops-session-end').click();
  await front.getByTestId('ops-end-leave').click();
  await expect(front.locator('[data-past]')).toHaveCount(2);
  await expect(bens.locator('[data-past]')).toHaveCount(2, { timeout: 15000 });
  await expect(bens.getByTestId('ops-session-delete')).toHaveCount(0);
  // The first one, with its log open on Ben's screen: it goes from both, and stays gone.
  await bens.locator('[data-past]').last().getByRole('button').first().click();
  await expect(bens.getByRole('list', { name: /’s log$/ })).toBeVisible();
  await front.locator('[data-past]').last().getByRole('button', { name: /^Delete Session 1/ }).click();
  const ask = page.getByTestId('confirm-dialog');
  await expect(ask).toContainText('go away for everyone on this layout');
  await expect(ask).toContainText('The cars, jobs and waybills stay where they are.');
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(front.locator('[data-past]')).toHaveCount(1);
  await expect(front.locator('[data-past]').getByRole('button').first()).toBeFocused();
  await expect(bens.locator('[data-past]')).toHaveCount(1, { timeout: 15000 });
  await expect(bens.getByRole('list', { name: /’s log$/ })).toHaveCount(0);
  await expect.poll(async () => (await sessionsOnServer(page, layout.id!)).sessions, { timeout: 15000 }).toBe(1);
  const left = await sessionsOnServer(page, layout.id!);
  expect(left.strays).toBe(0);
  await benContext.close();
});

test('the host ends the session and deletes it while offline: the server keeps it, and the page keeps the host’s copy', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, ADA, 'Ada Host');
  const layout = await post(page, '/api/layouts', { title: `Offline night ${ts}`, bbm: BBM, sidecar: SIDECAR });
  // The layout's live connection goes through here: offline, it is dropped and each new one is turned away.
  let offline = false;
  const live = new Set<WebSocketRoute>();
  await page.routeWebSocket(new RegExp(`/ws/layout/${layout.id}$`), (ws) => {
    if (offline) {
      void ws.close({ code: 1001 });
      return;
    }
    live.add(ws);
    ws.connectToServer();
  });
  await page.goto(`/editor/${layout.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  await page.getByTestId('ops-panel').getByTestId('ops-tab-session').click();
  await page.getByTestId('ops-panel').getByTestId('ops-session-new').click();
  await page.getByTestId('ops-panel').getByTestId('ops-session-start').click();
  await expect(page.getByTestId('ops-session-banner')).toContainText('you’re the Host');
  await expect.poll(async () => (await sessionsOnServer(page, layout.id!)).sessions, { timeout: 15000 }).toBe(1);

  offline = true;
  for (const ws of live) await ws.close({ code: 1001 });
  await expect(page.getByText('Offline: changes kept here')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('ops-session-banner').getByRole('button', { name: 'Session' }).click();
  const panel = page.getByRole('dialog', { name: 'Live Ops' });
  await panel.getByTestId('ops-session-end').click();
  await panel.getByTestId('ops-end-leave').click();
  await panel.locator('[data-past]').getByRole('button', { name: /^Delete Session 1/ }).click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(panel.locator('[data-past]')).toHaveCount(0);

  // Back online: the server doesn't take it, and nothing of Ada's is lost.
  offline = false;
  const card = page.getByTestId('refused-copy');
  await expect(card).toContainText('An operating session doesn’t allow', { timeout: 30000 });
  await expect(page.getByText('Your changes weren’t sent')).toBeVisible();
  expect(await sessionsOnServer(page, layout.id!)).toEqual({ sessions: 1, strays: 0 });
  await card.getByRole('button', { name: 'Save my copy as a new layout' }).click();
  await expect(page).not.toHaveURL(new RegExp(layout.id!), { timeout: 15000 });
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]{36}$/);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 15000 });
  await expect(card).toHaveCount(0);
  const copy = page.url().split('/').at(-1)!;
  await expect.poll(async () => (await sessionsOnServer(page, copy)).sessions, { timeout: 15000 }).toBe(0);
  expect((await cutsOnServer(page, copy))['cut-c1']).toBe('1372@8');
});

test('a club’s layout: a member who isn’t shared on it by name can be crew', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await signIn(page, ADA, 'Ada Host');
  const benContext = await browser.newContext();
  const ben = await benContext.newPage();
  await signIn(ben, BEN, 'Ben Crew');
  const club = await post(page, '/api/orgs', { name: `Ops Club ${ts}` });
  const invite = await post(page, `/api/orgs/${club.slug}/invites`, { email: BEN, role: 'member' });
  await post(ben, `/api/org-invites/${invite.token}`, {});
  const layout = await post(page, '/api/layouts', { title: `Club night ${ts}`, bbm: BBM, sidecar: SIDECAR, orgSlug: club.slug });
  await page.goto(`/editor/${layout.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  const panel = page.getByTestId('ops-panel');
  await panel.getByTestId('ops-tab-session').click();
  await panel.getByTestId('ops-session-new').click();
  await panel.getByTestId('ops-crew-pick').selectOption({ label: 'Ben Crew' });
  await panel.getByTestId('ops-crew-add').click();
  await panel.getByTestId('ops-session-start').click();
  await ben.goto(`/editor/${layout.id}`);
  await expect(ben.getByTestId('ops-session-banner')).toContainText('you’re the Crew', { timeout: 30000 });
  await benContext.close();
});

test('a yardmaster works all of a yard’s loose track, as far as the crossover and no farther', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, ADA, 'Ada Host');
  const benContext = await browser.newContext();
  const ben = await benContext.newPage();
  await signIn(ben, BEN, 'Ben Crew');
  // The two loops meet only at the crossover (2098): the yard's spot is on 604 on the inner one, a car two
  // pieces along it (604, 607, 574), another on the outer one.
  const yard = { ...place('yard', 'East Yard', '604'), kind: 'yard' };
  const sidecar = JSON.stringify({ schemaVersion: 1, bbmHashSha256: '', layoutPlaces: [yard], rollingStock: [car('c1', '101'), car('c2', '102')], trains: [cut('c1', '574'), cut('c2', '571')] });
  const layout = await post(page, '/api/layouts', { title: `Yard night ${ts}`, bbm: BBM, sidecar });
  const invite = await post(page, `/api/layouts/${layout.id}/invites`, { email: BEN, role: 'viewer' });
  await post(ben, `/api/invites/${invite.token}`, {});
  expect(await cutsOnServer(page, layout.id!)).toEqual({ 'cut-c1': '574@8', 'cut-c2': '571@8' });

  await page.goto(`/editor/${layout.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  const panel = page.getByTestId('ops-panel');
  await panel.getByTestId('ops-tab-session').click();
  await panel.getByTestId('ops-session-new').click();
  await panel.getByTestId('ops-crew-pick').selectOption({ label: 'Ben Crew' });
  await panel.getByTestId('ops-crew-add').click();
  await panel.getByLabel('Ben Crew’s role').selectOption({ label: 'Yardmaster' });
  await panel.getByLabel('Ben Crew’s yard').selectOption({ label: 'East Yard' });
  await panel.getByTestId('ops-session-start').click();
  await expect(page.getByTestId('ops-session-banner')).toContainText('you’re the Host');

  await ben.goto(`/editor/${layout.id}`);
  await expect(ben.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await expect(ben.getByTestId('ops-session-banner')).toContainText('you’re the Yardmaster', { timeout: 15000 });
  await expect.poll(async () => Object.keys(await cars(ben)).sort(), { timeout: 30000 }).toEqual(['c1', 'c2']);
  await zoomAt(ben, 'c1');
  await dragCar(ben, 'c1', 4, 0);
  await expect.poll(async () => (await cutsOnServer(page, layout.id!))['cut-c1'], { timeout: 15000 }).not.toBe('574@8');
  await expect(ben.getByText(/outside your role’s reach/)).toHaveCount(0);
  // Past the crossover: it stays, and Ben is told why.
  await ben.keyboard.press('f');
  await zoomAt(ben, 'c2');
  await dragCar(ben, 'c2', 4, 0);
  await expect(ben.getByText(/outside your role’s reach/)).toBeVisible();
  expect((await cutsOnServer(page, layout.id!))['cut-c2']).toBe('571@8');
  await benContext.close();
});
