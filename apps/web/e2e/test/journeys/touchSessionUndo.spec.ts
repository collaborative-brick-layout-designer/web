// Journey: Undo and Redo by touch in a running Live Ops session. A phone has
// no edit toolbar and no Ctrl+Z, and Undo went away with the touch bar when
// the session locked the track: a car moved by mistake stayed moved.
//
//   Ada runs a session on her tablet with Ben, who only views the layout, as
//   crew → on his phone Undo and Redo sit above his switch list, off until
//   there is something for them → a finger moves a car, a tap on Undo puts it
//   back on the server and on Ada's screen, Redo moves it again → offline it
//   works as well → the log has every one of them → Cal, who isn't in the
//   crew, has no buttons, and once the session is over nor has Ben.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import * as Y from 'yjs';
import { Finger, shot, touchDevice, type Pt } from '../../finger';
import { mapMenu, signIn } from '../../helpers';

const BBM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/bbm/tests/fixtures/tight-corner.bbm'), 'utf-8');
const ts = Date.now();
const mail = (who: string) => `j-touch-ops-${who}-${ts}@example.com`;
const SIDECAR = JSON.stringify({
  schemaVersion: 1,
  bbmHashSha256: '',
  layoutPlaces: [{ id: 'cannery', name: 'Acme Cannery', kind: 'industry', spots: [{ id: 's1', name: 'Dock', track: { brick: '1372', from: 0, to: 1 }, capacity: 2 }], accepts: [], ships: [], tags: [], notes: '' }],
  rollingStock: [{ id: 'c1', number: '101', name: '', kind: 'car', type: 'boxcar', trackKind: 'rail', length: 20, width: 6, bodyLength: 18, trucks: [{ at: 5, swivelMax: 30 }, { at: -5, swivelMax: 30 }], opsCut: 'cut-c1' }],
  trains: [{ id: 'cut-c1', name: '', cut: true, units: [{ stock: 'c1', reversed: false }], position: { brick: '1372', from: 0, to: 1, s: 8, facing: 'to' }, over: {}, color: '#B40000', speed: 40, trackKind: 'rail' }],
  opsJobs: [{ id: 'j1', name: 'Cannery Turn', kind: 'turn', train: '', order: 1, stop_a: { place: 'cannery', at: 1 } }],
});

async function post(page: Page, url: string, data: object): Promise<Record<string, string>> {
  const res = await page.request.post(url, { data });
  expect(res.ok(), `${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as Record<string, string>;
}

/** On the server: where the car stands, and how many moves the session's log has. */
async function onServer(page: Page, id: string): Promise<{ car: string; moves: number }> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await (await page.request.get(`/api/layouts/${id}/snapshot`)).body()));
  const records = (key: string) => ((doc.getMap('meta').get(key) as Y.Map<unknown> | undefined)?.toJSON() ?? {}) as Record<string, Record<string, unknown>>;
  const at = records('trains')['cut-c1']!.position as { brick: string; s: number };
  return { car: `${at.brick}@${Math.round(at.s)}`, moves: Object.values(records('opsLog')).filter((e) => e.kind === 'move').length };
}

/** The car on this page's map: where on the screen, and on the layout (studs). */
function carOn(page: Page): Promise<{ screen: Pt; studs: Pt } | null> {
  return page.evaluate(() => {
    type N = { name: () => string; x: () => number; y: () => number };
    type St = { find: (f: (n: N) => boolean) => N[]; getAbsoluteTransform: () => { point: (p: { x: number; y: number }) => { x: number; y: number } }; container: () => HTMLElement };
    const st = (window as unknown as { Konva?: { stages: St[] } }).Konva?.stages[0];
    const n = st?.find((x) => x.name() === 'car-hit')[0];
    if (!st || !n) return null;
    const p = st.getAbsoluteTransform().point({ x: n.x(), y: n.y() });
    const box = st.container().getBoundingClientRect();
    return { screen: { x: box.left + p.x, y: box.top + p.y }, studs: { x: Math.round(n.x() / 8), y: Math.round(n.y() / 8) } };
  });
}
const studs = async (page: Page) => (await carOn(page))?.studs;

test('a crew member on a phone undoes and redoes a car’s move with a thumb, also offline', async ({ page, browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'touch through Chromium');
  test.setTimeout(240_000);
  await signIn(page, mail('ada'), 'Ada Host');
  const benContext = await browser.newContext(touchDevice(390, 844));
  const ben = await benContext.newPage();
  await signIn(ben, mail('ben'), 'Ben Crew');
  const calContext = await browser.newContext(touchDevice(390, 844));
  const cal = await calContext.newPage();
  await signIn(cal, mail('cal'), 'Cal Looking');
  const { id } = (await post(page, '/api/layouts', { title: `Thumb night ${ts}`, bbm: BBM, sidecar: SIDECAR })) as { id: string };
  for (const [who, p] of [['ben', ben], ['cal', cal]] as const) {
    const invite = await post(page, `/api/layouts/${id}/invites`, { email: mail(who), role: 'viewer' });
    await post(p, `/api/invites/${invite.token}`, {});
  }

  // Ada starts the session, Ben its crew.
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await mapMenu(page, 'Modules & sets', 'Live Ops');
  const panel = page.getByTestId('ops-panel');
  await panel.getByTestId('ops-tab-session').click();
  await panel.getByTestId('ops-session-new').click();
  await panel.getByTestId('ops-crew-pick').selectOption({ label: 'Ben Crew' });
  await panel.getByTestId('ops-crew-add').click();
  await panel.getByLabel('Ben Crew’s job').selectOption({ label: 'Cannery Turn' });
  await panel.getByTestId('ops-session-start').click();
  await expect(page.getByTestId('ops-session-banner')).toContainText('you’re the Host');
  // She sends the job out: from then on its crew moves its cars.
  await page.getByTestId('ops-session-banner').getByRole('button', { name: 'Session' }).click();
  const board = page.getByRole('dialog', { name: 'Live Ops' });
  await board.locator('[data-board-job="j1"]').getByRole('button', { name: 'Send out' }).click();
  await expect(board.locator('[data-board-job="j1"]').getByTestId('ops-board-status')).toHaveText('Out');
  // (At a computer there is Ctrl+Z: no buttons over the map.)
  await expect(page.getByTestId('touch-undo')).toHaveCount(0);

  // Ben's phone; its live connection goes through here, to be cut later.
  let offline = false;
  const live = new Set<WebSocketRoute>();
  await ben.routeWebSocket(new RegExp(`/ws/layout/${id}$`), (ws) => {
    if (offline) return void ws.close({ code: 1001 });
    live.add(ws);
    ws.connectToServer();
  });
  await ben.goto(`/editor/${id}`);
  await expect(ben.getByTestId('ops-session-banner')).toContainText('you’re the Crew', { timeout: 20000 });
  const buttons = ben.getByRole('group', { name: 'Undo and redo' });
  const [undo, redo] = [buttons.getByRole('button', { name: 'Undo' }), buttons.getByRole('button', { name: 'Redo' })];
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  // By the thumb: at the lower right, above the switch list and clear of it, a fingertip each.
  const [pill, list, one] = [(await buttons.boundingBox())!, (await ben.getByTestId('crew-view').boundingBox())!, (await undo.boundingBox())!];
  expect(pill.y + pill.height).toBeLessThanOrEqual(list.y);
  expect(pill.x + pill.width).toBeGreaterThan(390 - 24);
  expect(pill.y).toBeGreaterThan(844 / 2);
  expect(Math.min(one.width, one.height)).toBeGreaterThanOrEqual(44);

  // A tap picks the car, and a finger pulls it along the track.
  await expect.poll(() => studs(ben), { timeout: 30000 }).toBeTruthy();
  const home = (await studs(ben))!;
  const finger = await Finger.on(ben);
  await ben.evaluate((at) => window.dispatchEvent(new CustomEvent('cld:show-spot', { detail: at })), home);
  // (The map goes to the car.)
  await expect.poll(async () => { const c = await carOn(ben); return Math.abs(c!.screen.x - 195) < 40; }).toBe(true);
  await finger.tap((await carOn(ben))!.screen);
  await expect(ben.getByTestId('car-bar')).toBeVisible();
  const c = (await carOn(ben))!.screen;
  await finger.drag(c, { x: c.x + 60, y: c.y + 60 });
  await expect.poll(() => studs(ben)).not.toEqual(home);
  const away = (await studs(ben))!;
  await expect.poll(async () => (await onServer(page, id)).moves, { timeout: 15000 }).toBe(1);
  const moved = (await onServer(page, id)).car;
  expect(moved).not.toBe('1372@8');
  await expect(undo).toBeEnabled();
  await shot(ben, 'phone-session-undo');

  // On its side the phone has room for them too, clear of the banner, the car's bar and the list.
  await ben.setViewportSize({ width: 844, height: 390 });
  await expect
    .poll(async () => {
      const b = (await buttons.boundingBox())!;
      const top = (await ben.getByTestId('car-bar').boundingBox())!;
      const below = (await ben.getByTestId('crew-view').boundingBox())!;
      const clear = b.x >= top.x + top.width || b.y >= top.y + top.height;
      return clear && b.y >= 0 && b.x + b.width <= 844 && b.y + b.height <= below.y;
    })
    .toBe(true);
  await shot(ben, 'phone-session-landscape');
  await ben.setViewportSize({ width: 390, height: 844 });

  // Undo puts it back for everyone, Redo moves it again; both are in the log.
  await undo.tap();
  await expect.poll(() => onServer(page, id), { timeout: 15000 }).toEqual({ car: '1372@8', moves: 2 });
  await expect.poll(() => studs(page), { timeout: 15000 }).toEqual(home);
  await expect(undo).toBeDisabled();
  await redo.tap();
  await expect.poll(() => onServer(page, id), { timeout: 15000 }).toEqual({ car: moved, moves: 3 });
  await expect(ben.getByText(/wasn’t taken/)).toHaveCount(0);

  // The Wi-Fi drops: Undo works on his phone, and everyone has it once he is back.
  offline = true;
  for (const ws of live) await ws.close({ code: 1001 });
  live.clear();
  await undo.tap();
  await expect.poll(() => studs(ben)).toEqual(home);
  expect((await onServer(page, id)).car).toBe(moved);
  expect(away).not.toEqual(home);
  offline = false;
  await expect.poll(() => onServer(page, id), { timeout: 45000 }).toEqual({ car: '1372@8', moves: 4 });

  // Cal isn't in the crew: nothing to move, so nothing to undo.
  await cal.goto(`/editor/${id}`);
  await expect(cal.getByTestId('ops-session-banner')).toContainText('you’re watching', { timeout: 20000 });
  await expect(cal.getByTestId('touch-undo')).toHaveCount(0);

  // Over: Ben only views the layout again.
  await board.getByTestId('ops-session-end').click();
  await board.getByTestId('ops-end-leave').click();
  await expect(ben.getByTestId('ops-session-banner')).toHaveCount(0, { timeout: 15000 });
  await expect(buttons).toHaveCount(0);
  await benContext.close();
  await calContext.close();
});

test.describe('the host on a tablet', () => {
  test.use(touchDevice(820, 1180));
  test('has Undo and Redo over the map while the session runs, and the toolbar’s after', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'touch through Chromium');
    test.setTimeout(120_000);
    await signIn(page, mail('ada'), 'Ada Host');
    const { id } = (await post(page, '/api/layouts', { title: `Tablet night ${ts}`, bbm: BBM, sidecar: SIDECAR })) as { id: string };
    await page.goto(`/editor/${id}`);
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('touch-undo')).toHaveCount(0);
    await mapMenu(page, 'Modules & sets', 'Live Ops');
    const panel = page.getByTestId('ops-panel');
    await panel.getByTestId('ops-tab-session').tap();
    await panel.getByTestId('ops-session-new').tap();
    await panel.getByTestId('ops-session-start').tap();
    await expect(page.getByTestId('ops-session-banner')).toBeVisible();
    // What she did before the session waits: only a move in it can be undone.
    const undo = page.getByTestId('touch-undo').getByRole('button', { name: 'Undo' });
    await expect(undo).toBeDisabled();
    await expect.poll(() => studs(page), { timeout: 30000 }).toBeTruthy();
    const home = (await studs(page))!;
    await page.evaluate((at) => window.dispatchEvent(new CustomEvent('cld:show-spot', { detail: at })), home);
    await expect.poll(async () => { const c = await carOn(page); return Math.abs(c!.screen.x - 410) < 60; }).toBe(true);
    const finger = await Finger.on(page);
    await finger.tap((await carOn(page))!.screen);
    await expect(page.getByTestId('car-bar')).toBeVisible();
    const c = (await carOn(page))!.screen;
    await finger.drag(c, { x: c.x + 60, y: c.y + 60 });
    await expect(undo).toBeEnabled();
    await shot(page, 'tablet-session-undo');
    await undo.tap();
    await expect.poll(() => onServer(page, id), { timeout: 15000 }).toEqual({ car: '1372@8', moves: 2 });
    await page.getByTestId('ops-session-banner').getByRole('button', { name: 'Session' }).tap();
    await page.getByRole('dialog', { name: 'Live Ops' }).getByTestId('ops-session-end').tap();
    await page.getByRole('dialog', { name: 'Live Ops' }).getByTestId('ops-end-leave').tap();
    await expect(page.getByTestId('touch-undo')).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'Edit' }).getByRole('button', { name: 'Undo' })).toBeAttached();
  });
});
