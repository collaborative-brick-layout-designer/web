// "Stronger stud outlines": the desktop's src/import/look/StudOutlines.cpp.
// Every stud that can be seen from above gets a ring 2.75 px wide at 32 px a
// stud, darker than the stud, or lighter on a dark one. The rings' smooth
// edges are worked out here from the distance to the circle, where the
// desktop has Qt draw them: they differ by a shade at the very edge.

import type { Mesh } from './geom';
import { fromLab, toLab } from './labColor';
import { qRound, type Image, type Rect } from './rasterize';
import { plainColor, type HeightMap } from './relief';

const LDU_PER_STUD = 20;
/** A stud is 6 LDU from its center to its rim, a Duplo stud about 12. */
const MIN_RADIUS = 5;
const MAX_RADIUS = 14;
/** LDraw's circles have 16 or 48. */
const MIN_CORNERS = 12;

export interface Stud {
  /** LDU, on the picture's x and y. */
  x: number;
  z: number;
  radius: number;
  top: number;
}

/** The studs that can be seen from above: round, level rims the size of a stud, with nothing over them. */
export function studsOf(mesh: Mesh, canvas: Rect, heights: HeightMap): Stud[] {
  // Level lines that meet end to end, as groups of corners.
  const index = new Map<string, number>();
  const corners: number[] = [];
  const parent: number[] = [];
  const root = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const E = mesh.edge;
  const corner = (o: number) => {
    const key = `${qRound(E[o]! * 20)},${qRound(E[o + 1]! * 20)},${qRound(E[o + 2]! * 20)}`;
    let at = index.get(key);
    if (at === undefined) {
      at = parent.length;
      index.set(key, at);
      corners.push(E[o]!, E[o + 1]!, E[o + 2]!);
      parent.push(at);
    }
    return at;
  };
  for (let o = 0; o < mesh.edgeColor.length * 6; o += 6) {
    if (Math.abs(E[o + 1]! - E[o + 4]!) > 0.05 || Math.hypot(E[o + 3]! - E[o]!, E[o + 5]! - E[o + 2]!) > MAX_RADIUS) continue;
    const a = root(corner(o));
    const b = root(corner(o + 3));
    parent[a] = b;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < parent.length; i++) {
    const r = root(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  }

  // The round ones; of a stud's rims, the outer one at the top.
  const found = new Map<string, Stud>();
  for (const group of groups.values()) {
    if (group.length < MIN_CORNERS) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const i of group) {
      x += corners[i * 3]!;
      y += corners[i * 3 + 1]!;
      z += corners[i * 3 + 2]!;
    }
    x /= group.length;
    y /= group.length;
    z /= group.length;
    let least = 1e9;
    let most = 0;
    for (const i of group) {
      const r = Math.hypot(corners[i * 3]! - x, corners[i * 3 + 2]! - z);
      least = Math.min(least, r);
      most = Math.max(most, r);
    }
    if (least < MIN_RADIUS || most > MAX_RADIUS || most - least > 0.1) continue;
    const key = `${qRound(x)},${qRound(z)}`;
    const was = found.get(key);
    if (!was || y > was.top + 0.05 || (y === was.top + 0.05 && most > was.radius)) found.set(key, { x, z, radius: most, top: y });
  }

  const out: Stud[] = [];
  for (const s of found.values()) {
    const x = Math.floor((s.x / LDU_PER_STUD - canvas.x) * heights.pxPerStud);
    const y = Math.floor((s.z / LDU_PER_STUD - canvas.y) * heights.pxPerStud);
    if (x < 0 || y < 0 || x >= heights.width || y >= heights.height) continue;
    // Nothing over it; a hollow stud is up to a plate deep.
    const seen = heights.top[y * heights.width + x]!;
    if (seen <= s.top + 1 && seen >= s.top - 8) out.push(s);
  }
  // The desktop's order: where rings touch, the later one is on top.
  return out.sort((a, b) => qRound(a.x) - qRound(b.x) || qRound(a.z) - qRound(b.z));
}

/** A half covered stud's own color: the middle one, by lightness, of a few points on its top. */
function colorOf(picture: Image, s: Stud, atX: number, atY: number, pxPerStud: number, heights: HeightMap | null): [number, number, number] {
  const pixel = (x: number, y: number) => plainColor(picture.px[y * picture.width + x]!);
  if (!heights) return pixel(Math.floor(atX), Math.floor(atY));
  const r = ((0.5 * s.radius) / LDU_PER_STUD) * pxPerStud;
  const seen: { light: number; color: [number, number, number] }[] = [];
  for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]] as const) {
    const x = Math.floor(atX + dx);
    const y = Math.floor(atY + dy);
    if (x < 0 || y < 0 || x >= picture.width || y >= picture.height || heights.top[y * heights.width + x]! > s.top + 1) continue;
    const color = pixel(x, y);
    seen.push({ light: toLab(...color)[0], color });
  }
  if (seen.length === 0) return pixel(Math.floor(atX), Math.floor(atY));
  seen.sort((a, b) => a.light - b.light);
  return seen[seen.length >> 1]!.color;
}

/** `plain` with a ring around each stud. With `heights` (its size), only where nothing covers the ring. */
export function outlineStuds(plain: Image, studs: readonly Stud[], canvas: Rect, heights: HeightMap | null): Image {
  const px = plain.px.slice();
  const pxPerStud = plain.width / canvas.width;
  for (const s of studs) {
    const atX = (s.x / LDU_PER_STUD - canvas.x) * pxPerStud;
    const atY = (s.z / LDU_PER_STUD - canvas.y) * pxPerStud;
    if (atX < 0 || atY < 0 || atX >= plain.width || atY >= plain.height) continue;
    // Its own color, a clear step darker; lighter where that can't show.
    const lab = toLab(...colorOf(plain, s, atX, atY, pxPerStud, heights));
    lab[0] = Math.max(0, Math.min(100, lab[0] + (lab[0] < 30 ? 38 : -38)));
    const [r, g, b] = fromLab(lab);
    // 2.75 px wide at 32 px a stud; a Duplo stud's is wider.
    const half = ((2.75 / 32) * Math.sqrt(s.radius / 6) * pxPerStud) / 2;
    const radius = (s.radius / LDU_PER_STUD) * pxPerStud;
    const reach = Math.ceil(radius + half + 1);
    const x0 = Math.max(0, Math.floor(atX) - reach);
    const x1 = Math.min(plain.width - 1, Math.floor(atX) + reach);
    const y0 = Math.max(0, Math.floor(atY) - reach);
    const y1 = Math.min(plain.height - 1, Math.floor(atY) + reach);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const cover = half + 0.5 - Math.abs(Math.hypot(x + 0.5 - atX, y + 0.5 - atY) - radius);
        if (cover <= 0) continue;
        const i = y * plain.width + x;
        if (heights && heights.top[i]! > s.top + 1) continue;
        const c = Math.min(1, cover);
        const was = px[i]!;
        const mix = (top: number, shift: number) => Math.round(top * c + ((was >>> shift) & 0xff) * (1 - c));
        px[i] = ((mix(255, 24) << 24) | (mix(r, 16) << 16) | (mix(g, 8) << 8) | mix(b, 0)) >>> 0;
      }
  }
  return { width: plain.width, height: plain.height, px };
}
