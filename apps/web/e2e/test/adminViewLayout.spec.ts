// E2E: a site admin opens someone else's layout from Admin › Layouts, read only.
// A banner says so, nothing can be edited, the owner sees no one else in the layout,
// and Admin › Audit shows the view.

import { test, expect } from '@playwright/test';
import { signIn, adminSection } from '../helpers';
import { makeGlobalAdmin } from '../dbHelpers';

const ts = Date.now();
const ADMIN = `view-admin-${ts}@example.com`;
const OWNER = `view-owner-${ts}@example.com`;
const TITLE = `Owner's private layout ${ts}`;

test('a site admin looks at someone else’s layout read only, and the view is in the audit log', async ({ browser }) => {
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, OWNER, 'View Owner');
  const created = await owner.request.post('/api/layouts', { data: { title: TITLE } });
  expect(created.ok()).toBe(true);
  const layoutId = ((await created.json()) as { id: string }).id;

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await signIn(admin, ADMIN, 'View Admin');
  makeGlobalAdmin(ADMIN);

  // The owner has the layout open: they must not see the admin arrive.
  await owner.goto(`/editor/${layoutId}`);
  await expect(owner.getByTestId('view-only')).toHaveCount(0);

  // Admin › Layouts: the title opens it.
  await admin.goto('/admin');
  await adminSection(admin, 'layouts');
  await admin.getByPlaceholder('Search by title…').fill(String(ts));
  await admin.getByRole('link', { name: TITLE }).click();
  await expect(admin).toHaveURL(new RegExp(`/editor/${layoutId}`));

  // The banner, with its help; and nothing to edit with.
  const banner = admin.getByTestId('admin-view-banner');
  await expect(banner).toContainText('Viewing as site admin');
  await expect(banner.getByRole('button', { name: 'Help: Viewing as site admin' })).toBeVisible();
  await expect(admin.getByTestId('view-only')).toBeVisible();
  await expect(admin.getByRole('toolbar', { name: 'Edit' })).toHaveCount(0);

  // The server holds it too: a write from the admin is refused.
  const rename = await admin.request.patch(`/api/layouts/${layoutId}`, { data: { title: 'hijacked' } });
  expect([403, 404]).toContain(rename.status());

  // The owner's view shows nobody else here, and the title is unchanged.
  await expect(owner.getByTestId('people-here')).toHaveCount(0);
  const mine = (await (await owner.request.get(`/api/layouts/${layoutId}`)).json()) as { layout: { title: string } };
  expect(mine.layout.title).toBe(TITLE);

  // Admin › Audit shows the view.
  await admin.goto('/admin?tab=audit');
  await expect(admin.getByText(`A site admin opened the layout “${TITLE}”`)).toBeVisible();
  await expect(admin.getByRole('cell', { name: 'admin_layout_view' }).first()).toBeVisible();

  await ownerCtx.close();
  await adminCtx.close();
});
