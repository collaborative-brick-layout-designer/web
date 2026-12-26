// HD pictures, end to end: the site admin installs a pack from a zip,
// someone turns it on in Settings, and the map they have open shows the
// sharper pictures at once, in their other tab too. Nobody else sees a
// change, and the layout's .bbm is the same to the byte. A visitor of a
// public layout has the switch as well, kept in their browser. The pack goes
// and comes back: so do the pictures, for the people who chose them.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';
import { makeGlobalAdmin } from '../../dbHelpers';
import { adminSection, confirmInDialog, partPicturesReady, signIn } from '../../helpers';

const ts = Date.now();
const here = dirname(fileURLToPath(import.meta.url));
const BBM = readFileSync(join(here, '../../../../../packages/bbm/tests/fixtures/fordyce-2026.bbm'), 'utf-8');
const KEY = '2865.8'; // the straight track, 440 of them
const GREEN = [0, 200, 0] as const;

/** A PNG of one color. */
function png(w: number, h: number, [r, g, b]: readonly number[]): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r!, g!, b!])))]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

/** A zip of stored entries, with its directory. */
function zip(files: [string, Buffer][]): Buffer {
  const local: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt32LE(crc32(data), 14);
    l.writeUInt32LE(data.length, 18);
    l.writeUInt32LE(data.length, 22);
    l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    local.push(l, n, data);
    dir.push(c, n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(d.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, d, end]);
}

/** A pack that draws the straight track in one color, made from the picture this server has. */
async function trackPack(page: Page): Promise<Buffer> {
  const { parts } = (await (await page.request.get('/api/parts/catalog')).json()) as { parts: { key: string; spritePath: string; spriteSize: { w: number; h: number } }[] };
  const part = parts.find((p) => p.key === KEY)!;
  const own = await (await page.request.get(`/parts/${part.spritePath}`)).body();
  const info = {
    format: 1,
    kind: 'hd-pictures',
    id: 'hd-track',
    name: 'Track HD',
    parent: 'Track',
    version: '1.0',
    credits: [{ author: 'Ann Author', license: 'CC BY 4.0', source: 'https://example.com/ann', changes: 'Drawn from above' }],
    pictures: { [KEY]: { credits: [0], of: createHash('sha256').update(own).digest('hex') } },
  };
  return zip([
    ['pack.json', Buffer.from(JSON.stringify(info))],
    [`${KEY}.png`, png(part.spriteSize.w * 4, part.spriteSize.h * 4, GREEN)],
  ]);
}

/**
 * How many of the map's pixels are the pack's color. It is mixed with what's
 * under the track, whose sheet is a little see-through; without the pack the
 * layout has no such green at all.
 */
const green = (page: Page) =>
  page.evaluate(() => {
    let n = 0;
    for (const c of document.querySelectorAll<HTMLCanvasElement>('.konvajs-content canvas')) {
      if (!c.width || !c.height) continue;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 90 && d[i + 1]! > 150 && d[i + 2]! < 110 && d[i + 3]! > 200) n++;
    }
    return n;
  });
const showsHd = (page: Page) => expect.poll(() => green(page), { timeout: 20000 }).toBeGreaterThan(500);
const showsOwn = (page: Page) => expect.poll(() => green(page), { timeout: 20000 }).toBeLessThan(50);

async function installPack(admin: Page, pack: Buffer): Promise<void> {
  await admin.goto('/admin');
  await adminSection(admin, 'libraries');
  await admin.getByTestId('libraries-advanced').getByText('Advanced', { exact: true }).click();
  await admin.getByRole('button', { name: 'Upload a zip' }).click();
  await admin.getByLabel('Pack name').fill('Track HD');
  await admin.getByLabel('Zip file').setInputFiles({ name: 'hd-track-1.0.zip', mimeType: 'application/zip', buffer: pack });
  await admin.getByRole('button', { name: 'Install', exact: true }).click();
  await expect(admin.getByText('Track HD is installed.')).toBeVisible();
  await expect(admin.getByTestId('admin-hd-hd-track')).toContainText('1 picture for the Track parts');
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings' }).first().click();
}
const theSwitch = (page: Page) => page.getByRole('switch', { name: 'Show Track HD' });

test('an HD pack: installed, turned on by one person, the open map shows it, the .bbm stays the same', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const ADMIN = `hd-admin-${ts}@example.com`;
  await signIn(page, ADMIN, 'HD Admin');
  makeGlobalAdmin(ADMIN);
  await page.request.delete('/api/admin/hd-packs/hd-track');
  const pack = await trackPack(page);

  // Someone with a layout open, twice.
  const mine = await browser.newContext();
  const user = await mine.newPage();
  await signIn(user, `hd-user-${ts}@example.com`, 'HD User');
  const made = await user.request.post('/api/layouts', { data: { title: `HD ${ts}`, bbm: BBM } });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const { token } = (await (await user.request.post(`/api/layouts/${id}/public-share`)).json()) as { token: string };
  const bbm = async () => (await user.request.get(`/api/layouts/${id}/export.bbm`)).body();
  await user.goto(`/editor/${id}`);
  await partPicturesReady(user);
  const other = await mine.newPage();
  await other.goto(`/editor/${id}`);
  await partPicturesReady(other);
  const visitors = await browser.newContext();
  const visitor = await visitors.newPage();
  await visitor.goto(`/p/${token}`);
  await expect(visitor.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  const before = await bbm();

  // No pack: no trace of it.
  await openSettings(user);
  await expect(user.getByRole('heading', { name: 'Light or dark' })).toBeVisible();
  await expect(user.getByText('HD pictures')).toHaveCount(0);

  try {
    await installPack(page, pack);
    // It's in the Settings already open, off, and the map is as it was.
    await expect(theSwitch(user)).toHaveAttribute('aria-checked', 'false', { timeout: 15000 });
    expect(await green(user)).toBeLessThan(50);
    if (process.env.HD_SHOTS) {
      await user.locator('#hd-pictures').scrollIntoViewIfNeeded();
      await user.screenshot({ path: `${process.env.HD_SHOTS}/web-settings.png` });
      await page.getByTestId('admin-hd-packs').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.HD_SHOTS}/web-admin.png` });
    }
    // Who made the pictures.
    await user.getByRole('button', { name: 'Who made Track HD' }).click();
    const credits = user.getByRole('dialog', { name: 'Who made Track HD' });
    await expect(credits).toContainText('Ann Author');
    await expect(credits).toContainText('License: CC BY 4.0');
    await expect(credits).toContainText('Changes: Drawn from above');
    if (process.env.HD_SHOTS) await user.screenshot({ path: `${process.env.HD_SHOTS}/web-credits.png` });
    await credits.getByRole('button', { name: 'Close' }).click();

    await theSwitch(user).click();
    await showsHd(user);
    await showsHd(other); // the other tab, without a refresh
    await user.keyboard.press('Escape');
    if (process.env.HD_SHOTS) await user.screenshot({ path: `${process.env.HD_SHOTS}/web-map.png` });
    // A picture to share has it too.
    await user.getByRole('button', { name: 'Share picture' }).or(user.getByRole('menuitem', { name: /Share a picture/ })).first().click();
    const preview = user.getByRole('dialog').locator('img').first();
    await expect(preview).toBeVisible({ timeout: 20000 });
    await expect
      .poll(() =>
        preview.evaluate((el) => {
          const img = el as HTMLImageElement;
          if (!img.naturalWidth) return 0;
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const x = c.getContext('2d')!;
          x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i]! < 90 && d[i + 1]! > 150 && d[i + 2]! < 110) n++;
          return n;
        }), { timeout: 20000 })
      .toBeGreaterThan(200);
    await user.keyboard.press('Escape');

    // Only for them, and nothing in the layout.
    expect(await green(visitor)).toBeLessThan(50);
    expect((await bbm()).equals(before)).toBe(true);

    // The visitor's own switch, kept in this browser. (It came with the
    // pack; a page opened before asks again when it's opened next.)
    await visitor.reload();
    await visitor.getByRole('button', { name: 'HD pictures' }).click();
    await expect(theSwitch(visitor)).toHaveAttribute('aria-checked', 'false');
    await theSwitch(visitor).click();
    await showsHd(visitor);
    if (process.env.HD_SHOTS) await visitor.screenshot({ path: `${process.env.HD_SHOTS}/web-visitor.png` });
    await visitor.getByRole('dialog', { name: 'HD pictures' }).getByRole('button', { name: 'Close' }).click();
    await visitor.reload();
    await showsHd(visitor);

    // The admin takes the pack away: the usual pictures, everywhere, at once.
    await page.getByRole('button', { name: 'Remove Track HD' }).click();
    await confirmInDialog(page);
    await showsOwn(user);
    await showsOwn(other);
    // Back again: on for those who had it on.
    await installPack(page, pack);
    await showsHd(user);
    expect((await bbm()).equals(before)).toBe(true);
  } finally {
    await page.request.delete('/api/admin/hd-packs/hd-track');
    await mine.close();
    await visitors.close();
  }
});

// Not a check: HD_BENCH=<folder with the packs of make_packs.py> prints what a
// big layout costs with and without them.
test('memory and drawing on a big layout', async ({ page }) => {
  const dir = process.env.HD_BENCH;
  test.skip(!dir, 'HD_BENCH not set');
  test.setTimeout(400_000);
  const ADMIN = `hd-bench-${ts}@example.com`;
  await signIn(page, ADMIN, 'HD Bench');
  makeGlobalAdmin(ADMIN);
  const list = JSON.parse(readFileSync(join(dir!, 'hd-packs.json'), 'utf-8')) as { packs: { id: string; file: string }[] };
  for (const p of list.packs) {
    const install = () => page.request.post('/api/admin/part-libraries', { data: { name: p.id, slug: p.id, zipBase64: readFileSync(join(dir!, p.file)).toString('base64') } });
    let res = await install();
    if (res.status() === 429) {
      await page.waitForTimeout(61_000); // ten a minute
      res = await install();
    }
    expect(res.status(), `${p.id}: ${await res.text()}`).toBe(201);
  }
  // Four copies of the layout, below each other: 3,760 parts.
  const layers = BBM.replace(/<Brick [^]*<\/Brick>/, '');
  expect(layers.length).toBeLessThan(BBM.length);
  let copy = 0;
  const big = BBM.replace(/<Bricks>([^]*?)<\/Bricks>/g, (_all, bricks: string) => {
    let out = bricks;
    for (let i = 1; i < 4; i++) {
      copy++;
      out += bricks
        .replace(/id="(\d+)"/g, (_m, n: string) => `id="${n}${copy}"`)
        .replace(/<LinkedTo>\d+<\/LinkedTo>/g, '<LinkedTo />')
        .replace(/<Y>(-?[\d.]+)<\/Y>/g, (_m, y: string) => `<Y>${Number(y) + 700 * i}</Y>`);
    }
    return `<Bricks>${out}</Bricks>`;
  });
  const res = await page.request.post('/api/layouts', { data: { title: 'HD bench', bbm: big } });
  const { id } = (await res.json()) as { id: string };
  const cdp = await page.context().newCDPSession(page);
  for (const on of [false, true]) {
    await page.request.put('/api/me/preferences', { data: { prefs: { hdPacks: on ? list.packs.map((p) => p.id) : [] } } });
    const t0 = Date.now();
    await page.goto(`/editor/${id}`);
    await partPicturesReady(page, 120_000);
    await page.waitForLoadState('networkidle');
    const ready = Date.now() - t0;
    await page.waitForTimeout(2000);
    const out: string[] = [];
    for (const zoom of ['fit', 100, 200, 400] as const) {
      const ms = await page.evaluate(async (z) => {
        const K = (window as unknown as { Konva: { stages: { scale(s?: object): { x: number }; position(p?: object): { x: number; y: number }; find(f: (n: { name(): string }) => boolean): { x(): number; y(): number }[]; width(): number; height(): number; getLayers(): { draw(): void }[]; batchDraw(): void }[] } }).Konva;
        const stage = K.stages.reduce((a, b) => (a.width() * a.height() > b.width() * b.height() ? a : b));
        const was = stage.scale().x;
        const s = z === 'fit' ? was : z / 100;
        stage.scale({ x: s, y: s });
        // Up close: on a table full of track, not on an empty place.
        const at = stage.position();
        const part = stage.find((n: { name(): string }) => /^brick-/.test(n.name()))[600]!;
        if (z !== 'fit') stage.position({ x: stage.width() / 2 - part.x() * s, y: stage.height() / 2 - part.y() * s });
        const times: number[] = [];
        for (let i = 0; i < 6; i++) {
          const t = performance.now();
          for (const l of stage.getLayers()) l.draw();
          // Waits for the canvas to be done.
          (document.querySelector('.konvajs-content canvas') as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1);
          times.push(performance.now() - t);
          await new Promise((r) => requestAnimationFrame(r));
        }
        stage.scale({ x: was, y: was });
        stage.position(at);
        stage.batchDraw();
        return Math.min(...times.slice(1));
      }, zoom);
      out.push(`${zoom}: ${ms.toFixed(1)} ms`);
    }
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
    const mhz = Math.max(...[...readFileSync('/proc/cpuinfo', 'utf-8').matchAll(/MHz\s*:\s*([\d.]+)/g)].map((m) => Number(m[1])));
    console.log(`${mhz.toFixed(0)} MHz, HD ${on ? 'on ' : 'off'}: ready in ${ready} ms, ${out.join(', ')}, JS heap ${(usedSize / 1e6).toFixed(0)} MB`);
    if (on && process.env.HD_SHOTS) await page.screenshot({ path: `${process.env.HD_SHOTS}/web-real-hd.png` });
    if (!on && process.env.HD_SHOTS) await page.screenshot({ path: `${process.env.HD_SHOTS}/web-real-own.png` });
  }
  for (const p of list.packs) await page.request.delete(`/api/admin/hd-packs/${p.id}`);
});
