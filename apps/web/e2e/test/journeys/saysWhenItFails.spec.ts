// Journey — Wes is at a show with bad Wi-Fi. Home says his layouts couldn't
// be loaded (not that he has none), and a delete that didn't get through is
// said, and works the second time.

import { test, expect } from '@playwright/test';
import { signIn } from '../../helpers';

const ts = Date.now();

test('lists that can’t be loaded and a delete that fails are said, and can be tried again', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, `bad-wifi-${ts}@example.com`, 'Wes Wifi');
  expect((await page.request.post('/api/layouts', { data: { title: 'Alpha yard' } })).ok()).toBe(true);

  await page.route('**/api/layouts', (r) => r.abort());
  await page.goto('/');
  const failed = page.getByTestId('load-failed');
  await expect(failed).toContainText('Your layouts couldn’t be loaded');
  await expect(page.getByText(/no layouts yet/)).toHaveCount(0);
  await page.unroute('**/api/layouts');
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Alpha yard')).toBeVisible();

  const deleteIt = async () => {
    await page.getByRole('button', { name: 'More for Alpha yard' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const d = page.getByTestId('confirm-dialog');
    if (await d.locator('input').count()) await d.locator('input').fill('Alpha yard');
    await d.getByRole('button', { name: 'Delete' }).click();
  };
  await page.route('**/api/layouts/*', (r) => (r.request().method() === 'DELETE' ? r.abort() : r.fallback()));
  await deleteIt();
  await expect(page.getByTestId('toast')).toContainText('Couldn’t delete the layout');
  await expect(page.getByText('Alpha yard').first()).toBeVisible();
  await page.unroute('**/api/layouts/*');
  await deleteIt();
  await expect(page.getByTestId('toast')).toContainText('Deleted “Alpha yard”');
});
