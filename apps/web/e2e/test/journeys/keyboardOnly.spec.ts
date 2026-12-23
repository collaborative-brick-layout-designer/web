// Journey — Kay uses the site with the keyboard only, in the dark theme on a
// computer set to light. She reaches her account through the header's Menu,
// deletes layouts and carries on from where she was, moves a panel, and uses
// the map's right-click menu on a module near the bottom of the window.

import { test, expect, type Page } from '@playwright/test';
import { axeProblems } from '../../a11y';
import { makeModule, signIn } from '../../helpers';

const ts = Date.now();
test.use({ colorScheme: 'light', viewport: { width: 1280, height: 720 } });

const focused = (page: Page) => page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim());
/** Press ↓ until the focus is on `name`. */
async function downTo(page: Page, name: string | RegExp): Promise<void> {
  const there = async () => {
    const f = await focused(page);
    return typeof name === 'string' ? f.startsWith(name) : name.test(f);
  };
  for (let i = 0; i < 40 && !(await there()); i++) await page.keyboard.press('ArrowDown');
  expect(await there(), `the focus is on “${await focused(page)}”`).toBe(true);
}

test('the header’s menu, and deleting from a list', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `kb-home-${ts}@example.com`, 'Kay Board');
  for (const title of ['Alpha yard', 'Beta yard']) expect((await page.request.post('/api/layouts', { data: { title } })).ok()).toBe(true);

  await page.goto('/');
  await expect(page.getByText('Alpha yard')).toBeVisible();

  // Menu › Account (folded) › Profile and name, without a mouse.
  const menuButton = page.getByRole('banner').getByRole('button', { name: /^Menu/ });
  await menuButton.focus();
  await page.keyboard.press('ArrowDown');
  await downTo(page, 'Account');
  await page.keyboard.press('Enter');
  await downTo(page, 'Profile and name');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/profile#name$/);
  await page.goBack();

  // Delete, change her mind: back on the row's ⋯ button.
  const more = page.getByRole('button', { name: 'More for Beta yard' });
  const askDelete = async () => {
    await more.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await expect.poll(() => focused(page)).toBe('Delete');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  };
  await askDelete();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();

  // Delete it: the focus is on the row that's left, not lost.
  await askDelete();
  const d = page.getByTestId('confirm-dialog');
  if (await d.locator('input').count()) await d.locator('input').fill('Beta yard');
  await d.getByRole('button', { name: 'Delete' }).press('Enter');
  await expect(page.getByTestId('toast')).toContainText('Deleted “Beta yard”');
  await expect(more).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('li')?.textContent ?? '')).toContain('Alpha yard');
});

test('a panel’s menu, the Sheets panel and the map’s menu in the editor, in the dark theme', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `kb-editor-${ts}@example.com`, 'Kay Board');
  expect((await page.request.put('/api/me/preferences', { data: { prefs: { theme: 'dark' } } })).ok()).toBe(true);
  const { id } = (await (await page.request.post('/api/layouts', { data: { title: 'Dark yard' } })).json()) as { id: string };
  await page.goto(`/editor/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // The app's theme decides, not the computer's: a route that can't be followed reads on the dark panel.
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Trains', exact: true }).check();
  await page.keyboard.press('Escape');
  const color = await page.evaluate(() => {
    const p = document.createElement('p');
    p.className = 'text-red-700 dark:text-red-300';
    document.body.append(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  });
  const lightness = await page.evaluate((c) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return (r! + g! + b!) / 3;
  }, color);
  expect(lightness).toBeGreaterThan(150);
  expect(await axeProblems(page)).toEqual([]);
  // The panels with lists to pick from.
  for (const name of ['Parts list', 'Module library', 'Venue library']) {
    const toggle = async () => {
      await page.getByRole('button', { name: 'Panels', exact: true }).click();
      await page.getByRole('checkbox', { name, exact: true }).click();
      await page.keyboard.press('Escape');
    };
    await toggle();
    await page.waitForTimeout(500);
    expect(await axeProblems(page), name).toEqual([]);
    await toggle();
  }

  // The Sheets panel's ⋯: opens with the focus in it, Escape closes it.
  const panelMenu = page.getByRole('button', { name: 'Move or hide Sheets' });
  await panelMenu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: /^(Move to|Float)/ }).first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(panelMenu).toBeFocused();

  // A module on the map: its right-click menu is long, and all of it is in the window.
  await page.getByPlaceholder('Search parts (name or number)').first().fill('narrow gauge track straight 4 x 16');
  await page.locator('[title*="(ts_narrowgauge_straight.8)"]').first().dblclick();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+a');
  await makeModule(page, 'Depot');
  const map = (await page.locator('.konvajs-content').first().boundingBox())!;
  await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Map menu' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Edit module' })).toBeFocused();
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(720);
  // Its last entry can be reached, with the keyboard too; Escape closes only the menu.
  await page.keyboard.press('End');
  await expect.poll(() => focused(page)).toMatch(/^(Undo|Redo)$/);
  await expect(menu.getByRole('menuitem', { name: 'Undo' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('footer')).toContainText('selected: 1');
});
