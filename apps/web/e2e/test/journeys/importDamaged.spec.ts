// Damaged and very heavy models, read in the browser (docs/model-import.md,
// "Limits"): what a person sees, that nothing hangs, and that the next
// import works.
//
//   A model whose submodels only place each other → a message, at once, and
//   nothing sent to the server → an LDD model in a version nobody knows
//   → which one, and what to do → a part that uses itself → drawn once →
//   a model with far too much on one spot → drawn with less detail, says
//   so, and is saved → one that takes long to draw → Cancel ends it.

import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../../helpers';
import { watch4xx } from '../../quietNetwork';

const at = (file: string, color: string | number = 16) => `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 ${file}\n`;
/** 28 submodels, each placing the next one twice: a quarter of a billion places, and nothing in them. */
const ENDLESS =
  '0 FILE main.ldr\n' +
  at('m0.ldr') +
  Array.from({ length: 28 }, (_, i) => `0 FILE m${i}.ldr\n${at(`m${i + 1}.ldr`)}${at(`m${i + 1}.ldr`)}`).join('') +
  '0 FILE m28.ldr\n0 nothing\n';
/** LXFML version 1: LDD itself no longer opens it (written by hand). */
const OLD_LDD =
  '<LXFML versionMajor="1" versionMinor="0" name="Old hut"><Scene><Model><Group>' +
  '<Part designID="3001" materialID="21" angle="0" ax="0" ay="1" az="0" tx="0" ty="0" tz="0"/>' +
  '</Group></Model></Scene></LXFML>';
const PLATE = '4 4 0 0 0 600 0 0 600 0 600 0 0 600\n';
// Slivers with no width, from corner to corner of a 30 × 30 stud plate: each
// counts as much as the whole plate, and none takes time to paint. A
// thousand are more than a picture with every detail may have.
const CROWDED = `0 Crowded plate\n${PLATE}${'3 4 0 0 0 300 0 300 600 0 600\n'.repeat(1000)}`;
// As many real plates as are still drawn: billions of samples.
const SLOW = `0 Slow plates\n${Array.from({ length: 2000 }, (_, i) => PLATE.replace('4 4 0 0 0 600 0 0 600 0 600 0 0 600', `4 4 0 ${-i} 0 600 ${-i} 0 600 ${-i} 600 0 ${-i} 600`)).join('')}`;

test('damaged and very heavy models: a clear message or a simpler picture, and the page goes on', async ({ page }) => {
  test.setTimeout(180_000);
  const net = watch4xx(page);
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/imports') uploads.push(r.url());
  });
  await signIn(page, `j-damaged-${Date.now()}@example.com`, 'Model Mender');
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Import a model' });
  const pick = async (name: string, text: string) => {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#parts').getByRole('button', { name: 'Import from a model file (LDraw, Studio, LDD)' }).click();
    await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
  };
  const cancel = async (p: Page = page) => {
    await p.getByTestId('import-cancel').click();
    await expect(dialog).toHaveCount(0);
  };

  net.stage('submodels that only place each other');
  await pick('Endless.mpd', ENDLESS);
  await expect(dialog.getByTestId('import-error')).toContainText('Could not read Endless.mpd: The model is too big, or its submodels are nested too deeply.', { timeout: 30_000 });
  await cancel();

  net.stage('an LDD model in a version that can’t be read');
  await pick('Old hut.lxfml', OLD_LDD);
  await expect(dialog.getByTestId('import-error')).toContainText(
    "Could not read Old hut.lxfml: This model is in version 1 of LEGO Digital Designer's format, which can't be read here (versions 2 to 5 can). " +
      'If LEGO Digital Designer 4.3 opens it, save it again there and import that file.',
    { timeout: 30_000 },
  );
  await cancel();

  net.stage('a part that uses itself');
  await pick('Loop.ldr', at('box2.dat', '0x2FF8000') + at('loop.dat'));
  await expect(dialog.getByTestId('import-size')).toHaveText('2 × 2 studs, 0 connection points', { timeout: 30_000 });
  await expect(dialog.getByTestId('import-warnings')).toContainText('loop.dat');
  await cancel();

  net.stage('too much on one spot');
  await pick('Crowded.ldr', CROWDED);
  await expect(dialog.getByTestId('import-size')).toHaveText('30 × 30 studs, 0 connection points', { timeout: 60_000 });
  await expect(dialog.getByTestId('import-warnings')).toContainText('There is so much in this model that its picture is less detailed.');
  await dialog.getByRole('button', { name: 'Save as Custom Part' }).click();
  await expect(dialog.getByTestId('import-summary')).toContainText('Made the custom part “Crowded plate” (30 × 30 studs', { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('#parts').getByText('Crowded plate')).toBeVisible({ timeout: 15_000 });

  net.stage('Cancel while it draws');
  await pick('Slow.ldr', SLOW);
  await expect(dialog.getByTestId('import-reading-here')).toContainText('Drawing…', { timeout: 30_000 });
  await cancel();
  await pick('After.ldr', at('box2.dat', 4));
  await expect(dialog.getByTestId('import-size')).toHaveText('2 × 2 studs, 0 connection points', { timeout: 30_000 });
  await cancel();

  expect(uploads).toEqual([]);
  net.expectQuiet();
});
