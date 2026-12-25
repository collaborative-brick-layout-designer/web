// HD pictures (HD packs): which parts have one switched on, and the picture
// to draw at a given size. Only the drawing changes: a part's size, its
// outline and where it is come from its own picture everywhere, so a pack
// on or off changes nothing in a layout.
//
// The map asks for a picture by how big it is drawn: the full one only when
// it's looked at closely, else a copy at once or twice the size of the
// part's own picture, made when it arrives. So a big layout zoomed out
// costs what it did.

import { useCallback, useSyncExternalStore } from 'react';
import type Konva from 'konva';
import type { PartWire } from '../api';
import { loadSprite } from '../editor/render/spriteCache';

/** One pack as the server lists it (GET /api/parts/hd-packs). */
export interface HdPack {
  id: string;
  name: string;
  parent: string;
  version: string;
  hash: string;
  /** Part key (lower case) -> file name without .png. */
  pictures: Record<string, string>;
}

export interface HdLevels {
  /** As big as the part's own picture (8 px a stud), and twice that. */
  at8: CanvasImageSource;
  at16: CanvasImageSource;
  /** 32 px a stud. */
  full: HTMLImageElement;
}

const HD_SCALE = 4;

/** Part key -> its HD picture's address, for the packs that are on. */
let shown: ReadonlyMap<string, string> = new Map();
const levels = new Map<string, HdLevels>();
const wanted = new Set<string>();
const listeners = new Map<string, Set<() => void>>();

export function hdPictureUrl(pack: Pick<HdPack, 'id' | 'hash'>, file: string): string {
  return `/parts/hd/${pack.id}/${pack.hash}/${encodeURIComponent(file)}.png`;
}

/** The pictures of the packs in `on` (a person's choice; ids that aren't installed do nothing). */
export function hdPicturesFor(packs: readonly HdPack[] | undefined, on: readonly string[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of packs ?? []) {
    if (!on?.includes(p.id)) continue;
    for (const [key, file] of Object.entries(p.pictures)) if (!out.has(key)) out.set(key, hdPictureUrl(p, file));
  }
  return out;
}

/** Switches to these pictures; the parts that change are drawn again. */
export function setHdPictures(next: ReadonlyMap<string, string>): void {
  const before = shown;
  shown = next;
  for (const [key, set] of [...listeners]) if (before.get(key) !== next.get(key)) for (const l of [...set]) l();
}

/** The part's key when it can have an HD picture: a library's own part, never one somebody uploaded. */
function hdKey(part: Pick<PartWire, 'key' | 'source' | 'noSprite'> | undefined | null): string {
  return part && part.source === 'bundled' && !part.noSprite ? part.key.toLowerCase() : '';
}

/** Its HD picture's address, when a pack that has one is on. */
export function hdUrlOf(part: Pick<PartWire, 'key' | 'source' | 'noSprite'> | undefined | null): string | null {
  return shown.get(hdKey(part)) ?? null;
}

function subscribe(key: string, listener: () => void): () => void {
  if (!key) return () => undefined;
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(key);
  };
}

/** `hdUrlOf`, kept up to date: for an <img>. */
export function useHdUrl(part: PartWire | undefined | null): string | null {
  const key = hdKey(part);
  return useSyncExternalStore(useCallback((l: () => void) => subscribe(key, l), [key]), () => shown.get(key) ?? null);
}

/** The part's HD picture ready to draw, or null (none, or still loading: draw its own). Asks for it. */
export function hdLevelsOf(part: PartWire | undefined | null): HdLevels | null {
  const key = hdKey(part);
  const url = key ? shown.get(key) : undefined;
  if (!url) return null;
  const have = levels.get(url);
  if (have) return have;
  if (!wanted.has(url)) {
    wanted.add(url);
    loadSprite(url).then(
      (img) => {
        const made = levelsOf(img);
        if (!made) return;
        levels.set(url, made);
        if (shown.get(key) === url) for (const l of [...(listeners.get(key) ?? [])]) l();
      },
      // It keeps its own picture; the next look asks again.
      () => wanted.delete(url),
    );
  }
  return null;
}

/** `hdLevelsOf`, kept up to date: for a part on the map. */
export function useHdLevels(part: PartWire | undefined | null): HdLevels | null {
  const key = hdKey(part);
  return useSyncExternalStore(useCallback((l: () => void) => subscribe(key, l), [key]), () => hdLevelsOf(part));
}

function halved(from: CanvasImageSource, w: number, h: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(from, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function levelsOf(full: HTMLImageElement): HdLevels | null {
  const w = full.naturalWidth / HD_SCALE;
  const h = full.naturalHeight / HD_SCALE;
  const at16 = halved(full, w * 2, h * 2);
  const at8 = at16 && halved(at16, w, h);
  return at16 && at8 ? { at8, at16, full } : null;
}

/** The level for a picture drawn at `scale` times its part's own size. */
export function levelFor(hd: HdLevels, scale: number): CanvasImageSource {
  return scale <= 1.001 ? hd.at8 : scale <= 2.001 ? hd.at16 : hd.full;
}

/**
 * For a Konva image of a part: draws its HD picture where its own would go,
 * sharp enough for the canvas it is drawn on (the screen, a print, a
 * picture). The map's unit is 8 px a stud, which is what the own picture of
 * every part with an HD one has.
 */
export function hdSceneFunc(hd: HdLevels): (ctx: Konva.Context, shape: Konva.Shape) => void {
  return (ctx, shape) => {
    const c = ctx._context;
    const m = c.getTransform();
    c.drawImage(levelFor(hd, Math.hypot(m.a, m.b)), 0, 0, shape.width(), shape.height());
  };
}

/** Test hook. */
export function _resetHdPicturesForTests(): void {
  setHdPictures(new Map());
  levels.clear();
  wanted.clear();
}
