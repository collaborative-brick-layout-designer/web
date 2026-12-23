// Journey: notifications that are over, and links that open the right page.
//
// Bea asks to join Ann's club while Ann, not having seen it, invites her.
// Ann lets her in from the bell; the invite is gone from Bea's Home and her
// bell. Ann asks for a copy of the club's data; "it's ready" in the bell
// opens the page with the download, and once she has it nothing waits.

import { test, expect } from '@playwright/test';
import { signIn } from '../../helpers';

const ts = Date.now();

test('an invite answered another way stops waiting, and a club’s download is one click from the bell', async ({ browser }) => {
  test.setTimeout(120_000);
  const annCtx = await browser.newContext();
  const beaCtx = await browser.newContext();
  const bea = `j-over-bea-${ts}@example.com`;
  await signIn(annCtx, `j-over-ann-${ts}@example.com`, 'Ann Over');
  await signIn(beaCtx, bea, 'Bea Over');
  const a = await annCtx.newPage();
  const b = await beaCtx.newPage();
  await a.goto('/');
  const club = (await (await a.request.post('/api/orgs', { data: { name: `Over Club ${ts}` } })).json()) as { slug: string };
  expect((await a.request.patch(`/api/orgs/${club.slug}`, { data: { joinPolicy: 'request', listed: true } })).ok()).toBe(true);
  expect((await b.request.post(`/api/orgs/${club.slug}/join`, { data: {} })).ok()).toBe(true);
  expect((await a.request.post(`/api/orgs/${club.slug}/invites`, { data: { email: bea, role: 'member' } })).ok()).toBe(true);
  await b.goto('/');
  await expect(b.getByTestId('my-invites')).toBeVisible();

  await a.getByTestId('notification-bell').click();
  await a.getByTestId('notification-panel').getByRole('button', { name: 'Let them in' }).click();
  // Without a refresh.
  await expect(b.getByTestId('my-invites')).toHaveCount(0);
  await b.getByTestId('notification-bell').click();
  const invite = b.locator('[data-testid=notification-item][data-type="club.invite"]');
  await expect(invite.getByRole('button', { name: 'Accept' })).toHaveCount(0);
  await invite.getByRole('link').click();
  await expect(b).toHaveURL(new RegExp(`/orgs/${club.slug}$`));

  expect((await a.request.post(`/api/orgs/${club.slug}/exports`)).ok()).toBe(true);
  const ready = a.locator('[data-testid=notification-item][data-type="account.export_ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await ready.getByRole('link').click();
  await expect(a).toHaveURL(/tab=settings#club-data$/);
  const got = a.waitForEvent('download');
  await a.getByTestId('export-row').getByRole('link', { name: 'Download' }).click();
  expect((await got).suggestedFilename()).toMatch(/\.zip$/);
  await a.getByTestId('notification-bell').click();
  await expect(ready).toHaveAttribute('data-read', 'yes');
  await expect(a.getByTestId('notification-badge')).toHaveCount(0);
  await annCtx.close();
  await beaCtx.close();
});
