// Models from an old LEGO Digital Designer (docs/model-import.md, "LDD
// files"): read in the browser like today's.
//
//   In the editor, a model saved by LDD 3 (version 4 of the format) → its
//   preview → saved and placed in the layout → still there after a reload →
//   on Home, the same model as today's LDD and the oldest one save it → the
//   same size, and the oldest is saved too.
//
// The files are written by hand: two 2 × 2 plates, the second beside the
// first by its group's turn and move.

import { test, expect } from '@playwright/test';
import { signIn } from '../../helpers';
import { watch4xx } from '../../quietNetwork';

const V4 =
  '<LXFML versionMajor="4" versionMinor="0" name="Old hut"><Meta><Application name="LEGO Digital Designer" versionMajor="3" versionMinor="0"/></Meta><Scene><Model>' +
  '<Group refID="0" angle="0" ax="0" ay="1" az="0" tx="0" ty="0" tz="0"><Part refID="0" designID="3022" materialID="21" angle="0" ax="0" ay="1" az="0" tx="0" ty="0" tz="0"/></Group>' +
  '<Group refID="1" angle="180" ax="0" ay="1" az="0" tx="3.2" ty="0" tz="1.6"><Part refID="1" designID="3022" materialID="21" angle="180" ax="0" ay="1" az="0" tx="0" ty="0" tz="1.6"/></Group>' +
  '</Model></Scene></LXFML>';
const V21 =
  '<LXFML majorVersion="2" minorVersion="1"><Models><Model angle="0" ax="0" ay="0" az="1" x="0" y="0" z="0"><Brick brickID="3022" materialID="21" x="0" y="0" z="0"/>' +
  '<Group angle="180" ax="0" ay="1" az="0" x="3.2" y="0" z="1.6"><Brick brickID="3022" materialID="21" angle="180" ax="0" ay="1" az="0" x="0" y="0" z="1.6"/></Group></Model></Models></LXFML>';
const bone = (x: number) => `<Brick designID="3022"><Part designID="3022" materials="21"><Bone transformation="1,0,0,0,1,0,0,0,1,${x},0,0"/></Part></Brick>`;
const V5 = `<LXFML versionMajor="5" versionMinor="0" name="New hut"><Bricks>${bone(0)}${bone(3.2)}</Bricks></LXFML>`;

test('a model from an old LEGO Digital Designer: imported, placed in a layout and kept', async ({ page }) => {
  test.setTimeout(120_000);
  const net = watch4xx(page);
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/imports') uploads.push(r.url());
  });
  await signIn(page, `j-old-ldd-${Date.now()}@example.com`, 'Old Builder');
  const created = (await (await page.request.post('/api/layouts', { data: { title: 'Old models' } })).json()) as { id: string };
  const dialog = page.getByRole('dialog', { name: 'Import a model' });
  const file = (name: string, text: string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
  const size = '6 × 2 studs, 0 connection points';

  net.stage('in the editor: saved and placed');
  await page.goto(`/editor/${created.id}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 15_000 });
  let chooser = page.waitForEvent('filechooser');
  await page.getByTestId('parts-import-model').click();
  await (await chooser).setFiles(file('Old hut.lxfml', V4));
  await expect(dialog.getByTestId('import-size')).toHaveText(size, { timeout: 30_000 });
  await expect(dialog).toContainText('Preview: LDD import');
  await expect(dialog.getByTestId('import-error')).toHaveCount(0);
  await dialog.getByLabel(/Save and place it here/).check();
  await dialog.getByRole('button', { name: 'Save and place it' }).click();
  await expect(dialog.getByTestId('import-summary')).toContainText('Made the custom part “Old hut” (6 × 2 studs, 0 connection points)', { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('piece-count').first()).toHaveText('1 piece');

  net.stage('after a reload');
  await page.reload();
  await expect(page.getByTestId('piece-count').first()).toHaveText('1 piece', { timeout: 15_000 });

  net.stage('on Home: the same from every version');
  await page.goto('/');
  for (const [name, text] of [['New hut.lxfml', V5], ['Oldest hut.lxfml', V21]] as const) {
    chooser = page.waitForEvent('filechooser');
    await page.locator('#parts').getByRole('button', { name: 'Import from a model file (LDraw, Studio, LDD)' }).click();
    await (await chooser).setFiles(file(name, text));
    await expect(dialog.getByTestId('import-size')).toHaveText(size, { timeout: 30_000 });
    if (text === V5) {
      await dialog.getByTestId('import-cancel').click();
    } else {
      await dialog.getByRole('button', { name: 'Save as Custom Part' }).click();
      await expect(dialog.getByTestId('import-summary')).toContainText('Made the custom part “Oldest hut” (6 × 2 studs', { timeout: 30_000 });
      await dialog.getByRole('button', { name: 'Done' }).click();
    }
    await expect(dialog).toHaveCount(0);
  }
  await expect(page.locator('#parts').getByText('Oldest hut')).toBeVisible({ timeout: 15_000 });

  expect(uploads).toEqual([]);
  net.expectQuiet();
});
