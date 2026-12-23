// Journey — Mo builds in a module and leaves by the logo, by opening a
// file, or by the browser's Back button, before saving. A module isn't saved by itself, so he's asked first;
// it used to drop his work without a word.

import { test, expect } from '@playwright/test';
import { signIn } from '../../helpers';

const ts = Date.now();

test('leaving a module with changes asks first, whichever way out he takes', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, `module-leave-${ts}@example.com`, 'Mo Dule');
  const { id } = (await (await page.request.post('/api/modules', { data: { title: `Depot ${ts}` } })).json()) as { id: string };
  // (From home, inside the app, so Back has a page of it to go to.)
  await page.goto('/');
  await page.locator(`a[href="/modules/${id}"]`).first().click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.getByPlaceholder('Search parts (name or number)').first().fill('narrow gauge track straight 4 x 16');
  await page.locator('[title*="(ts_narrowgauge_straight.8)"]').first().dblclick();
  await expect(page.locator('footer')).toContainText('selected: 1');

  const dialog = page.getByTestId('confirm-dialog');
  const logo = page.getByTestId('editor-header').getByRole('link', { name: 'Home' });
  // The logo: asked; Stay stays, with the part still there.
  await logo.click();
  await expect(dialog).toContainText('Save your module before you leave?');
  await dialog.getByRole('button', { name: 'Stay' }).click();
  await expect(page).toHaveURL(new RegExp(`/modules/${id}`));
  await expect(page.locator('footer')).toContainText('selected: 1');

  // Opening a file from the Map menu would take its place: asked too.
  const layout = (await (await page.request.post('/api/layouts', { data: { title: 'Other yard' } })).json()) as { id: string };
  const bbm = await (await page.request.get(`/api/layouts/${layout.id}/export.bbm`)).body();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open a file…', exact: true }).click();
  await (await chooser).setFiles({ name: 'other.bbm', mimeType: 'application/xml', buffer: bbm });
  await expect(dialog).toContainText('Save your module before you leave?');
  await dialog.getByRole('button', { name: 'Stay' }).click();
  await expect(page).toHaveURL(new RegExp(`/modules/${id}`));

  // Back: asked too, and the module is still there, each time.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => history.back());
    await expect(dialog).toContainText('Save your module before you leave?');
    await dialog.getByRole('button', { name: 'Stay' }).click();
    await expect(page).toHaveURL(new RegExp(`/modules/${id}`));
    await expect(page.locator('footer')).toContainText('selected: 1');
  }

  // Save and leave: where Back was going (home), with the part in the module.
  await page.evaluate(() => history.back());
  await dialog.getByRole('button', { name: 'Save and leave' }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 15000 });
  await page.goto(`/modules/${id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+a');
  await expect(page.locator('footer')).toContainText('selected: 1');
});
