// Journey: Turn left / Turn right by touch for text and rulers, on a phone
// and a tablet. Only parts had the buttons, so text and rulers could only
// be turned with a keyboard.
//
//   Insert a text, pick it with a tap → Turn right → the server and a
//   second person's screen have it turned → Undo. Two quick taps are two
//   steps to undo. Measure a distance → turn the ruler; the ruler and the
//   text together turn as one step. A circle: the buttons are off, and say
//   why.

import { test, expect, type Browser, type Page } from '@playwright/test';
import { Finger, shot, touchDevice, type Pt } from '../../finger';
import { mapMenu, signIn } from '../../helpers';

const ts = Date.now();

async function bbm(page: Page, id: string): Promise<string> {
  return (await page.request.get(`/api/layouts/${id}/export.bbm`)).text();
}
const angle = (xml: string) => Number(xml.match(/<TextCell[\s\S]*?<Orientation>([-\d.]+)<\/Orientation>/)?.[1] ?? NaN);
/** The line ruler's run, across and down, in whole studs. */
const run = (xml: string) => {
  const at = (tag: string) => {
    const m = xml.match(new RegExp(`<${tag}>\\s*<X>([-\\d.E]+)</X>\\s*<Y>([-\\d.E]+)</Y>`));
    return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: NaN, y: NaN };
  };
  const [a, b] = [at('Point1'), at('Point2')];
  return { across: Math.abs(Math.round(b.x - a.x)), down: Math.abs(Math.round(b.y - a.y)) };
};

/** The text on the map: the middle of it on the screen, and how it is turned. */
function textOnMap(page: Page): Promise<(Pt & { turned: number }) | null> {
  return page.evaluate(() => {
    type N = { getClientRect: () => { x: number; y: number; width: number; height: number }; getAbsoluteRotation: () => number };
    const st = (window as unknown as { Konva?: { stages: { container: () => HTMLElement; findOne: (s: string) => N | undefined }[] } }).Konva?.stages[0];
    const t = st?.findOne('.text-cell');
    if (!st || !t) return null;
    const r = t.getClientRect();
    const box = st.container().getBoundingClientRect();
    return { x: box.left + r.x + r.width / 2, y: box.top + r.y + r.height / 2, turned: (Math.round(t.getAbsoluteRotation()) + 360) % 360 };
  });
}

async function measure(page: Page, tool: string): Promise<void> {
  await page.getByTestId('touch-bar').getByRole('button', { name: 'Measure and paint' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Measure and paint' });
  await sheet.getByRole('button', { name: new RegExp(`^${tool}`) }).tap();
  await expect(sheet).toHaveCount(0);
}

async function journey(page: Page, browser: Browser, device: 'phone' | 'tablet'): Promise<void> {
  const owner = `j-touch-turn-${device}-${ts}@example.com`;
  await signIn(page, owner, 'Text Turner');
  const res = await page.request.post('/api/layouts', { data: { title: `Turn ${device}` } });
  const { id } = (await res.json()) as { id: string };
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  // Someone else has the layout open, only looking.
  const other = await browser.newContext(touchDevice(390, 844));
  const guest = `j-touch-turn-guest-${device}-${ts}@example.com`;
  await signIn(other, guest, 'Looking On');
  const invite = (await (await page.request.post(`/api/layouts/${id}/invites`, { data: { email: guest, role: 'viewer' } })).json()) as { token: string };
  expect((await other.request.post(`/api/invites/${invite.token}`, { data: {} })).ok()).toBe(true);
  const watching = await other.newPage();
  await watching.goto(`/editor/${id}`);

  if (device === 'phone') {
    await page.getByTestId('mode-switch').getByRole('radio', { name: 'Edit' }).tap();
    await page.getByRole('button', { name: `Turn ${device}` }).tap();
    await page.getByTestId('phone-map').tap();
    for (const entry of ['Insert', 'Text…']) await page.getByRole('menu').last().getByRole('menuitem', { name: entry, exact: true }).tap();
  } else {
    await mapMenu(page, 'Insert', 'Text…');
  }
  const dialog = page.getByRole('dialog', { name: 'Add text' });
  await dialog.getByLabel('Text:').fill('Main station');
  await dialog.getByLabel('Size (pt):').fill('48');
  await dialog.getByRole('button', { name: /^(OK|Add)/ }).tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(0);
  await expect.poll(async () => angle(await bbm(page, id)), { timeout: 15000 }).toBe(0);

  // ── A tap picks the text, and Turn right turns it, for everyone. ──
  const finger = await Finger.on(page);
  const bar = page.getByTestId('touch-bar');
  const [left, right] = [bar.getByRole('button', { name: 'Turn left' }), bar.getByRole('button', { name: 'Turn right' })];
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  // (Not picked yet, a finger that drags on it moves the map, not the text.)
  const start = (await textOnMap(page))!;
  const corner = async () => (await bbm(page, id)).match(/<TextCell[\s\S]*?<X>([-\d.E]+)<\/X>\s*<Y>([-\d.E]+)/)?.slice(1);
  const wasAt = await corner();
  await finger.drag(start, { x: start.x - 40, y: start.y - 60 });
  await expect.poll(async () => Math.round((await textOnMap(page))!.y - start.y)).toBe(-60);
  await finger.tap((await textOnMap(page))!);
  await expect(bar).toHaveAttribute('aria-label', '1 picked');
  await expect(undo).toBeEnabled(); // (its insert)
  await right.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(90);
  await expect.poll(async () => (await textOnMap(watching))?.turned, { timeout: 15000 }).toBe(90);
  await expect.poll(async () => angle(await bbm(page, id)), { timeout: 15000 }).toBe(90);
  await expect(bar).toHaveAttribute('aria-label', '1 picked');
  await expect(watching.getByRole('button', { name: 'Turn right' })).toHaveCount(0);
  await shot(page, `${device}-turn-text`);
  // Back with Turn left (and where it was: the map was moved, not the text), then two taps right after each other: two steps to undo.
  await left.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(0);
  await expect.poll(async () => angle(await bbm(page, id)), { timeout: 15000 }).toBe(0);
  expect(await corner()).toEqual(wasAt);
  await right.tap();
  await right.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(180);
  await undo.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(90);
  await undo.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(0);
  await redo.tap();
  await expect.poll(async () => (await textOnMap(page))?.turned).toBe(90);
  await bar.getByRole('button', { name: 'Done' }).tap();

  // ── A ruler, just measured, is picked: it turns about its middle. ──
  const map = (await page.getByTestId('canvas-area').boundingBox())!;
  const at = (fx: number, fy: number): Pt => ({ x: map.x + map.width * fx, y: map.y + map.height * fy });
  const draw = page.getByTestId('touch-draw-bar');
  await measure(page, 'Measure a distance');
  await finger.tap(at(0.3, 0.7));
  await expect(draw).toContainText('Now tap where the ruler ends.');
  await finger.tap(at(0.7, 0.7));
  await expect(bar).toHaveAttribute('aria-label', '1 picked');
  await expect.poll(async () => run(await bbm(page, id)).across, { timeout: 15000 }).toBeGreaterThan(0);
  const { across } = run(await bbm(page, id));
  await left.tap();
  await expect.poll(async () => run(await bbm(page, id)), { timeout: 15000 }).toEqual({ across: 0, down: across });
  await shot(page, `${device}-turn-ruler`);

  // ── The text picked as well: both turn, as one step. ──
  await bar.getByRole('button', { name: 'Select more' }).tap();
  await finger.tap((await textOnMap(page))!);
  await expect(bar).toHaveAttribute('aria-label', '2 picked');
  await right.tap();
  await expect.poll(async () => { const x = await bbm(page, id); return [angle(x), run(x)]; }, { timeout: 15000 }).toEqual([180, { across, down: 0 }]);
  await undo.tap();
  await expect.poll(async () => { const x = await bbm(page, id); return [angle(x), run(x)]; }, { timeout: 15000 }).toEqual([90, { across: 0, down: across }]);
  await bar.getByRole('button', { name: 'Done' }).tap();

  // ── A circle looks the same turned: the buttons are off, and a tap says why. ──
  await measure(page, 'Measure a circle');
  await finger.tap(at(0.5, 0.5));
  await expect(draw).toContainText('Now tap a point on the circle’s edge.');
  await finger.tap(at(0.5, 0.6));
  await expect(bar).toHaveAttribute('aria-label', '1 picked');
  await expect(right).toHaveAttribute('aria-disabled', 'true');
  // (Playwright waits for a button that is off to come on: a finger doesn't.)
  await right.tap({ force: true });
  await expect(page.getByTestId('notice')).toContainText('A circle looks the same whichever way it’s turned.');
  await shot(page, `${device}-turn-circle`);
  await other.close();
}

for (const [device, size] of [['phone', [390, 844]], ['tablet', [820, 1180]]] as const) {
  test.describe(`on a ${device}`, () => {
    test.use(touchDevice(size[0], size[1]));
    test('text and rulers turn with the touch bar, one undo step a tap', async ({ page, browser, browserName }) => {
      test.skip(browserName !== 'chromium', 'touch through Chromium');
      test.setTimeout(180_000);
      await journey(page, browser, device);
    });
  });
}
