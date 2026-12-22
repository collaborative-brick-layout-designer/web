// A library part with a sharper .png beside its .gif (a 32 px a stud
// picture and one <PixelsPerStud> line in the XML) is the same part: its box,
// pivot and snapping stay the .gif's, in both apps (desktop
// PartsLibrary::footprint).

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { footprint, hullStuds, measuredPicture } from './footprint.js';
import { scanCatalog } from './scan.js';
import type { PartMetadata } from './types.js';

/** Enough of a picture for its size to be read. */
function gif(w: number, h: number): Uint8Array {
  return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8]);
}
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}
const HULL = '<hull><point><x>0</x><y>2</y></point><point><x>27</x><y>0</y></point><point><x>20</x><y>15</y></point></hull>';
const xml = (extra: string) => `<part><Author>t</Author><Description><en>Part</en></Description>${extra}</part>`;
const PX = '<PixelsPerStud>32</PixelsPerStud>';
const ANGLES = [0, 22.5, 45, 90, 137, 180, 201, 270, 348.75];

describe('a library part with a 32 px a stud picture', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hd-part-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function scanned(files: Record<string, string | Uint8Array>): Promise<PartMetadata> {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    const { catalog } = await scanCatalog(dir);
    return catalog.get('p.1')!;
  }

  for (const [name, hull] of [['with a hull', HULL], ['without one', '']] as const) {
    it(`${name}: has exactly the box of its .gif at every angle`, async () => {
      const old = await scanned({ 'p.1.xml': xml(hull), 'p.1.gif': gif(32, 16) });
      const hd = await scanned({ 'p.1.xml': xml(PX + hull), 'p.1.gif': gif(32, 16), 'p.1.png': png(128, 64) });
      expect(hd.spritePath).toBe('p.1.png');
      expect(hd.pxPerStud).toBe(32);
      expect(hd.sizedByGif).toBe(true);
      expect(hullStuds(hd)).toEqual(hullStuds(old));
      // What a 4DBrix map writes as the picture's size.
      expect(measuredPicture(hd)).toEqual(measuredPicture(old));
      for (const a of ANGLES) expect(footprint(hd, a), `${a} degrees`).toEqual(footprint(old, a));
    });
  }

  // Everything else keeps the box of the picture it draws.
  const pngBox = { w: 128 / 32, h: 64 / 32 };
  it.each([
    ['imported, with its file', `${PX}<ImportedFrom file="yard.io" format="studio" date="2026-10-28"/>`],
    ['imported, with its source', `${PX}<ImportSource><SourcePath>/yard.io</SourcePath></ImportSource>`],
  ])('leaves a part alone that was %s', async (_name, extra) => {
    const p = await scanned({ 'p.1.xml': xml(extra), 'p.1.gif': gif(32, 16), 'p.1.png': png(128, 64) });
    expect(p.imported).toBe(true);
    expect(p.sizedByGif).toBeUndefined();
    expect(footprint(p, 0)!.size).toEqual(pngBox);
    expect(footprint(p, 45)).toEqual(footprint({ pxPerStud: 32, spriteSize: { w: 128, h: 64 } }, 45));
  });

  it('leaves an import of desktop 1.2 alone, which has no mark but its description', async () => {
    const old = `<part><Author>Sam</Author><Description><en>Imported from yard.ldr (4 × 2 studs)</en></Description>${PX}</part>`;
    const p = await scanned({ 'p.1.xml': old, 'p.1.gif': gif(32, 16), 'p.1.png': png(128, 64) });
    expect(p.sizedByGif).toBeUndefined();
  });

  it('leaves a part with only one of the two pictures alone', async () => {
    const only = await scanned({ 'p.1.xml': xml(PX + HULL), 'p.1.png': png(128, 64) });
    expect(only.sizedByGif).toBeUndefined();
    expect(only.pxPerStud).toBe(32);
    rmSync(join(dir, 'p.1.png'));
    const gifOnly = await scanned({ 'p.1.gif': gif(32, 16) });
    expect(gifOnly.sizedByGif).toBeUndefined();
    expect(gifOnly.pxPerStud).toBe(8);
  });
});
