// A part's geometry: the desktop's LDrawMeshLoader (src/import/ldraw/
// LDrawMeshLoader.cpp). A .dat's lines are parsed once; a part is baked
// once per color by walking its sub-file references with their transforms
// and colors (16 = the parent's color, 24 = the edge color, here palette
// code 0). Triangles (quads split 0-1-2 / 0-2-3) and type-2 edges; type-5
// lines are left out. Part meshes are in the part's own LDraw coordinates.
// A part is counted before it's baked (limits.ts), so a damaged one is
// refused before it takes any memory, and the rest get arrays of their
// exact size.

import { fromLine, identity, multiply, newMesh, pack, type Mat4, type Mesh } from './geom';
import type { LDrawFiles } from './library';
import { qtDouble } from './ldrawReader';
import { MAX_SUBFILE_DEPTH, SUBFILE_COST, tooBig, type TooBig } from './limits';
import { parseLDrawColor, qtInt, type Palette } from './palette';

interface SubRef {
  color: number;
  transform: Mat4;
  child: string;
  /** The file it names, once looked up; null when there is none. */
  file?: ParsedDat | null;
}

interface ParsedDat {
  subrefs: SubRef[];
  /** 9 numbers a triangle, part-local. */
  tris: number[];
  triColors: number[];
  /** 6 numbers an edge. */
  edges: number[];
  edgeColors: number[];
}

function doubles(toks: string[], i: number, n: number): number[] | null {
  if (i + n > toks.length) return null;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const v = qtDouble(toks[i + k]!);
    if (v === null) return null;
    out.push(v);
  }
  return out;
}

/** What a part comes to once baked. */
export interface PartSize {
  tris: number;
  edges: number;
}

/** Where the next face and line go in the mesh being baked. */
interface Baking {
  mesh: Mesh;
  tris: number;
  edges: number;
}

export class MeshLoader {
  private readonly parsed = new Map<string, ParsedDat>();
  private readonly baked = new Map<string, Mesh>();
  private readonly sizes = new Map<string, PartSize>();
  /** The files being counted or baked, outermost first: one that comes back to itself is left out instead of going round for ever. */
  private readonly inside: ParsedDat[] = [];
  /** Files, faces and lines so far, every part (limits.ts partFaces). */
  private counted = 0;
  /** The parts nest and repeat into more than can be baked (a damaged file): nothing more is. */
  tooBig: TooBig | null = null;
  readonly errors: string[] = [];

  constructor(
    private readonly files: LDrawFiles,
    private readonly palette: Palette,
  ) {}

  private parse(name: string): ParsedDat | null {
    const key = this.files.keyOf(name);
    const hit = this.parsed.get(key);
    if (hit) return hit;
    const text = this.files.get(name);
    if (text == null) return null;
    const d: ParsedDat = { subrefs: [], tris: [], triColors: [], edges: [], edgeColors: [] };
    for (const line of text.split(/\r?\n/)) {
      const toks = line.split(/\s+/).filter(Boolean);
      if (toks.length === 0) continue;
      const type = qtInt(toks[0]!);
      if (type === null) continue;
      if (type === 1) {
        if (toks.length < 15) continue;
        const color = parseLDrawColor(toks[1]!);
        if (color === null) continue;
        const v = doubles(toks, 2, 12);
        if (!v) continue;
        d.subrefs.push({ color, transform: fromLine(v[0]!, v[1]!, v[2]!, v.slice(3)), child: toks.slice(14).join(' ').trim() });
      } else if (type === 3) {
        if (toks.length < 11) continue;
        const color = parseLDrawColor(toks[1]!);
        if (color === null) continue;
        const v = doubles(toks, 2, 9);
        if (!v) continue;
        d.tris.push(...v);
        d.triColors.push(color);
      } else if (type === 4) {
        if (toks.length < 14) continue;
        const color = parseLDrawColor(toks[1]!);
        if (color === null) continue;
        const v = doubles(toks, 2, 12);
        if (!v) continue;
        d.tris.push(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!, v[6]!, v[7]!, v[8]!);
        d.tris.push(v[0]!, v[1]!, v[2]!, v[6]!, v[7]!, v[8]!, v[9]!, v[10]!, v[11]!);
        d.triColors.push(color, color);
      } else if (type === 2) {
        if (toks.length < 8) continue;
        const color = parseLDrawColor(toks[1]!);
        if (color === null) continue;
        const v = doubles(toks, 2, 6);
        if (!v) continue;
        d.edges.push(...v);
        d.edgeColors.push(color);
      }
    }
    this.parsed.set(key, d);
    return d;
  }

  private fileOf(ref: SubRef): ParsedDat | null {
    if (ref.file === undefined) ref.file = this.parse(ref.child);
    return ref.file;
  }

  /** Add up what `dat` and the files it uses come to; false when that is too much for any importer. */
  private count(dat: ParsedDat, size: PartSize): boolean {
    const tris = dat.triColors.length;
    const edges = dat.edgeColors.length;
    // Each file it names too: a file can name itself thousands of times and
    // never add a face.
    this.counted += SUBFILE_COST + dat.subrefs.length + tris + edges;
    this.tooBig = this.inside.length >= MAX_SUBFILE_DEPTH ? 'anywhere' : tooBig('partFaces', this.counted);
    if (this.tooBig === 'anywhere') return false;
    size.tris += tris;
    size.edges += edges;
    this.inside.push(dat);
    for (const ref of dat.subrefs) {
      const child = this.fileOf(ref);
      if (child && !this.inside.includes(child) && !this.count(child, size)) return false;
    }
    this.inside.pop();
    return true;
  }

  private bake(out: Baking, dat: ParsedDat, m: Mat4, parentColor: number): void {
    const colors = new Map<number, number>();
    const resolve = (code: number) => {
      let c = colors.get(code);
      if (c === undefined) {
        const rgba = code === 16 ? this.palette.color(parentColor === 16 ? 7 : parentColor) : code === 24 ? this.palette.color(0) : this.palette.color(code);
        c = pack(rgba.r, rgba.g, rgba.b, rgba.a);
        colors.set(code, c);
      }
      return c;
    };
    const place = (from: number[], to: Float64Array, at: number) => {
      for (let i = 0; i < from.length; i += 3, at += 3) {
        const x = from[i]!,
          y = from[i + 1]!,
          z = from[i + 2]!;
        to[at] = m[0]! * x + m[1]! * y + m[2]! * z + m[3]!;
        to[at + 1] = m[4]! * x + m[5]! * y + m[6]! * z + m[7]!;
        to[at + 2] = m[8]! * x + m[9]! * y + m[10]! * z + m[11]!;
      }
    };
    place(dat.tris, out.mesh.tri, out.tris * 9);
    for (const c of dat.triColors) out.mesh.triColor[out.tris++] = resolve(c);
    place(dat.edges, out.mesh.edge, out.edges * 6);
    for (const c of dat.edgeColors) out.mesh.edgeColor[out.edges++] = resolve(c);
    this.inside.push(dat);
    for (const ref of dat.subrefs) {
      const child = this.fileOf(ref);
      if (!child || this.inside.includes(child)) {
        this.errors.push(`Unresolved subfile ${ref.child}`);
        continue;
      }
      this.bake(out, child, multiply(m, ref.transform), ref.color === 16 ? parentColor : ref.color);
    }
    this.inside.pop();
  }

  /**
   * What a part comes to in this color, without baking it; null when the
   * library hasn't got it, or it is too big for any importer.
   */
  sizeOf(datRef: string, topColor = 16): PartSize | null {
    if (this.tooBig === 'anywhere') return null;
    const key = `${this.files.keyOf(datRef)}|${topColor}`;
    const hit = this.sizes.get(key);
    if (hit) return hit;
    const dat = this.parse(datRef);
    if (!dat) return null;
    const size: PartSize = { tris: 0, edges: 0 };
    if (!this.count(dat, size)) return null;
    this.sizes.set(key, size);
    return size;
  }

  /** A part's mesh in its own coordinates, or null when the library hasn't got it (or it is `tooBig`). */
  loadPart(datRef: string, topColor = 16): Mesh | null {
    const dat = this.parse(datRef);
    if (!dat) {
      this.errors.push(`Unresolved part ${datRef}`);
      return null;
    }
    const key = `${this.files.keyOf(datRef)}|${topColor}`;
    const hit = this.baked.get(key);
    if (hit) return hit;
    const size = this.sizeOf(datRef, topColor);
    if (!size || this.tooBig) return null;
    const out: Baking = { mesh: newMesh(size.tris, size.edges), tris: 0, edges: 0 };
    this.bake(out, dat, identity(), topColor);
    this.baked.set(key, out.mesh);
    return out.mesh;
  }
}
