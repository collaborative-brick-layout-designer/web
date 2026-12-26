// @vitest-environment node
//
// "Stronger stud outlines" and "Shading for height" (look.ts): only the
// colors change, off is what it always was, and the picture is the desktop
// importer's. fixtures/look/*.png are the desktop's own pictures of the same
// model (bld-import-server's preview.png, preview-studs.png and so on).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MapLibrary } from '@cld/parts-catalog/browser';
import type { ImportLook } from '../../look';
import { convertPart, type ConvertChoices } from '../convert';
import type { Mesh } from '../geom';
import { canShadeHeights, withLook } from '../look';
import { prepareLDraw, setLook, type PreparedPart } from '../prepare';
import { rasterizeMeshTopDown, toRgba, type Image } from '../rasterize';
import { heightsOf } from '../relief';
import { outlineStuds, studsOf } from '../studOutlines';
import { compareImages, FolderLibrary, readPng } from './nodeHelpers';

const FIXTURES = resolve(__dirname, 'fixtures');
/** The hill, turned a little to one side, beside a red box. */
const MODEL = '0 Hill\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 hill.dat\n1 4 -60 -4 60 1 0 0 0 1 0 0 0 1 box2.dat\n';
const LOOKS: Record<'studs' | 'shading' | 'both', ImportLook> = {
  studs: { studOutlines: true, heightShading: false },
  shading: { studOutlines: false, heightShading: true },
  both: { studOutlines: true, heightShading: true },
};
const CHOICES: ConvertChoices = { quarterTurns: 1, align: 'box', nudge: [0.25, 0], drop: [], name: 'Hill', designer: '', designerUrl: '', author: 'Sam' };
const FILE = { name: 'Hill.ldr', lastModified: 1_700_000_000_000, format: 'ldraw' as const };

const hill = (): Promise<PreparedPart> => prepareLDraw('Hill.ldr', MODEL, { source: new FolderLibrary(resolve(FIXTURES, 'minilib')), parts: new MapLibrary(new Map()) });
const rgba = (i: Image) => ({ width: i.width, height: i.height, rgba: toRgba(i) });
const alpha = (i: Image) => i.px.map((p) => p >>> 24);
const changed = (a: Image, b: Image) => a.px.reduce((n, p, i) => n + (p === b.px[i] ? 0 : 1), 0);

describe('outlines and shading on an imported model', () => {
  it('off, the picture and the part file are what they always were', async () => {
    const p = await hill();
    const before = convertPart(p, CHOICES, FILE, '2026-12-25');
    expect(setLook(setLook(p, LOOKS.both), { studOutlines: false, heightShading: false }).sprite!.px).toEqual(p.sprite!.px);
    const after = convertPart(p, { ...CHOICES, look: { studOutlines: false, heightShading: false } }, FILE, '2026-12-25');
    expect(after).toEqual(before);
    expect(before.xml).not.toMatch(/StudOutlines|HeightShading/);
  });

  for (const [name, look] of Object.entries(LOOKS)) {
    it(`${name}: only the colors change, and the part file says so`, async () => {
      const p = await hill();
      const on = setLook(p, look);
      expect(changed(p.sprite!, on.sprite!)).toBeGreaterThan(500);
      expect(alpha(on.sprite!)).toEqual(alpha(p.sprite!));
      const before = convertPart(p, CHOICES, FILE, '2026-12-25');
      const made = convertPart(p, { ...CHOICES, look }, FILE, '2026-12-25');
      expect(made.xml.includes('    <StudOutlines/>\n')).toBe(look.studOutlines);
      expect(made.xml.includes('    <HeightShading/>\n')).toBe(look.heightShading);
      expect(made.xml.replace('    <StudOutlines/>\n', '').replace('    <HeightShading/>\n', '')).toBe(before.xml);
    });

    it(`${name}: the desktop importer's picture`, async () => {
      const on = setLook(await hill(), look);
      const theirs = readPng(readFileSync(resolve(FIXTURES, `look/hill-${name}.png`)));
      const cmp = compareImages(rgba(on.sprite!), theirs);
      expect(cmp.sameSize).toBe(true);
      expect(cmp.iou).toBeGreaterThanOrEqual(0.995);
      expect(cmp.meanRgb).toBeLessThanOrEqual(0.5);
      // And the desktop's own change is far bigger than that.
      const plain = readPng(readFileSync(resolve(FIXTURES, 'look/hill-plain.png')));
      expect(compareImages(plain, theirs).meanRgb).toBeGreaterThan(cmp.meanRgb * 5);
    });
  }

  it('finds each stud once, and not the ones under something', async () => {
    const from = (await hill()).lookSource!;
    const studs = studsOf(from.mesh, from.canvas, heightsOf(from.mesh, from.canvas, 32));
    // 32 on the hill, 4 of them under the box.
    expect(studs).toHaveLength(28);
    for (const s of studs) expect(s.radius).toBeCloseTo(6, 2);
  });

  it('a stud at the very edge, or of glass, keeps its see-through parts', () => {
    const tri: number[] = [];
    const edge: number[] = [];
    const colors: number[] = [];
    for (const [cx, color] of [[-10, 0xc82828ff], [10, 0xc8dcff5a]] as const)
      for (let k = 0; k < 16; k++) {
        const at = (i: number) => [cx + 6 * Math.cos((i * Math.PI) / 8), 4, 6 * Math.sin((i * Math.PI) / 8)];
        tri.push(cx, 4, 0, ...at(k), ...at(k + 1));
        edge.push(...at(k), ...at(k + 1));
        colors.push(color);
      }
    const mesh: Mesh = { tri: Float64Array.from(tri), triColor: Uint32Array.from(colors), edge: Float64Array.from(edge), edgeColor: new Uint32Array(32).fill(0xff) };
    const r = rasterizeMeshTopDown(mesh);
    const on = withLook(r.image!, mesh, r.spriteStuds, LOOKS.both);
    expect(changed(r.image!, on)).toBeGreaterThan(50);
    expect(alpha(on)).toEqual(alpha(r.image!));
  });

  it('a model too big for shading keeps its outlines', async () => {
    expect(canShadeHeights({ width: 6400, height: 6400 })).toBe(true);
    expect(canShadeHeights({ width: 6432, height: 6400 })).toBe(false);
    const from = (await hill()).lookSource!;
    const big: Image = { width: 9600, height: 6432, px: new Uint32Array(0) };
    expect(withLook(big, from.mesh, { x: -150, y: -100.5, width: 300, height: 201 }, LOOKS.shading)).toBe(big);
    // Its studs are found on a coarser map of the heights: the same ones.
    const fine = studsOf(from.mesh, from.canvas, heightsOf(from.mesh, from.canvas, 32));
    const coarse = studsOf(from.mesh, from.canvas, heightsOf(from.mesh, from.canvas, 8));
    expect(coarse).toEqual(fine);
    expect(changed(from.plain, outlineStuds(from.plain, coarse, from.canvas, null))).toBeGreaterThan(500);
  });
});
