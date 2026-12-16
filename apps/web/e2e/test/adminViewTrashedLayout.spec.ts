// E2E: a site admin looks at a layout its owner deleted, from Admin › Layouts ›
// Recently deleted, read only. No restore there; the owner still has it in their
// Recently deleted, and Admin › Audit shows the look.

import { test, expect } from '@playwright/test';
import { signIn, adminSection } from '../helpers';
import { makeGlobalAdmin } from '../dbHelpers';

const ts = Date.now();
const ADMIN = `trash-admin-${ts}@example.com`;
const OWNER = `trash-owner-${ts}@example.com`;
const TITLE = `Deleted yard ${ts}`;

test('a site admin looks at a deleted layout read only, and the look is in the audit log', async ({ browser }) => {
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, OWNER, 'Trash Owner');
  const created = await owner.request.post('/api/layouts', { data: { title: TITLE } });
  expect(created.ok()).toBe(true);
  const layoutId = ((await created.json()) as { id: string }).id;
  const gone = await owner.request.delete(`/api/layouts/${layoutId}`);
  expect(gone.ok()).toBe(true);
  const trashId = ((await gone.json()) as { trashId: string }).trashId;

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await signIn(admin, ADMIN, 'Trash Admin');
  makeGlobalAdmin(ADMIN);

  // Admin › Layouts › Recently deleted: the title opens it.
  await admin.goto('/admin');
  await adminSection(admin, 'layouts');
  await admin.getByRole('tab', { name: 'Recently deleted' }).click();
  await expect(admin.getByRole('button', { name: 'Help: Deleted layouts' })).toBeVisible();
  await admin.getByPlaceholder('Search deleted layouts by title…').fill(String(ts));
  await admin.getByRole('link', { name: TITLE }).click();
  await expect(admin).toHaveURL(new RegExp(`/admin/deleted-layouts/${trashId}`));

  // Read only, with its help, and nothing to restore with.
  const panel = admin.getByTestId('admin-trash-view-banner');
  await expect(panel).toContainText('Viewing a deleted layout as site admin');
  await expect(panel).toContainText(OWNER);
  await expect(admin.getByText('Deleted · view only')).toBeVisible();
  await expect(admin.getByRole('button', { name: /restore/i })).toHaveCount(0);

  // The owner still has it waiting in their Recently deleted.
  const mine = (await (await owner.request.get('/api/trash')).json()) as { items: { id: string }[] };
  expect(mine.items.map((i) => i.id)).toContain(trashId);

  // Back to Admin, then Admin › Audit shows the look.
  await admin.getByRole('button', { name: 'Back to Admin' }).click();
  await expect(admin).toHaveURL(/tab=layouts/);
  await admin.goto('/admin?tab=audit');
  await expect(admin.getByText(`A site admin looked at the deleted layout “${TITLE}”`)).toBeVisible();

  await ownerCtx.close();
  await adminCtx.close();
});
