// Journey: a layout's original files are known by their names.
//
// Ann publishes a layout from an older desktop, which sends where its
// module's file and background picture are on her computer. Bea, who works
// on it with her, sees the module's file by name in the Modules panel, and
// the file she downloads has names too.

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signIn } from '../../helpers';

const ts = Date.now();
const BBM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/bbm/tests/fixtures/oracle/sleepers.bbm'), 'utf-8');

test('a layout published by an older desktop shows its original files by name', async ({ browser }) => {
  test.setTimeout(120_000);
  const annCtx = await browser.newContext();
  const beaCtx = await browser.newContext();
  const bea = `j-names-bea-${ts}@example.com`;
  await signIn(annCtx, `j-names-ann-${ts}@example.com`, 'Ann');
  await signIn(beaCtx, bea, 'Bea');
  const part = /<Brick id="([^"]+)"/.exec(BBM)![1]!;
  const sidecar = {
    schemaVersion: 1,
    modules: [{ id: 'm1', name: 'Harbor', members: [part], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], sourceFile: 'C:\\Users\\ann-computer\\Trains\\harbor.bbm' }],
    backgroundImage: { path: '/home/ann-computer/hall.png', opacity: 0.5 },
  };
  const made = await annCtx.request.post('/api/layouts', { data: { title: `Names ${ts}`, bbm: BBM, sidecar: JSON.stringify(sidecar) } });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const { token } = (await (await annCtx.request.post(`/api/layouts/${id}/invites`, { data: { email: bea, role: 'editor' } })).json()) as { token: string };
  expect((await beaCtx.request.post(`/api/invites/${token}`)).ok()).toBe(true);

  const b = await beaCtx.newPage();
  await b.goto(`/editor/${id}`);
  await expect(b.locator('canvas').first()).toBeVisible({ timeout: 15000 });
  await b.getByRole('button', { name: 'Panels', exact: true }).click();
  await b.getByRole('checkbox', { name: 'Modules', exact: true }).check();
  await b.keyboard.press('Escape');
  await expect(b.getByText(/1 part — harbor\.bbm/)).toBeVisible();

  const file = await beaCtx.request.get(`/api/layouts/${id}/export.bbm.bld`);
  expect(file.ok()).toBe(true);
  const text = await file.text();
  expect(text).toContain('harbor.bbm');
  expect(text).toContain('hall.png');
  expect(text).not.toContain('ann-computer');
  await annCtx.close();
  await beaCtx.close();
});
