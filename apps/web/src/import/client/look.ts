// What the import dialog can add to a model's picture: the desktop's
// src/import/look/ImportLook.cpp. Only the colors change: the picture keeps
// its size and its see-through parts, so the part's footprint, connection
// points and pick shape stay the same.

import type { ImportLook } from '../look';
import type { Mesh } from './geom';
import type { Image, Rect } from './rasterize';
import { baseOf, heightsOf, shadeRelief } from './relief';
import { outlineStuds, studsOf } from './studOutlines';

/** Shading takes some twenty bytes a pixel: not for more than 200 × 200 studs at an import's 32 px a stud. */
const MAX_SHADED_PIXELS = 200 * 32 * 200 * 32;

export function canShadeHeights(size: { width: number; height: number }): boolean {
  return size.width * size.height <= MAX_SHADED_PIXELS;
}

/** The desktop's words for why (ImportPipeline.cpp). */
export const NO_SHADING = 'No shading for this model: it’s bigger than 200 × 200 studs, and shading it would need too much memory.';

/** Each pixel gets the alpha it had: a ring at the very edge, or over a window, stays inside the part. */
function keepAlpha(picture: Image, plain: Image): void {
  for (let i = 0; i < picture.px.length; i++) {
    const p = picture.px[i]!;
    const now = p >>> 24;
    const before = plain.px[i]! >>> 24;
    if (now === before) continue;
    const part = (shift: number) => (now > 0 ? Math.floor((((p >>> shift) & 0xff) * before + (now >> 1)) / now) : 0);
    picture.px[i] = ((before << 24) | (part(16) << 16) | (part(8) << 8) | part(0)) >>> 0;
  }
}

/** `plain` (the rasterizer's picture of `mesh`, covering `canvas` studs) with that look. No heights when it's too big for them. */
export function withLook(plain: Image, mesh: Mesh, canvas: Rect, look: ImportLook): Image {
  const fine = canShadeHeights(plain);
  const shade = look.heightShading && fine;
  if (!shade && !look.studOutlines) return plain;
  // A very big picture's studs are found on a coarser map of the heights.
  const heights = heightsOf(mesh, canvas, fine ? plain.width / canvas.width : 8);
  let out = plain;
  if (look.studOutlines) out = outlineStuds(out, studsOf(mesh, canvas, heights), canvas, fine ? heights : null);
  if (shade) out = shadeRelief(out, heights, baseOf(mesh, canvas));
  if (out !== plain) keepAlpha(out, plain);
  return out;
}
