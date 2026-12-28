// How an imported model's picture is drawn (docs/model-import.md, "Stronger
// stud outlines and shading for height"):
//
//   In the editor, a model → both boxes off → tick them, and the preview
//   shows each → saved and placed → still so after a reload → the next model
//   starts with the same choice, off again gives the plain picture → a model
//   the server reads with an older importer: no boxes, and a line that says so.
//
// The model is the tiny library's hill (test-node/fixtures/minilib): studs on
// the left, a block and a slope on the right.

import { createHash } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../../helpers';
import { watch4xx } from '../../quietNetwork';

const HILL = Buffer.from('0 Hill\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 hill.dat\n');

test('stronger stud outlines and shading: seen in the preview, kept with the part, remembered', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const net = watch4xx(page);
  const email = `j-look-${Date.now()}@example.com`;
  await signIn(page, email, 'Hill Builder');
  const created = (await (await page.request.post('/api/layouts', { data: { title: 'Hills' } })).json()) as { id: string };

  const open = async (p: Page) => {
    const chooser = p.waitForEvent('filechooser');
    await p.getByTestId('parts-import-model').click();
    await (await chooser).setFiles({ name: 'Hill.ldr', mimeType: 'application/octet-stream', buffer: HILL });
    const dialog = p.getByRole('dialog', { name: 'Import a model' });
    await expect(dialog.getByTestId('import-size')).toHaveText('8 × 8 studs, 0 connection points', { timeout: 30_000 });
    return dialog;
  };
  /** The preview's picture itself, told apart by its bytes. */
  const picture = (p: Page) =>
    p.evaluate(async () => {
      const href = document.querySelector('[data-testid="import-picture"] image')?.getAttribute('href');
      return href ? [...new Uint8Array(await (await fetch(href)).arrayBuffer())].join() : '';
    });
  const partPictures = async () => {
    const list = (await (await page.request.get('/api/custom-parts')).json()) as { parts: { id: string; displayName: string }[] };
    const out: Record<string, string> = {};
    for (const part of list.parts) out[part.displayName] = createHash('sha256').update(await (await page.request.get(`/api/custom-parts/${part.id}/sprite`)).body()).digest('hex');
    return out;
  };

  net.stage('ticked in the preview');
  await page.goto(`/editor/${created.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 15_000 });
  let dialog = await open(page);
  const outlines = () => dialog.getByRole('checkbox', { name: 'Stronger stud outlines' });
  const shading = () => dialog.getByRole('checkbox', { name: 'Shading for height' });
  await expect(outlines()).not.toBeChecked();
  await expect(shading()).not.toBeChecked();
  const plain = await picture(page);
  await outlines().check();
  await expect.poll(() => picture(page)).not.toBe(plain);
  const ringed = await picture(page);
  await shading().check();
  await expect.poll(() => picture(page)).not.toBe(ringed);
  expect(await picture(page)).not.toBe(plain);
  await expect(dialog.getByTestId('import-size')).toHaveText('8 × 8 studs, 0 connection points');
  await dialog.getByLabel(/Save and place it here/).check();
  await dialog.getByRole('button', { name: 'Save and place it' }).click();
  await expect(dialog.getByTestId('import-summary')).toContainText('Made the custom part “Hill” (8 × 8 studs', { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('piece-count').first()).toHaveText('1 piece');

  net.stage('after a reload: still there, and the choice is remembered');
  await page.reload();
  await expect(page.getByTestId('piece-count').first()).toHaveText('1 piece', { timeout: 15_000 });
  dialog = await open(page);
  await expect(outlines()).toBeChecked();
  await expect(shading()).toBeChecked();
  await expect.poll(() => picture(page)).not.toBe(plain);
  await outlines().uncheck();
  await shading().uncheck();
  await expect.poll(() => picture(page)).toBe(plain);
  await dialog.getByLabel('Save as').fill('Plain hill');
  await dialog.getByRole('button', { name: 'Save as Custom Part' }).click();
  await expect(dialog.getByTestId('import-summary')).toContainText('Plain hill', { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  const saved = await partPictures();
  expect(Object.keys(saved).sort()).toEqual(['Hill', 'Plain hill']);
  expect(saved.Hill).not.toBe(saved['Plain hill']);
  net.expectQuiet();

  // A browser that can't read models itself: the server's importer does (here a
  // stand-in for an older one, without the two).
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  const old = await context.newPage();
  await old.addInitScript(() => {
    Reflect.deleteProperty(window, 'Worker');
    localStorage.setItem('cld.import.look', '{"studOutlines":true,"heightShading":true}');
  });
  await old.goto(`/editor/${created.id}`);
  await expect(old.locator('canvas').first()).toBeVisible({ timeout: 15_000 });
  const chooser = old.waitForEvent('filechooser');
  await old.getByTestId('parts-import-model').click();
  await (await chooser).setFiles({ name: 'Hill.ldr', mimeType: 'application/octet-stream', buffer: HILL });
  const theirs = old.getByRole('dialog', { name: 'Import a model' });
  await expect(theirs.getByTestId('import-preview')).toBeVisible({ timeout: 30_000 });
  await expect(theirs.getByRole('checkbox', { name: 'Stronger stud outlines' })).toHaveCount(0);
  await expect(theirs.getByTestId('import-look-note')).toContainText('aren’t used for this file');
  await theirs.getByTestId('import-cancel').click();
  await context.close();
});
