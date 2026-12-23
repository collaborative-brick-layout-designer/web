// Journey: a floating panel moved with a finger on a tablet. A finger did
// nothing to its title bar before (only a mouse moved it), so on a tablet a
// panel that floated over the parts stayed there.
//
//   ⋯ ▸ Float panel → a finger drags its title bar → it follows, the page
//   doesn't scroll → pulled past the edge it stays on the screen → the
//   tablet is turned, and turned back → the keyboard opens → a reload →
//   docked again. And with a mouse on a computer, as it always was.

import { test, expect, type Locator, type Page } from '@playwright/test';
import { Finger, shot, touchDevice } from '../../finger';
import { signIn } from '../../helpers';

const ts = Date.now();

async function openLayout(page: Page, who: string): Promise<void> {
  await signIn(page, `j-touch-panels-${who}-${ts}@example.com`, 'Panel Mover');
  const res = await page.request.post('/api/layouts', { data: { title: 'Panels' } });
  const { id } = (await res.json()) as { id: string };
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
}

const box = async (l: Locator) => (await l.boundingBox())!;
/** Where it is, to the pixel. */
const spot = async (l: Locator) => {
  const b = await box(l);
  return { x: Math.round(b.x), y: Math.round(b.y) };
};

async function onScreen(page: Page, panel: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const b = await box(panel);
      const { width, height } = page.viewportSize()!;
      return b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height;
    }, { message: 'all of the panel is on the screen' })
    .toBe(true);
}

test.describe('on a tablet', () => {
  test.use(touchDevice(820, 1180));

  test('a finger moves a floating panel, which stays on the screen', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'touch through Chromium');
    test.setTimeout(120_000);
    await openLayout(page, 'tablet');
    await page.getByRole('button', { name: 'Move or hide Sheets' }).tap();
    await page.getByRole('menuitem', { name: 'Float panel' }).tap();
    const panel = page.getByRole('group', { name: 'Sheets', exact: true });
    const grip = panel.getByTestId('float-grip');
    await expect(panel).toBeVisible();
    // Room for a fingertip, beside its buttons too.
    const bar = await box(grip);
    expect(bar.height).toBeGreaterThanOrEqual(44);
    expect((await box(panel.getByRole('button', { name: 'Move or hide Sheets' }))).x - bar.x).toBeGreaterThanOrEqual(44);

    const finger = await Finger.on(page);
    const hold = async () => {
      const b = await box(grip);
      return { x: b.x + 24, y: b.y + b.height / 2 };
    };
    const from = await hold();
    const was = await spot(panel);
    await finger.drag(from, { x: from.x + 200, y: from.y + 300 });
    await expect.poll(() => spot(panel)).toEqual({ x: was.x + 200, y: was.y + 300 });
    expect(await page.evaluate(() => [window.scrollX, window.scrollY, window.visualViewport?.offsetTop])).toEqual([0, 0, 0]);
    await shot(page, 'tablet-panel-moved');

    // Past the corner: it stops at the edge, and comes along again.
    const again = await hold();
    await finger.drag(again, { x: 815, y: 1175 }, () => onScreen(page, panel));
    await onScreen(page, panel);
    const corner = await spot(panel);

    // Turned on its side it is on the screen still, and turned back it is where it was put.
    await page.setViewportSize({ width: 1180, height: 820 });
    await onScreen(page, panel);
    await shot(page, 'tablet-panel-landscape');
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect.poll(() => spot(panel)).toEqual(corner);

    // The keyboard opens over the bottom of the screen (Chromium has none to
    // open here: the visual viewport says so, as it does on a tablet).
    const keyboard = (height: number) =>
      page.evaluate((h) => {
        const vv = window.visualViewport!;
        Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - h });
        vv.dispatchEvent(new Event('resize'));
      }, height);
    await keyboard(500);
    await expect.poll(async () => { const b = await box(panel); return b.y + b.height; }).toBeLessThanOrEqual(680);
    await keyboard(0);
    await expect.poll(() => spot(panel)).toEqual(corner);

    // Kept for the next visit, and its menu still docks it.
    await page.reload();
    await expect(panel).toBeVisible({ timeout: 20000 });
    expect(await spot(panel)).toEqual(corner);
    await panel.getByRole('button', { name: 'Move or hide Sheets' }).tap();
    await page.getByRole('menuitem', { name: 'Dock to right' }).tap();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('[data-panel="layers"]')).toBeVisible();
  });
});

test('with a mouse a floating panel moves as before, also partly off the screen', async ({ page }) => {
  await openLayout(page, 'mouse');
  await page.getByRole('button', { name: 'Move or hide Sheets' }).click();
  await page.getByRole('menuitem', { name: 'Float panel' }).click();
  const panel = page.getByRole('group', { name: 'Sheets', exact: true });
  const b = await box(panel.getByTestId('float-grip'));
  const was = await spot(panel);
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 220, b.y + 100, { steps: 5 });
  await page.mouse.move(b.x + 20 + 1100, b.y + b.height / 2 + 50, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => spot(panel)).toEqual({ x: was.x + 1100, y: was.y + 50 });
  // Let go: it doesn't follow the mouse any more.
  await page.mouse.move(300, 300);
  expect(await spot(panel)).toEqual({ x: was.x + 1100, y: was.y + 50 });
});
