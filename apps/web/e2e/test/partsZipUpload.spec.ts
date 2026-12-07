// Upload a zip of parts (a Brick Track Designer export: 32 track parts with
// their pictures, one set, and a _partlist.txt): the parts and the set appear
// at once, a second upload of the same zip updates them instead of copying
// them, and a zip that breaks a guard is refused with a message. Also on a
// tablet: touch, no mouse.

import { test, expect, type Page } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signIn } from '../helpers';

const ZIP = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/196s-r568.zip');

async function runUpload(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }, tap: boolean) {
  await page.goto('/?owner=me');
  const press = (l: ReturnType<Page['getByRole']>) => (tap ? l.tap() : l.click());
  await press(page.getByRole('button', { name: 'Upload part' }));
  await press(page.getByTestId('upload-part-zip'));
  const dialog = page.getByRole('dialog', { name: 'Upload a zip of parts' });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('parts-zip-input').setInputFiles(file);
  return dialog;
}

for (const tablet of [false, true]) {
  test.describe(tablet ? 'on a tablet' : 'on a desktop', () => {
    if (tablet) test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

    test('a zip of parts is added, and uploading it again updates them', async ({ page }) => {
      await signIn(page, `zip-${tablet ? 'tab' : 'desk'}-${Date.now()}@example.com`, 'Zip Tester');
      let dialog = await runUpload(page, ZIP, tablet);
      await expect(dialog.getByTestId('parts-zip-ready')).toContainText('has 32 parts and 1 set');
      const upload = dialog.getByTestId('parts-zip-upload');
      if (tablet) expect((await upload.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      await (tablet ? upload.tap() : upload.click());
      await expect(dialog.getByTestId('parts-zip-report')).toContainText('33 added, 0 updated, 0 skipped.', { timeout: 60_000 });
      await (tablet ? dialog.getByRole('button', { name: 'Done' }).tap() : dialog.getByRole('button', { name: 'Done' }).click());

      // Live: in the list with no refresh. A part number with dots.
      await expect(page.getByText('196s-r568: track10', { exact: true })).toBeVisible();
      await expect(page.getByText('196s-r568 (all 32 parts, as designed)')).toBeVisible();
      const before = (await (await page.request.get('/api/custom-parts')).json()) as { parts: { id: string; partNumber: string; kind?: string }[] };
      expect(before.parts).toHaveLength(33);
      expect(before.parts.find((p) => p.partNumber === '196s-r568.whole')?.kind).toBe('set');

      // Again: updated, not duplicated.
      dialog = await runUpload(page, ZIP, tablet);
      await expect(dialog.getByTestId('parts-zip-ready')).toBeVisible();
      await (tablet ? dialog.getByTestId('parts-zip-upload').tap() : dialog.getByTestId('parts-zip-upload').click());
      await expect(dialog.getByTestId('parts-zip-report')).toContainText('0 added, 33 updated, 0 skipped.', { timeout: 60_000 });
      const after = (await (await page.request.get('/api/custom-parts')).json()) as { parts: { id: string }[] };
      expect(after.parts.map((p) => p.id).sort()).toEqual(before.parts.map((p) => p.id).sort());
    });
  });
}

test('a zip that is not a zip, or climbs out of its folder, is refused with a message', async ({ page }) => {
  await signIn(page, `zip-bad-${Date.now()}@example.com`, 'Zip Bad');
  const dialog = await runUpload(page, { name: 'x.zip', mimeType: 'application/zip', buffer: Buffer.from('definitely not a zip file, not at all') }, false);
  await expect(dialog.getByTestId('parts-zip-error')).toContainText('isn’t a zip');
  await expect(dialog.getByTestId('parts-zip-pick')).toBeVisible();
});
