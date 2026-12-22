// Journey: a builder shares a layout's public link, and someone who isn't
// signed in sees it drawn: its parts, the grid, module names, labels, the
// venue with its notes, and its saved views to pick from.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../../helpers';

const BBM = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/bbm/tests/fixtures/tight-corner.bbm'), 'utf-8');
const ts = Date.now();
const SIDECAR = JSON.stringify({
  schemaVersion: 1,
  bbmHashSha256: '',
  anchoredLabels: [{ id: 'l1', text: 'Harbor', font: { family: 'Arial', size: 40, style: 'Bold' }, color: { known: true, argb: 0, name: 'Red' }, kind: 1, targetId: '1372', offset: { x: 0, y: 0 }, rot: 0, minZoom: 0 }],
  modules: [{ id: 'm1', name: 'Station', members: ['1372'], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    { id: 'm2', name: 'Bridge', members: ['1339'], transform: [1, 0, 0, 0, 1, 0, 0, 0, 1], libraryModuleId: '11111111-2222-4333-8444-555555555555', shared: { by: 'Cara' } }],
  venue: { name: 'Hall', enabled: true, minWalkwayStuds: 30, bounds: { x: -100, y: -100, w: 600, h: 600 }, edges: [{ kind: 0, doorWidthStuds: 0, label: 'North wall', poly: [{ x: -100, y: -100 }, { x: 500, y: -100 }] }], obstacles: [], notes: [{ x: 10, y: 10, text: 'Load in here' }] },
  views: [{ id: 'v1', name: 'The yard', fit: true, rect: null, sheets: null, grid: false, labels: false }],
});

/** What the map draws: how many pictures of parts, and its words. */
function drawn(page: Page): Promise<{ images: number; words: string }> {
  return page.evaluate(() => {
    type N = { getClassName: () => string; text?: () => string };
    const st = (window as unknown as { Konva?: { stages: { find: (f: (n: N) => boolean) => N[] }[] } }).Konva?.stages[0];
    if (!st) return { images: 0, words: '' };
    return { images: st.find((n) => n.getClassName() === 'Image').length, words: st.find((n) => n.getClassName() === 'Text').map((n) => n.text!()).join('\n') };
  });
}

test('a shared link draws the layout for someone who isn’t signed in', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, `j-public-${ts}@example.com`, 'Bea Builder');
  const made = await page.request.post('/api/layouts', { data: { title: `Harbor ${ts}`, bbm: BBM, sidecar: SIDECAR } });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const { token } = (await (await page.request.post(`/api/layouts/${id}/public-share`, { data: {} })).json()) as { token: string };

  const ctx = await browser.newContext();
  const visitor = await ctx.newPage();
  await visitor.goto(`/p/${token}`);
  await expect(visitor.getByText(`Harbor ${ts}`)).toBeVisible({ timeout: 20_000 });
  await expect(visitor.locator('canvas').first()).toBeVisible();
  await expect.poll(async () => (await drawn(visitor)).images, { timeout: 30_000 }).toBeGreaterThan(20);
  const { words } = await drawn(visitor);
  expect(words).toContain('Harbor');
  expect(words).toContain('Station');
  // A shared module's badge, and the note written on the venue.
  expect(words).toContain('🔗 Cara');
  expect(words).toContain('Load in here');
  // A saved view without labels.
  await visitor.getByLabel('Saved view').selectOption({ label: 'The yard' });
  await expect.poll(async () => (await drawn(visitor)).words).not.toContain('Harbor');
  await ctx.close();
});
