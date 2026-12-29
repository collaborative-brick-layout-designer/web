// HD packs on the server: an admin installs one from a zip or the list, only
// parts whose own picture it was drawn from get one, the pictures can be
// kept by browsers, and a pack goes with its parts. A bad zip leaves nothing.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachUser } from '../../auth/cookie.js';
import { env } from '../../env.js';
import { downloadHdPack, listedHdPacks, setHdPacksAddress } from '../../hdPacks/list.js';
import { hdPacks } from '../../hdPacks/packs.js';
import { warmHdPacks } from '../../hdPacks/warm.js';
import { readHdPackZip } from '../../hdPacks/zip.js';
import { bufConcat, db, loginAs, resetDb, schema } from '../../test/helpers.js';
import { adminRoutes } from '../admin.js';
import { passwordRoutes } from '../auth/password.js';
import { hdPackRoutes } from '../hdPacks.js';
import { bundledSprites, invalidatePartsCache, partsRoutes } from '../parts.js';
import { partsManifestRoutes } from '../partsManifest.js';
import { registerPartFiles } from '../partsFiles.js';
import { preferencesRoutes } from '../preferences.js';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function gif(w: number, h: number, note = ''): Buffer {
  const b = Buffer.from(`GIF89a\0\0\0\0\0\0\0;${note}`, 'latin1');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

function png(w: number, h: number): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(kind, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(bufConcat([head.subarray(4), data])), 0);
    return bufConcat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  const rows = deflateSync(Buffer.alloc(h * (w + 1)));
  return bufConcat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', ihdr), chunk('IDAT', rows), chunk('IEND', Buffer.alloc(0))]);
}

/** A zip of stored entries with its central directory. */
function zip(files: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    parts.push(local, n, data);
    dir.push(central, n);
    at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.reduce((s, b) => s + b.length, 0), 12);
  end.writeUInt32LE(at, 16);
  return bufConcat([...parts, ...dir, end]);
}

const PART = '<?xml version="1.0"?><part><Author>A</Author></part>';
const IMPORTED = '<?xml version="1.0"?><part><Author>A</Author><ImportedFrom file="x.ldr" format="ldraw"/></part>';
const RAIL = gif(4, 2);

function info(parent: string, of: Record<string, Buffer>, version = '1.0', more: object = {}) {
  return {
    format: 1,
    kind: 'hd-pictures',
    id: `hd-${parent.toLowerCase()}`,
    name: `${parent} HD`,
    parent,
    version,
    credits: [{ author: 'Ann Author', license: 'CC BY 4.0', source: 'https://example.com/ann', changes: 'Drawn from above' }],
    pictures: Object.fromEntries(Object.entries(of).map(([k, g]) => [k, { credits: [0], of: sha(g) }])),
    ...more,
  };
}
const packZip = (i: object, files: [string, Buffer][]) => zip([['pack.json', Buffer.from(JSON.stringify(i))], ...files]);
const LIST = () =>
  JSON.stringify({ format: 1, packs: [{ id: 'hd-track', name: 'Track HD', parent: 'Track', version: '1.0', pictures: 1, file: 'hd-track-1.0.zip', size: 10, sha256: '0'.repeat(64) }] });
const TRACK = (version = '1.0', more: object = {}) => packZip(info('Track', { '2865.8': RAIL }, version, more), [['2865.8.png', png(16, 8)]]);

interface Pack { id: string; hash: string; version: string; pictures: Record<string, string> }

describe('HD packs', () => {
  let app: FastifyInstance;
  let dir: string;
  let savedPartsDir: string;
  let admin: string;

  const put = (path: string, data: Buffer | string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  };
  const part = (path: string, picture = RAIL, xml = PART) => {
    put(`${path}.xml`, xml);
    put(`${path}.gif`, picture);
  };
  const call = (method: 'GET' | 'POST' | 'DELETE' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { cookie: admin, ...headers }, ...(payload ? { payload } : {}) });
  const upload = (z: Buffer) => call('POST', '/api/admin/part-libraries', { name: 'Anything', slug: 'anything', zipBase64: z.toString('base64') });
  const packs = async () => ((await call('GET', '/api/parts/hd-packs')).json() as { packs: Pack[] }).packs;

  beforeEach(async () => {
    resetDb();
    dir = mkdtempSync(join(tmpdir(), 'cld-hd-packs-'));
    savedPartsDir = env.partsDir;
    env.partsDir = dir;
    invalidatePartsCache();
    part('parts/Track/2865.8');
    app = Fastify({ bodyLimit: 10 * 1024 * 1024 }); // as index.ts
    await app.register(cookie);
    app.addHook('preHandler', attachUser);
    for (const routes of [passwordRoutes, adminRoutes, partsRoutes, partsManifestRoutes, preferencesRoutes, hdPackRoutes]) await app.register(routes);
    await registerPartFiles(app, dir);
    admin = (await loginAs(app, 'admin@example.com')).cookie;
    await db.update(schema.users).set({ isGlobalAdmin: true }).where(eq(schema.users.email, 'admin@example.com'));
  });
  afterEach(async () => {
    setHdPacksAddress('');
    await app.close();
    env.partsDir = savedPartsDir;
    invalidatePartsCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it('nothing shows while there is no pack', async () => {
    expect(await packs()).toEqual([]);
    expect((await call('GET', '/api/admin/hd-packs')).json()).toEqual({ installed: [], offers: [], listFailed: false });
    expect(existsSync(join(dir, 'hd-packs'))).toBe(false);
  });

  it('installs from a zip, and serves pictures a browser may keep', async () => {
    const catalog = (await call('GET', '/api/parts/catalog')).body;
    const manifest = (await call('GET', '/api/parts/manifest')).body;
    const res = await upload(TRACK());
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ hdPack: { id: 'hd-track', name: 'Track HD', version: '1.0', parent: 'Track', updated: false } });
    const [p] = await packs();
    expect(p).toMatchObject({ id: 'hd-track', version: '1.0', pictures: { '2865.8': '2865.8' } });
    // Signed out too: a public layout's viewers may turn it on.
    const pic = await app.inject({ method: 'GET', url: `/parts/hd/hd-track/${p!.hash}/2865.8.png` });
    expect(pic.statusCode).toBe(200);
    expect(pic.rawPayload.equals(png(16, 8))).toBe(true);
    expect(pic.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
    // An old page's address still works, but isn't kept.
    expect((await app.inject({ method: 'GET', url: '/parts/hd/hd-track/0000/2865.8.png' })).headers['cache-control']).toBe('no-store');
    for (const bad of ['9999.8.png', 'pack.json', '..%2F..%2Fsecret.png', '2865.8.gif']) {
      expect((await app.inject({ method: 'GET', url: `/parts/hd/hd-track/${p!.hash}/${bad}` })).statusCode, bad).toBe(404);
    }
    // No library: the parts, their sizes and the desktop's sync are as before.
    expect((await call('GET', '/api/admin/part-libraries')).json().libraries).toEqual([]);
    expect((await call('GET', '/api/parts/catalog')).body).toBe(catalog);
    expect((await call('GET', '/api/parts/manifest')).body).toBe(manifest);
  });

  it('answers 304 until something changes', async () => {
    await upload(TRACK());
    const first = await call('GET', '/api/parts/hd-packs');
    const etag = String(first.headers.etag);
    expect((await call('GET', '/api/parts/hd-packs', undefined, { 'if-none-match': etag })).statusCode).toBe(304);
    const res = await upload(packZip(info('Track', { '2865.8': RAIL }, '1.1'), [['2865.8.png', png(16, 8)]]));
    expect(res.json().hdPack).toMatchObject({ version: '1.1', updated: true });
    const next = await call('GET', '/api/parts/hd-packs', undefined, { 'if-none-match': etag });
    expect(next.statusCode).toBe(200);
    expect((next.json() as { packs: Pack[] }).packs[0]!.hash).not.toBe((first.json() as { packs: Pack[] }).packs[0]!.hash);
  });

  it('names who made the pictures', async () => {
    await upload(TRACK());
    const res = await app.inject({ method: 'GET', url: '/api/parts/hd-packs/hd-track' });
    expect(res.json()).toMatchObject({
      name: 'Track HD',
      pictures: 1,
      credits: [{ author: 'Ann Author', license: 'CC BY 4.0', source: 'https://example.com/ann', changes: 'Drawn from above', parts: ['2865.8'] }],
    });
  });

  it('only parts whose own picture it was drawn from get one', async () => {
    part('parts/Track/CHANGED.1', gif(4, 2, 'another'));
    part('parts/Track/IMPORTED.1', RAIL, IMPORTED);
    part('parts/Road/ELSEWHERE.1');
    part('parts/Track/SMALL.1');
    part('parts/Track/7740-1.set');
    const names = ['2865.8', 'CHANGED.1', 'IMPORTED.1', 'ELSEWHERE.1', 'SMALL.1', '7740-1.set'];
    const z = packZip(
      info('Track', Object.fromEntries(names.map((n) => [n, RAIL]))),
      names.map((n) => [`${n}.png`, n === 'SMALL.1' ? png(8, 4) : png(16, 8)]),
    );
    invalidatePartsCache();
    expect((await upload(z)).statusCode).toBe(201);
    const catalog = (await call('GET', '/api/parts/catalog')).json() as { parts: { key: string }[] };
    const [p] = await packs();
    expect(Object.values(p!.pictures).sort()).toEqual(['2865.8', '7740-1.set']);
    // Keyed as the catalog names the parts.
    for (const key of Object.keys(p!.pictures)) expect(catalog.parts.some((x) => x.key.toLowerCase() === key), key).toBe(true);
  });

  it('works for a library installed on its own, such as TrixBrix', async () => {
    part('libraries/trixbrix/TB CURVE.8');
    await db.insert(schema.partLibraries).values({ id: 'l1', name: 'TrixBrix', slug: 'trixbrix', partCount: 1, installedAt: new Date(), updatedAt: new Date() });
    invalidatePartsCache();
    const res = await upload(packZip(info('TrixBrix', { 'TB CURVE.8': RAIL }), [['TB CURVE.8.png', png(16, 8)]]));
    expect(res.statusCode, res.body).toBe(201);
    const [p] = await packs();
    expect(p!.pictures).toEqual({ 'tb curve.8': 'TB CURVE.8' });
    // Removing the library takes the pack along, and says so.
    expect((await call('GET', '/api/admin/hd-packs')).json().installed).toMatchObject([{ id: 'hd-trixbrix', libraries: ['trixbrix'] }]);
    await upload(TRACK());
    const gone = await call('DELETE', '/api/admin/part-libraries/l1');
    expect(gone.json()).toEqual({ ok: true, removedHdPacks: ['TrixBrix HD'] });
    expect((await packs()).map((x) => x.id)).toEqual(['hd-track']);
  });

  it('refuses a pack whose parts are missing, naming them', async () => {
    const res = await upload(packZip(info('Space', { 'X.1': RAIL }), [['X.1.png', png(16, 8)]]));
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('the Space parts');
  });

  it('a bad zip installs nothing', async () => {
    const ok = info('Track', { '2865.8': RAIL });
    const good: [string, Buffer] = ['2865.8.png', png(16, 8)];
    const damaged = TRACK();
    damaged[damaged.indexOf('IDAT') + 6]! ^= 0xff;
    const bad: Record<string, Buffer> = {
      'another file': packZip(ok, [good, ['run.exe', Buffer.from('MZ')]]),
      'a path': packZip(ok, [['../2865.8.png', png(16, 8)]]),
      'a folder': packZip(ok, [['Track/2865.8.png', png(16, 8)]]),
      twice: packZip(ok, [good, good]),
      'a picture missing': packZip(ok, []),
      'not a PNG': packZip(ok, [['2865.8.png', RAIL]]),
      'too many pixels': packZip(ok, [['2865.8.png', hugePng()]]),
      'no credit': packZip({ ...ok, credits: [] }, [good]),
      'a path for an id': packZip({ ...ok, id: 'hd-../../x' }, [good]),
      'a newer format': packZip({ ...ok, format: 2 }, [good]),
      damaged,
    };
    for (const [what, z] of Object.entries(bad)) {
      const res = await upload(z);
      expect(res.statusCode, what).toBe(422);
      expect(res.json().message, what).toMatch(/nothing was installed/);
      expect(existsSync(join(dir, 'hd-packs')) ? readdirSync(join(dir, 'hd-packs')) : [], what).toEqual([]);
    }
    expect(readdirSync(join(dir, 'libraries'))).toEqual([]);
  });

  it('a failed update leaves the old pack', async () => {
    await upload(TRACK());
    expect((await upload(packZip(info('Track', { '2865.8': RAIL }, '1.1'), []))).statusCode).toBe(422);
    expect((await packs())[0]!.version).toBe('1.0');
  });

  it('finds a pack copied into the data folder after Reload parts', async () => {
    await upload(TRACK());
    cpSync(join(dir, 'hd-packs'), join(dir, 'kept'), { recursive: true });
    await call('DELETE', '/api/admin/hd-packs/hd-track');
    expect(await packs()).toEqual([]);
    cpSync(join(dir, 'kept'), join(dir, 'hd-packs'), { recursive: true });
    put('hd-packs/hd-broken/pack.json', '{');
    await call('POST', '/api/admin/reload-parts');
    expect((await packs()).map((p) => p.id)).toEqual(['hd-track']);
  });

  it('keeps a person’s choice while a pack is away', async () => {
    await upload(TRACK());
    const saved = await call('PUT', '/api/me/preferences', { prefs: { hdPacks: ['hd-track', 'hd-track'] } });
    expect(saved.json().prefs.hdPacks).toEqual(['hd-track']);
    await call('DELETE', '/api/admin/hd-packs/hd-track');
    expect((await call('PUT', '/api/me/preferences', { prefs: { largeText: true } })).statusCode).toBe(200);
    expect((await call('GET', '/api/me/preferences')).json().prefs.hdPacks).toEqual(['hd-track']);
    for (const bad of ['hd-track', ['../x'], [1], Array.from({ length: 101 }, (_, i) => `hd-${i}`)]) {
      expect((await call('PUT', '/api/me/preferences', { prefs: { hdPacks: bad } })).statusCode).toBe(400);
    }
  });

  it('is off to begin with', async () => {
    expect((await call('GET', '/api/me/preferences')).json().prefs.hdPacks).toEqual([]);
  });

  it('downloads a pack from the list only when it is the one promised', async () => {
    const z = TRACK();
    const entry = { id: 'hd-track', name: 'Track HD', parent: 'Track', version: '1.0', pictures: 1, file: 'hd-track-1.0.zip', size: z.length, sha256: sha(z) };
    let list: object[] = [entry, { ...entry, id: 'hd-b', file: '../b.zip' }, { ...entry, id: 'x' }];
    const asked: string[] = [];
    const fake = async (url: string) => {
      asked.push(url);
      return url.endsWith('.json') ? new Response(JSON.stringify({ format: 1, packs: list })) : new Response(new Uint8Array(z));
    };
    expect(await listedHdPacks(fake)).toEqual([]); // no address: nothing is asked
    expect(asked).toEqual([]);
    setHdPacksAddress('https://packs.example/hd');
    expect((await listedHdPacks(fake)).map((p) => p.url)).toEqual(['https://packs.example/hd/hd-track-1.0.zip']);
    expect((await downloadHdPack('hd-track', fake)).info.name).toBe('Track HD');
    list = [{ ...entry, sha256: '0'.repeat(64) }];
    await expect(downloadHdPack('hd-track', fake)).rejects.toThrow(/damaged/);
    list = [{ ...entry, version: '2.0' }];
    await expect(downloadHdPack('hd-track', fake)).rejects.toThrow(/isn’t the pack/);
    list = [{ ...entry, size: 10 }];
    await expect(downloadHdPack('hd-track', fake)).rejects.toThrow(/bigger/);
    await expect(downloadHdPack('hd-gone', fake)).rejects.toThrow(/isn’t on the list/);
  });

  it('waits only so long for the list, and reads no more of it than it may be', async () => {
    setHdPacksAddress('https://packs.example/hd');
    const asked: { max: number; signal: AbortSignal }[] = [];
    const timeouts: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (timeouts.push(ms), real(ms)));
    try {
      await listedHdPacks(async (_url, init) => {
        asked.push({ max: init.maxBytes, signal: init.signal });
        return new Response(JSON.stringify({ format: 1, packs: [] }));
      });
    } finally {
      spy.mockRestore();
    }
    expect(asked).toHaveLength(1);
    expect(asked[0]!.max).toBe(4 * 1024 * 1024);
    expect(timeouts).toEqual([10_000]);
  });

  it('shows what is installed when the list doesn’t come', async () => {
    expect((await upload(TRACK())).statusCode).toBe(201);
    setHdPacksAddress('https://127.0.0.1/hd'); // safeFetch refuses it at once
    const res = await call('GET', '/api/admin/hd-packs');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ listFailed: true, offers: [], installed: [{ id: 'hd-track' }] });
    expect((await call('POST', '/api/admin/hd-packs/hd-track/install')).statusCode).toBe(502);
    expect((await call('GET', '/api/parts/hd-packs')).json().packs).toHaveLength(1);
  });

  it('takes a big pack from an admin, and doesn’t read one from anybody else', async () => {
    const big = packZip(info('Track', { '2865.8': RAIL, 'BIG.1': RAIL, 'BIG.2': RAIL }), [
      ['2865.8.png', png(16, 8)],
      ['BIG.1.png', bufConcat([png(16, 8), Buffer.alloc(7 * 1024 * 1024)])],
      ['BIG.2.png', bufConcat([png(16, 8), Buffer.alloc(7 * 1024 * 1024)])],
    ]);
    expect((await upload(big)).statusCode).toBe(201);
    const other = (await loginAs(app, 'someone@example.com')).cookie;
    const tooBig = Buffer.alloc(49 * 1024 * 1024, 0x20);
    const send = (headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: '/api/admin/part-libraries', headers: { 'content-type': 'application/json', ...headers }, payload: tooBig });
    expect((await send({})).statusCode).toBe(401);
    expect((await send({ cookie: other })).statusCode).toBe(403);
    expect((await send({ cookie: admin })).statusCode).toBe(413);
  });

  it('reads the list and the packs at start, so the first request doesn’t fetch', async () => {
    expect((await upload(TRACK())).statusCode).toBe(201);
    setHdPacksAddress('https://packs.example/hd');
    let asked = 0;
    await warmHdPacks(app, async () => {
      asked++;
      return new Response(LIST());
    });
    const read = await hdPacks(app);
    expect(read.map((p) => p.info.id)).toEqual(['hd-track']);
    // safeFetch would fail on this address: the answer is the warmed one.
    const res = await call('GET', '/api/admin/hd-packs');
    expect(res.json()).toMatchObject({ listFailed: false, offers: [{ id: 'hd-track', hasParts: true }] });
    expect(await hdPacks(app)).toBe(read);
    expect(asked).toBe(1);
  });

  it('shares the work with a request that comes while it is warming', async () => {
    expect((await upload(TRACK())).statusCode).toBe(201);
    invalidatePartsCache();
    setHdPacksAddress('https://packs.example/hd');
    let asked = 0;
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    const warming = warmHdPacks(app, async () => {
      asked++;
      await held;
      return new Response(LIST());
    });
    // Asked before anything is read: the same scan and the same packs, not a second reading.
    const [sprites, again, read, readAgain] = [bundledSprites(app), bundledSprites(app), hdPacks(app), hdPacks(app)];
    expect(await sprites).toBe(await again);
    expect(await read).toBe(await readAgain);
    const request = call('GET', '/api/admin/hd-packs');
    answer();
    expect((await request).json()).toMatchObject({ listFailed: false, offers: [{ id: 'hd-track' }] });
    await warming;
    expect(await bundledSprites(app)).toBe(await sprites);
    expect(asked).toBe(1);
  });

  it('doesn’t keep what was read before the parts were reloaded', async () => {
    const before = bundledSprites(app);
    invalidatePartsCache();
    part('parts/Track/new.1');
    const after = await bundledSprites(app);
    await before;
    expect(after.map((s) => s.stem)).toContain('new.1');
    expect(await bundledSprites(app)).toBe(after);
  });

  it('only logs a line when the list doesn’t come at start, and asks again later', async () => {
    setHdPacksAddress('https://127.0.0.1/hd'); // safeFetch refuses it at once
    const info = vi.fn();
    const warn = vi.fn();
    await expect(warmHdPacks({ log: { info, warn, error: vi.fn() } })).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect((await call('GET', '/api/admin/hd-packs')).json()).toMatchObject({ listFailed: true, offers: [] });
    // Not kept: a list that comes later is shown.
    await warmHdPacks(app, async () => new Response(LIST()));
    expect((await call('GET', '/api/admin/hd-packs')).json()).toMatchObject({ listFailed: false, offers: [{ id: 'hd-track' }] });
  });

  it('asks nothing at start with no address', async () => {
    const fetchList = vi.fn();
    await warmHdPacks(app, fetchList);
    expect(fetchList).not.toHaveBeenCalled();
  });

  it('only admins may install or remove', async () => {
    const other = (await loginAs(app, 'someone@example.com')).cookie;
    for (const [method, url] of [['GET', '/api/admin/hd-packs'], ['POST', '/api/admin/hd-packs/hd-track/install'], ['DELETE', '/api/admin/hd-packs/hd-track']] as const) {
      expect((await app.inject({ method, url, headers: { cookie: other } })).statusCode, url).toBe(403);
    }
  });

  it('reads the zips the pack tool writes', () => {
    expect(readHdPackZip(TRACK('1.0', { minAppVersion: { desktop: '2.2.0', web: '1.0' } })).info.minWeb).toBe('1.0');
  });
});

/** A real PNG header that claims 16000 x 16000. */
function hugePng(): Buffer {
  const b = png(16, 8);
  b.writeUInt32BE(16000, 16);
  b.writeUInt32BE(16000, 20);
  return b;
}
