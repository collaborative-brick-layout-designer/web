// @vitest-environment node
//
// Damaged models and very big ones: files that use themselves, submodels and
// parts that multiply each other, a Studio file full of empty models, a
// million bricks on one spot. Each ends with a message (or a coarser
// picture), and the work it takes is counted, never timed. And colors
// written out in the model.

import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MapLibrary } from '@cld/parts-catalog/browser';
import { toBlueBrickMap } from '../connections';
import { newMesh, type Mesh } from '../geom';
import { bakeLdd } from '../lddGeom';
import { readLDraw } from '../ldrawReader';
import { LDrawFiles } from '../library';
import { BROWSER_LIMITS, DESKTOP_LIMITS, LESS_DETAIL, TOO_BIG, TooBigHere } from '../limits';
import { MeshLoader } from '../meshLoader';
import { Palette, parseLDrawColor } from '../palette';
import { prepareLDraw } from '../prepare';
import { prepareModel } from '../prepareModel';
import { IMPORT_RASTER, rasterizeMeshTopDown, toRgba } from '../rasterize';
import { readStudioIo } from '../studioReader';
import { makeIo } from './makeIo';
import { FolderLibrary } from './nodeHelpers';

const MINI = resolve(__dirname, 'fixtures/minilib');
const parts = new MapLibrary(new Map());
const ref = (file: string, color: number | string = 16, x = 0) => `1 ${color} ${x} 0 0 1 0 0 0 1 0 0 0 1 ${file}\n`;
const QUAD = '4 16 -20 0 -20 20 0 -20 20 0 20 -20 0 20\n';

/** A Studio file of this model and these parts of its own. */
const studio = (model: string, custom: Record<string, string>) =>
  makeIo([{ name: 'model.ldr', text: model }, ...Object.entries(custom).map(([name, text]) => ({ name: `CustomParts/${name}`, text }))], { password: null });
const prepare = (name: string, bytes: Uint8Array | string) => prepareModel(name, typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes, { source: new FolderLibrary(MINI), parts });
const loaderOf = async (own: Record<string, string>) => {
  const files = new LDrawFiles(new FolderLibrary(MINI), new Map(Object.entries(own)));
  await files.load(Object.keys(own));
  return new MeshLoader(files, new Palette());
};
/** `levels` parts, each using the next one twice: 2^levels of the last. */
const doubling = (levels: number, last = QUAD) =>
  Object.fromEntries(Array.from({ length: levels + 1 }, (_, i) => [`p${i}.dat`, i === levels ? last : ref(`p${i + 1}.dat`) + ref(`P${i + 1}.DAT`)]));

afterEach(() => vi.restoreAllMocks());

describe('a part that uses itself', () => {
  it('is drawn once', async () => {
    const loader = await loaderOf({ 'me.dat': QUAD + ref('ME.dat') + ref('s\\me.dat') });
    expect(loader.loadPart('me.dat')!.triColor).toHaveLength(2);
    expect(loader.tooBig).toBeNull();
    expect(loader.errors).toEqual(['Unresolved subfile ME.dat', 'Unresolved subfile s\\me.dat']);
  });

  it('is drawn once through another part too, and the model still imports', async () => {
    const part = await prepare('own.io', studio(ref('a.dat', 4), { 'a.dat': QUAD + ref('b.dat'), 'b.dat': QUAD + ref('a.dat') }));
    expect(part.error).toBe('');
    expect([part.widthStuds, part.heightStuds]).toEqual([2, 2]);
    expect(part.stats).toEqual({ ldrawResolved: 1, lddRendered: 0, unresolved: 0 });
    expect(part.warnings[0]).toContain('a.dat');
  });

  it('is drawn once from the site’s library', async () => {
    const part = await prepare('loop.ldr', ref('box2.dat') + ref('loop.dat'));
    expect(part.error).toBe('');
    expect(part.stats).toEqual({ ldrawResolved: 1, lddRendered: 0, unresolved: 1 });
  });
});

describe('parts and submodels that multiply each other', () => {
  it('parts nested deeper than any real one are refused', async () => {
    const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}.dat`, i === n - 1 ? QUAD : ref(`c${i + 1}.dat`)]));
    expect((await loaderOf(chain(64))).loadPart('c0.dat')!.triColor).toHaveLength(2);
    const deep = await loaderOf(chain(65));
    expect(deep.loadPart('c0.dat')).toBeNull();
    expect(deep.tooBig).toBe('anywhere');
    // Thousands deep: found without a call for each.
    expect((await prepare('deep.io', studio(ref('c0.dat'), chain(4000)))).error).toBe(TOO_BIG);
  });

  it('parts that double thirty times are refused, by counting: nothing is baked', async () => {
    const loader = await loaderOf(doubling(30));
    const looked = vi.spyOn(LDrawFiles.prototype, 'get');
    expect(loader.sizeOf('p0.dat')).toBeNull();
    expect(loader.tooBig).toBe('anywhere');
    expect(loader.loadPart('p0.dat')).toBeNull();
    // Each file is looked up once per line naming it, not once per copy.
    expect(looked.mock.calls.length).toBeLessThan(200);
    const part = await prepare('double.io', studio(ref('p0.dat'), doubling(30)));
    expect(part.error).toBe(TOO_BIG);
    expect(part.sprite).toBeNull();
  });

  it('files that only name themselves, over and over, count too', async () => {
    const loader = await loaderOf(doubling(12, ref('p12.dat').repeat(20_000)));
    loader.sizeOf('p0.dat');
    expect(loader.tooBig).toBe('anywhere');
  });

  it('what the desktop still draws but this browser doesn’t is left to the server', async () => {
    // 2^20 files at 20 each: between the two limits.
    const loader = await loaderOf(doubling(19, '0 nothing\n'));
    loader.sizeOf('p0.dat');
    expect(loader.tooBig).toBe('here');
    await expect(prepare('between.io', studio(ref('p0.dat') + ref('box2.dat'), doubling(19, '0 nothing\n')))).rejects.toBeInstanceOf(TooBigHere);
  });

  it('a heavy part placed again and again: refused by count, and only past what the desktop takes for good', async () => {
    const heavy = { 'heavy.dat': QUAD.repeat(10_000) }; // 20,000 faces
    const times = (n: number) => studio(ref('heavy.dat').repeat(n), heavy);
    await expect(prepare('many.io', times(BROWSER_LIMITS.modelFaces / 20_000 + 1))).rejects.toBeInstanceOf(TooBigHere);
    expect((await prepare('many.io', times(DESKTOP_LIMITS.modelFaces / 20_000 + 1))).error).toBe(TOO_BIG);
  });

  it('submodels that place nothing but each other are counted, and refused', () => {
    let text = ref('m0.ldr');
    for (let i = 0; i < 28; i++) text += `0 FILE m${i}.ldr\n${ref(`m${i + 1}.ldr`)}${ref(`m${i + 1}.ldr`)}`;
    const r = readLDraw(`0 FILE main.ldr\n${text}0 FILE m28.ldr\n0 nothing\n`);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('The model is too big, or its submodels are nested too deeply.');
    expect(r.parts).toEqual([]);
  });

  it('a model with nothing in it says so', async () => {
    expect((await prepare('x.ldr', '0 only words\n')).error).toBe('The model is empty.');
  });
});

describe('a Studio file full of models', () => {
  it('stops looking after 256 MB of them', async () => {
    const unpacked = vi.fn();
    const Real = globalThis.DecompressionStream;
    vi.stubGlobal('DecompressionStream', class extends Real {
      constructor(format: CompressionFormat) {
        super(format);
        unpacked();
      }
    });
    try {
      // 300 models that say they're 64 MB: four are 256 MB.
      const io = makeIo(
        Array.from({ length: 300 }, (_, i) => ({ name: `m${i}.ldr`, text: `0 ${'nothing '.repeat(200)}\n`, claims: 64 * 1024 * 1024 })),
        { password: null, store: false },
      );
      // (Padded, as a file may only claim about a thousand times its own size.)
      const r = await readStudioIo(padded(io, 128 * 1024));
      expect(r.error).toBe('The model in this Studio file is damaged.');
      expect(unpacked).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/** The same archive with `n` bytes of nothing before it (offsets moved along). */
function padded(zip: Uint8Array, n: number): Uint8Array {
  const out = Buffer.concat([Buffer.alloc(n), zip]);
  const eocd = out.length - 22;
  let at = out.readUInt32LE(eocd + 16) + n;
  out.writeUInt32LE(at, eocd + 16);
  for (let i = out.readUInt16LE(eocd + 10); i > 0; i--) {
    out.writeUInt32LE(out.readUInt32LE(at + 42) + n, at + 42);
    at += 46 + out.readUInt16LE(at + 28) + out.readUInt16LE(at + 30) + out.readUInt16LE(at + 32);
  }
  return new Uint8Array(out);
}

describe('many bricks', () => {
  const at = (id: string, x: number) => ({ colorCode: 1, x, y: 0, z: 0, m: [1, 0, 0, 0, 1, 0, 0, 0, 1], filename: `${id}.1.dat` });
  /** One triangle (or as many as asked), as LDD keeps a shape. */
  const shape = (tris: number): Uint8Array => {
    const b = Buffer.alloc(16 + 3 * 24 + tris * 12);
    b.write('10GB', 0, 'latin1');
    b.writeUInt32LE(3, 4);
    b.writeUInt32LE(tris * 3, 8);
    [0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0].forEach((v, i) => b.writeFloatLE(v, 16 + i * 4));
    for (let t = 0; t < tris; t++) [0, 1, 2].forEach((v, i) => b.writeUInt32LE(v, 88 + t * 12 + i * 4));
    return new Uint8Array(b);
  };
  const read = (n: number) => ({ ...readLDraw(''), lddAxes: true, parts: Array.from({ length: n }, (_, i) => at('3005', i)) });

  it('an LDD brick’s shape is read once, however many bricks have it', () => {
    const shapes = new Map([['3005', shape(1)]]);
    const get = vi.spyOn(shapes, 'get');
    const baked = bakeLdd(read(500), shapes, new Map());
    expect(baked.rendered).toBe(500);
    expect(baked.mesh.triColor).toHaveLength(500);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('LDD bricks past the limits are counted, not drawn', () => {
    const shapes = new Map([['3005', shape(50_000)]]);
    const here = bakeLdd(read(BROWSER_LIMITS.modelFaces / 50_000 + 1), shapes, new Map());
    expect([here.tooBig, here.mesh.triColor.length]).toEqual(['here', 0]);
    const anywhere = bakeLdd(read(DESKTOP_LIMITS.modelFaces / 50_000 + 1), shapes, new Map());
    expect([anywhere.tooBig, anywhere.mesh.triColor.length]).toEqual(['anywhere', 0]);
  });

  it('each part is looked up once in the parts library', () => {
    const lib = new MapLibrary(new Map());
    const meta = vi.spyOn(lib, 'meta');
    const former = vi.fn(() => ['old1', 'old2']);
    const src = readLDraw(ref('a.dat', 1).repeat(100) + ref('b.dat', 1));
    expect(toBlueBrickMap(src, lib, former).layers[0]).toMatchObject({ bricks: { length: 101 } });
    expect(former).toHaveBeenCalledTimes(2);
    // Six tries a part (three names, with and without the color), then three for each brick put down.
    expect(meta).toHaveBeenCalledTimes(2 * 6 + 101 * 3);
  });
});

describe('painting', () => {
  /** `n` squares of 20 × 20 studs, all on one spot. */
  const pile = (n: number): Mesh => {
    const m = newMesh(n * 2, 0);
    for (let i = 0; i < n; i++) m.tri.set([0, i, 0, 400, i, 0, 400, i, 400, 0, i, 0, 400, i, 400, 0, i, 400], i * 18);
    m.triColor.fill(0xff0000ff);
    return m;
  };
  const one = 2 * 641 * 641; // samples a square takes at one a pixel (two triangles' boxes, clipped to the picture: 640)

  it('is as fine as asked while there is room', () => {
    const r = rasterizeMeshTopDown(pile(3), { ...IMPORT_RASTER, maxPainted: 3 * one * 16 });
    expect(r.coarser).toBe(false);
    expect(r.painted).toBe(3 * 2 * 640 * 640);
    expect(r.image!.width).toBe(640);
  });

  it('is coarser, at the same size, when too much lies on one spot; then there is no picture', () => {
    const coarse = rasterizeMeshTopDown(pile(3), { ...IMPORT_RASTER, maxPainted: 3 * one * 5 }); // room for 2 × 2 samples a pixel
    expect(coarse.coarser).toBe(true);
    expect([coarse.image!.width, coarse.image!.height]).toEqual([640, 640]);
    expect(toRgba(coarse.image!)[3]).toBe(255);
    const none = rasterizeMeshTopDown(pile(3), { ...IMPORT_RASTER, maxPainted: 2 * one });
    expect(none.image).toBeNull();
    expect(none.painted).toBeGreaterThan(2 * one);
  });

  it('counts outlines too', () => {
    const m = pile(1);
    const lines = { ...m, edge: new Float64Array(600).map((_, i) => (i % 6 === 3 ? 400 : 0)), edgeColor: new Uint32Array(100) };
    expect(rasterizeMeshTopDown(lines).painted).toBe(2 * 640 * 640 + 100 * 640 * 1.5);
  });

  it('the person is told: less detail, then too big', async () => {
    // A 30 × 30 stud plate, and slivers without any width from corner to
    // corner: each counts as the whole plate, none takes time to paint.
    const plate = '4 4 0 0 0 600 0 0 600 0 600 0 0 600\n';
    const slivers = (n: number) => plate + '3 4 0 0 0 300 0 300 600 0 600\n'.repeat(n);
    const samples = 960 * 960;
    const fine = await prepareLDraw('a.ldr', slivers(10), { source: new FolderLibrary(MINI), parts });
    expect(fine.warnings).toEqual([]);
    const coarse = await prepareLDraw('a.ldr', slivers(Math.ceil(BROWSER_LIMITS.painted / samples / 16)), { source: new FolderLibrary(MINI), parts });
    expect(coarse.error).toBe('');
    expect(coarse.warnings).toEqual([LESS_DETAIL]);
    expect([coarse.widthStuds, coarse.heightStuds, coarse.sprite!.width]).toEqual([30, 30, 960]);
    await expect(prepareLDraw('a.ldr', slivers(Math.ceil(BROWSER_LIMITS.painted / samples)), { source: new FolderLibrary(MINI), parts })).rejects.toBeInstanceOf(TooBigHere);
    expect((await prepareLDraw('a.ldr', slivers(Math.ceil(DESKTOP_LIMITS.painted / samples)), { source: new FolderLibrary(MINI), parts })).error).toBe(TOO_BIG);
  });
});

describe('colors written out in the model', () => {
  it('0x2RRGGBB is that color, 0x3RRGGBB see-through', () => {
    expect(parseLDrawColor('0x2FF8000')).toBe(0x2ff8000);
    expect(parseLDrawColor('0X3ff8000')).toBe(0x3ff8000);
    expect(parseLDrawColor('4')).toBe(4);
    for (const no of ['0x', '0xZZ', '0x2FF80000000', 'red', '99999999999']) expect(parseLDrawColor(no)).toBeNull();
    const p = new Palette();
    expect(p.color(0x2ff8000)).toEqual({ r: 255, g: 128, b: 0, a: 255 });
    expect(p.color(0x3ff8000)).toEqual({ r: 255, g: 128, b: 0, a: 128 });
  });

  it('they are drawn: on a part, in a part, and on the model’s own faces', async () => {
    const middle = async (text: string, custom: Record<string, string> = {}) => {
      const p = await prepare('c.io', studio(text, custom));
      expect(p.error).toBe('');
      const { width, height } = p.sprite!;
      const at = ((height / 2) * width + width / 2) * 4;
      return [...toRgba(p.sprite!).slice(at, at + 4)];
    };
    expect(await middle(ref('flat.dat', '0x20000FF'), { 'flat.dat': QUAD })).toEqual([0, 0, 255, 255]);
    expect(await middle(ref('flat.dat'), { 'flat.dat': QUAD.replace('4 16', '4 0x20000FF') })).toEqual([0, 0, 255, 255]);
    expect(await middle(QUAD.replace('4 16', '4 0x20000FF'))).toEqual([0, 0, 255, 255]);
    expect((await middle(QUAD.replace('4 16', '4 0x30000FF')))[3]).toBe(128);
  });
});
