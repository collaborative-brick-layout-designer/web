// "Shading for height": the desktop's src/import/look/Relief.cpp, step for
// step. A small lightness step by height, darker slopes with a little light
// from the top left, and a soft shadow at the foot of a drop. Studs, rails
// and plates are too low to count.

import type { Mesh } from './geom';
import { fromLab, toLab } from './labColor';
import { packPremul, qRound, type Image, type Rect } from './rasterize';

const LDU_PER_STUD = 20;
const MAP_PX_PER_STUD = 8;
/** Lower than this is a plate or a rail, not a height difference (a brick is 24). */
const MIN_RISE = 24;
const NOTHING = Math.fround(-1e9);

/** The surface seen from above, one height for each pixel. */
export interface HeightMap {
  width: number;
  height: number;
  pxPerStud: number;
  /** LDU, up is more; NOTHING where the part isn't. */
  top: Float32Array;
  /** The same without studs, rails and other narrow things. */
  ground: Float32Array;
  /** The surface's lean: its normal's share to the right and down the picture. */
  nx: Float32Array;
  ny: Float32Array;
}

const has = (m: HeightMap, i: number) => m.top[i]! > NOTHING / 2;

/** The lowest (sign 1) or highest (sign -1) value within `reach` pixels each way, over the pixels that have one. */
function spread(input: Float32Array, w: number, h: number, reach: number, sign: 1 | -1): Float32Array {
  const pass = (from: Float32Array, alongX: boolean) => {
    const to = new Float32Array(from.length).fill(NOTHING);
    const n = alongX ? w : h;
    const lines = alongX ? h : w;
    const step = alongX ? 1 : w;
    const queue = new Int32Array(n); // places still in reach, best first
    for (let line = 0; line < lines; line++) {
      const start = alongX ? line * w : line;
      let first = 0;
      let last = 0;
      let next = 0;
      for (let i = 0; i < n; i++) {
        for (; next < n && next <= i + reach; next++) {
          const v = from[start + next * step]!;
          if (v < NOTHING / 2) continue;
          while (last > first && !(sign * from[start + queue[last - 1]! * step]! < sign * v)) last--;
          queue[last++] = next;
        }
        while (first < last && queue[first]! < i - reach) first++;
        if (first < last) to[start + i * step] = from[start + queue[first]! * step]!;
      }
    }
    return to;
  };
  return pass(pass(input, true), false);
}

export function heightsOf(mesh: Mesh, canvas: Rect, pxPerStud: number): HeightMap {
  const width = qRound(canvas.width * pxPerStud);
  const height = qRound(canvas.height * pxPerStud);
  const n = width * height;
  const top = new Float32Array(n).fill(NOTHING);
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const k = pxPerStud / LDU_PER_STUD;
  const T = mesh.tri;
  const ox = canvas.x * pxPerStud;
  const oy = canvas.y * pxPerStud;
  for (let o = 0; o < mesh.triColor.length * 9; o += 9) {
    const px0 = T[o]! * k - ox;
    const py0 = T[o + 2]! * k - oy;
    const px1 = T[o + 3]! * k - ox;
    const py1 = T[o + 5]! * k - oy;
    const px2 = T[o + 6]! * k - ox;
    const py2 = T[o + 8]! * k - oy;
    const ax = px1 - px0;
    const ay = py1 - py0;
    const bx = px2 - px0;
    const by = py2 - py0;
    const area = ax * by - ay * bx;
    if (Math.abs(area) < 1e-9) continue;
    const h0 = T[o + 1]!;
    const h1 = T[o + 4]! - h0;
    const h2 = T[o + 7]! - h0;
    // How much it rises for each LDU right and down; its normal leans the other way.
    const gx = ((h1 * by - h2 * ay) / area) * k;
    const gy = ((h2 * ax - h1 * bx) / area) * k;
    const length = Math.sqrt(gx * gx + gy * gy + 1);
    const x0 = Math.max(0, Math.floor(Math.min(px0, px1, px2)));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(px0, px1, px2)));
    const y0 = Math.max(0, Math.floor(Math.min(py0, py1, py2)));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(py0, py1, py2)));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - px0;
        const dy = y + 0.5 - py0;
        const u = (dx * by - dy * bx) / area;
        const v = (dy * ax - dx * ay) / area;
        if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
        const i = y * width + x;
        const up = Math.fround(h0 + u * h1 + v * h2);
        if (up <= top[i]!) continue;
        top[i] = up;
        nx[i] = -gx / length;
        ny[i] = -gy / length;
      }
  }
  // A stud is 0.6 stud wide: what is narrower than 0.75 is not ground.
  const reach = Math.max(1, qRound(0.375 * pxPerStud));
  const ground = spread(spread(top, width, height, reach, 1), width, height, reach, -1);
  for (let i = 0; i < n; i++) if (!(top[i]! > NOTHING / 2)) ground[i] = NOTHING;
  return { width, height, pxPerStud, top, ground, nx, ny };
}

/** Whether the part is a ramp along the picture's x (or y): a steady climb from one end to the other. */
function climbs(m: HeightMap, alongX: boolean): boolean {
  const n = alongX ? m.width : m.height;
  const across = alongX ? m.height : m.width;
  const at = (i: number, j: number) => (alongX ? j * m.width + i : i * m.width + j);
  let first = n;
  let last = -1;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < across; j++)
      if (has(m, at(i, j))) {
        first = Math.min(first, i);
        last = Math.max(last, i);
        break;
      }
  const STEPS = 8;
  if (last - first < 4 * STEPS) return false;
  const groups: number[][] = Array.from({ length: STEPS }, () => []);
  for (let i = first; i <= last; i++) {
    const s = Math.floor(((i - first) * STEPS) / (last - first + 1));
    for (let j = 0; j < across; j++) if (has(m, at(i, j))) groups[s]!.push(m.ground[at(i, j)]!);
  }
  const step = groups.map((g) => (g.length ? Float32Array.from(g).sort()[g.length >> 1]! : NOTHING));
  const rise = step[STEPS - 1]! - step[0]!;
  // From middle to middle of the outer steps: 7/8 of the way.
  if (Math.abs((rise * STEPS) / (STEPS - 1)) < MIN_RISE) return false;
  // Steadily: never back down, and not all at once.
  for (let s = 1; s < STEPS; s++) {
    const up = ((step[s]! - step[s - 1]!) * (rise > 0 ? 1 : -1)) / Math.abs(rise);
    if (up < -0.1 || up > 0.5) return false;
  }
  // Most of each step is that high: not a hill beside a plain.
  return groups.every((g, s) => g.filter((v) => Math.abs(v - step[s]!) <= 0.3 * Math.abs(rise)).length >= 0.6 * g.length);
}

/** The height the shading starts from: a ramp's low end, else the lowest height a good share of the part has. */
export function baseOf(mesh: Mesh, canvas: Rect): number {
  const m = heightsOf(mesh, canvas, MAP_PX_PER_STUD);
  let n = 0;
  const all = new Float32Array(m.top.length);
  for (let i = 0; i < m.top.length; i++) if (has(m, i)) all[n++] = m.ground[i]!;
  if (n === 0) return 0;
  const sorted = all.subarray(0, n).sort();
  const low = sorted[Math.floor(0.02 * (n - 1))]!;
  if (climbs(m, true) || climbs(m, false)) return low;
  for (let i = 0, j = 0; i < n; i++) {
    while (j < n && sorted[j]! <= sorted[i]! + 4) j++;
    if (j - i >= 0.15 * n) return sorted[i]!;
  }
  return low;
}

/** A pixel's color without its alpha (Qt's qUnpremultiply). */
export function plainColor(p: number): [number, number, number] {
  const a = p >>> 24;
  if (a === 0) return [0, 0, 0];
  const c = (shift: number) => {
    const v = (p >>> shift) & 0xff;
    return a === 255 ? v : Math.min(255, Math.round((v * 255) / a));
  };
  return [c(16), c(8), c(0)];
}

/** The lightness the part mostly has: a very light one gets darker as it rises, there being no room above. */
function isLight(picture: Image): boolean {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < picture.height; y += 4)
    for (let x = 0; x < picture.width; x += 4) {
      const p = picture.px[y * picture.width + x]!;
      if (p >>> 24 < 128) continue;
      sum += toLab(...plainColor(p))[0];
      n++;
    }
  return n > 0 && sum / n > 80;
}

/** How much lighter a surface is drawn for its height alone. */
function stepFor(rise: number, darkenUp: boolean): number {
  if (Math.abs(rise) <= MIN_RISE / 3) return 0;
  const step = Math.max(-10, Math.min(10, (rise / 24) * 2));
  return darkenUp ? -step : step;
}

/** `plain` with the heights shaded in (`m` is its size). Where the part is level at `base`, the colors stay as they were. */
export function shadeRelief(plain: Image, m: HeightMap, base: number): Image {
  const px = plain.px.slice();
  const darkenUp = isLight(plain);
  // The soft shadow at the foot of a drop: how much higher it gets within a few distances, beyond what a slope does.
  const shadow = new Float32Array(m.top.length);
  for (const [studs, strength] of [
    [0.1, 9],
    [0.2, 7],
    [0.32, 5],
    [0.45, 4],
  ] as const) {
    const up = spread(m.ground, m.width, m.height, Math.max(1, qRound(studs * m.pxPerStud)), -1);
    for (let i = 0; i < shadow.length; i++) {
      if (!has(m, i)) continue;
      const drop = up[i]! - m.ground[i]! - 2 * studs * LDU_PER_STUD;
      shadow[i] = shadow[i]! + Math.fround(strength * Math.max(0, Math.min(1, (drop - 8) / 32)));
    }
  }
  for (let i = 0; i < px.length; i++) {
    const p = px[i]!;
    const a = p >>> 24;
    if (a === 0 || !has(m, i)) continue;
    let change = stepFor(m.ground[i]! - base, darkenUp) - shadow[i]!;
    const steep = Math.hypot(m.nx[i]!, m.ny[i]!);
    // Over 5 degrees: mostly by how steep it is, whichever way it faces; a little by whether it faces the light at the top left.
    if (steep > 0.08) change += (5 * (-m.nx[i]! - m.ny[i]!)) / Math.SQRT2 - 12 * steep;
    if (Math.abs(change) < 0.05) continue;
    const lab = toLab(...plainColor(p));
    lab[0] = Math.max(0, Math.min(100, lab[0] + change));
    px[i] = packPremul(...fromLab(lab), a);
  }
  return { width: plain.width, height: plain.height, px };
}
