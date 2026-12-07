import { describe, expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import {
  looksLikeSet, mineByNumber, readZipDirectory, safeEntryName, scanPartsZip, sourceFromBytes, uploadParts, ZIP_LIMITS, ZipRefused,
  type ExistingPart, type UploadApi, type ZipPart,
} from '../partsZip';

interface TestEntry {
  name: string;
  data: string | Uint8Array;
  /** Override the sizes written to the directory (a lying zip). */
  lieSize?: number;
  flags?: number;
  symlink?: boolean;
  stored?: boolean;
  /** Raw bytes to put as the packed data, instead of compressing `data`. */
  packed?: Uint8Array;
}

const enc = (s: string) => new TextEncoder().encode(s);

/** A minimal zip writer (central directory + local headers), enough to build hostile ones. */
function makeZip(entries: TestEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = typeof e.data === 'string' ? enc(e.data) : e.data;
    const packed = e.packed ?? (e.stored ? raw : deflateRawSync(raw));
    const name = enc(e.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.flags ?? 0, true);
    lv.setUint16(8, e.stored ? 0 : 8, true);
    lv.setUint32(18, packed.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (e.symlink ? 3 : 0) << 8 | 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags ?? 0, true);
    cv.setUint16(10, e.stored ? 0 : 8, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, e.lieSize ?? raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(38, e.symlink ? (0o120777 << 16) >>> 0 : 0, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, packed);
    central.push(cen);
    offset += local.length + packed.length;
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// A 1x1 GIF and PNG.
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
const partXml = (desc: string, extra = '') => `<?xml version="1.0"?><part><Description><en>${desc}</en></Description>${extra}</part>`;
const setXml = (...ids: string[]) =>
  `<?xml version="1.0"?><group><Description><en>All</en></Description><SubPartList>${ids.map((i) => `<SubPart id="${i}"><position><x>0</x><y>0</y></position><angle>0</angle></SubPart>`).join('')}</SubPartList></group>`;
const scan = (entries: TestEntry[]) => scanPartsZip(sourceFromBytes(makeZip(entries)));

describe('safeEntryName', () => {
  it('refuses traversal, absolute and drive paths, and NUL', () => {
    for (const bad of ['../x.xml', 'a/../../x.xml', 'a\\..\\x.xml', '/etc/x.xml', 'C:\\x.xml', 'c:/x.xml', 'a\0.xml']) expect(safeEntryName(bad)).toBeNull();
    expect(safeEntryName('dir/196s-r568.track1.xml')).toBe('dir/196s-r568.track1.xml');
  });
});

describe('readZipDirectory guards', () => {
  it('refuses a path that climbs out', async () => {
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: '../evil.xml', data: 'x' }])))).rejects.toThrow(/unsafe path/);
  });
  it('refuses an absolute path', async () => {
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: '/abs.xml', data: 'x' }])))).rejects.toThrow(/unsafe path/);
  });
  it('refuses a symlink', async () => {
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: 'l.xml', data: '/etc/passwd', symlink: true }])))).rejects.toThrow(/link/);
  });
  it('refuses an encrypted entry', async () => {
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: 'a.xml', data: 'x', flags: 1 }])))).rejects.toThrow(/password/);
  });
  it('refuses too many entries', async () => {
    const many = Array.from({ length: ZIP_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `f${i}.txt`, data: '', stored: true }));
    await expect(readZipDirectory(sourceFromBytes(makeZip(many)))).rejects.toThrow(/more than/);
  });
  it('refuses a zip bomb by ratio', async () => {
    const big = new Uint8Array(2 * 1024 * 1024); // zeros: packs ~2000:1
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: 'bomb.xml', data: big }])))).rejects.toThrow(/zip bomb/);
  });
  it('refuses an entry over the per-entry size', async () => {
    const big = new Uint8Array(ZIP_LIMITS.maxEntryBytes + 1).map((_, i) => (i * 2654435761) >>> 24);
    await expect(readZipDirectory(sourceFromBytes(makeZip([{ name: 'big.png', data: big, stored: true }])))).rejects.toThrow(/larger than/);
  });
  it('refuses a total over the uncompressed cap', async () => {
    const chunk = new Uint8Array(ZIP_LIMITS.maxEntryBytes).map((_, i) => (i * 2654435761) >>> 24);
    const n = Math.ceil(ZIP_LIMITS.maxTotalBytes / ZIP_LIMITS.maxEntryBytes) + 1;
    const entries = Array.from({ length: n }, (_, i) => ({ name: `p${i}.png`, data: chunk, stored: true }));
    // Overlapping entries reuse bytes, so the directory is checked without writing 128 MB: share one local copy.
    const one = makeZip([entries[0]!]);
    const cenAt = one.length - 22 - (46 + 'p0.png'.length);
    const dir = one.subarray(cenAt, one.length - 22);
    const big = new Uint8Array(cenAt + dir.length * n + 22);
    big.set(one.subarray(0, cenAt));
    for (let i = 0; i < n; i++) big.set(dir, cenAt + i * dir.length);
    const ev = new DataView(big.buffer, cenAt + dir.length * n);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, n, true);
    ev.setUint16(10, n, true);
    ev.setUint32(12, dir.length * n, true);
    ev.setUint32(16, cenAt, true);
    await expect(readZipDirectory(sourceFromBytes(big))).rejects.toThrow(/more than|damaged/);
  });
  it('refuses something that is not a zip, and a zip too big', async () => {
    await expect(readZipDirectory(sourceFromBytes(enc('this is not a zip file at all, no')))).rejects.toThrow(/isn’t a zip/);
    await expect(readZipDirectory({ size: ZIP_LIMITS.maxZipBytes + 1, read: async () => new Uint8Array() })).rejects.toThrow(/larger than/);
  });
});

describe('scanPartsZip', () => {
  it('takes a part with its .gif, a hi-res .png, and a set; ignores the rest', async () => {
    const r = await scan([
      { name: 'lib/a.track1.xml', data: partXml('Track one', '<NotListedInLibrary>true</NotListedInLibrary>') },
      { name: 'lib/a.track1.gif', data: GIF },
      { name: 'lib/b.xml', data: partXml('Hi-res', '<PixelsPerStud>32</PixelsPerStud>') },
      { name: 'lib/b.gif', data: GIF },
      { name: 'lib/b.png', data: PNG },
      { name: 'lib/a.whole.set.xml', data: setXml('a.track1') },
      { name: 'lib/_partlist.txt', data: 'a.track1' },
      { name: '__MACOSX/lib/._a.track1.xml', data: 'junk' },
    ]);
    expect(r.skipped).toEqual([]);
    expect(r.ignored).toBe(2); // _partlist.txt, and b.gif (the .png is used)
    expect(r.items.map((i) => [i.key, i.kind, i.mime])).toEqual([
      ['a.track1', 'part', 'image/gif'],
      ['b', 'part', 'image/png'],
      ['a.whole', 'set', undefined],
    ]);
    expect(r.items[0]!.displayName).toBe('Track one');
  });
  it('skips a part with no sprite, and says why', async () => {
    const r = await scan([{ name: 'x.xml', data: partXml('X') }]);
    expect(r.items).toEqual([]);
    expect(r.skipped[0]).toMatchObject({ name: 'x.xml', reason: expect.stringMatching(/no picture/) });
  });
  it('skips a .set.xml that is not a group, and a duplicate number', async () => {
    const r = await scan([
      { name: 'one.set.xml', data: partXml('not a set') },
      { name: 'd1/p.xml', data: partXml('P') },
      { name: 'd1/p.gif', data: GIF },
      { name: 'd2/p.xml', data: partXml('P again') },
      { name: 'd2/p.gif', data: GIF },
    ]);
    expect(r.items.map((i) => i.key)).toEqual(['p']);
    expect(r.skipped.map((s) => s.name).sort()).toEqual(['d2/p.xml', 'one.set.xml']);
  });
  it('refuses an entry that unpacks bigger than the directory says', async () => {
    const data = enc(partXml('X') + ' '.repeat(5000));
    const r = await scan([
      { name: 'x.xml', data, lieSize: 100 },
      { name: 'x.gif', data: GIF },
    ]);
    expect(r.items).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/larger than the zip says|different size/);
  });
  it('refuses a part and picture over 4 MB together', async () => {
    const png = new Uint8Array(ZIP_LIMITS.maxEntryBytes).map((_, i) => (i * 2654435761) >>> 24);
    const r = await scan([
      { name: 'big.xml', data: partXml('Big', '<PixelsPerStud>32</PixelsPerStud>') },
      { name: 'big.png', data: png, stored: true },
    ]);
    expect(r.skipped[0]!.reason).toMatch(/4 MB/);
  });
  it('rejects a zip that breaks a guard outright', async () => {
    await expect(scan([{ name: '../x.xml', data: 'x' }])).rejects.toBeInstanceOf(ZipRefused);
  });
});

const part = (key: string, kind: 'part' | 'set' = 'part'): ZipPart => ({
  key,
  kind,
  displayName: key,
  xml: enc(partXml(key)),
  ...(kind === 'part' ? { sprite: GIF, mime: 'image/gif' as const } : {}),
});
const mkApi = (): UploadApi & { create: ReturnType<typeof vi.fn>; replace: ReturnType<typeof vi.fn> } => ({
  create: vi.fn(async () => ({})),
  replace: vi.fn(async () => ({})),
});

describe('mineByNumber (wrong owner)', () => {
  it('matches only parts you own yourself, not a club’s or someone else’s', () => {
    const rows: ExistingPart[] = [
      { id: '1', partNumber: 'A', ownerUserId: 'me', ownerOrgId: null },
      { id: '2', partNumber: 'B', ownerUserId: 'other', ownerOrgId: null },
      { id: '3', partNumber: 'C', ownerUserId: null, ownerOrgId: 'club' },
    ];
    expect([...mineByNumber(rows, 'me').keys()]).toEqual(['A']);
  });
});

describe('uploadParts', () => {
  it('creates new parts, and updates ones you have (re-upload), without duplicating', async () => {
    const api = mkApi();
    const mine = mineByNumber([{ id: 'p1', partNumber: 'a', ownerUserId: 'me', ownerOrgId: null }, { id: 's1', partNumber: 'all', ownerUserId: 'me', ownerOrgId: null, kind: 'set' }], 'me');
    const r = await uploadParts([part('a'), part('b'), part('all', 'set')], mine, api);
    expect(r.added).toEqual(['b']);
    expect(r.updated).toEqual(['a', 'all']);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.replace.mock.calls.map((c) => c[0])).toEqual(['p1', 's1']);
  });
  it('files a new set in My sets and sends no sprite', async () => {
    const api = mkApi();
    await uploadParts([part('s', 'set')], new Map(), api);
    expect(api.create.mock.calls[0]![0]).toMatchObject({ partNumber: 's', category: 'My sets' });
    expect(api.create.mock.calls[0]![0]).not.toHaveProperty('spriteBase64');
  });
  it('skips a number that is a set where a part is sent, and reports server refusals', async () => {
    const api = mkApi();
    api.create.mockRejectedValueOnce(new Error('That is not a valid picture.'));
    const mine = mineByNumber([{ id: 's1', partNumber: 'x', ownerUserId: 'me', ownerOrgId: null, kind: 'set' }], 'me');
    const r = await uploadParts([part('x'), part('bad')], mine, api);
    expect(r.skipped).toEqual([
      { name: 'x', reason: 'You already have a set with this number.' },
      { name: 'bad', reason: 'That is not a valid picture.' },
    ]);
  });
  it('gives up after repeated failures and when told to stop', async () => {
    const api = mkApi();
    api.create.mockRejectedValue(new Error('limit'));
    const items = Array.from({ length: 8 }, (_, i) => part(`p${i}`));
    const r = await uploadParts(items, new Map(), api);
    expect(api.create).toHaveBeenCalledTimes(5);
    expect(r.skipped).toHaveLength(8);
    const api2 = mkApi();
    const r2 = await uploadParts(items, new Map(), api2, undefined, () => true);
    expect(api2.create).not.toHaveBeenCalled();
    expect(r2.skipped).toHaveLength(8);
  });
});

describe('looksLikeSet', () => {
  it('finds the root past declarations and comments, even nested ones', () => {
    expect(looksLikeSet('<?xml version="1.0"?><!-- a --><group><SubPart id="x"/></group>')).toBe(true);
    expect(looksLikeSet('<!-<!-- x -->- y --><group><SubPart id="x"/></group>')).toBe(true);
    expect(looksLikeSet('<!-<!-- x -->- <part> --><part><SubPart id="x"/></part>')).toBe(false);
    expect(looksLikeSet('<group></group>')).toBe(false);
  });
});
