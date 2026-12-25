// HD pictures (HD packs): which parts have one switched on, and the picture
// to draw at a given size. Only the drawing changes: a part's size, its
// outline and where it is come from its own picture everywhere, so a pack
// on or off changes nothing in a layout.
//
// The map asks for a picture by how big it is drawn: the full one only when
// it's looked at closely, else a smaller copy (twice the part's own size, the
// same, half, a quarter…), made when it arrives. So a big layout zoomed out
// costs what it did, and doesn't shimmer: a picture drawn at a fiftieth of
// its size skips most of its pixels, and studs then make patterns of rings
// that aren't there.

import { useCallback, useSyncExternalStore } from 'react';
import type Konva from 'konva';
import type { PartWire } from '../api';
import { forgetSprite, loadSprite } from '../editor/render/spriteCache';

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
  /** Twice as big as the part's own picture (16 px a stud), as big, half as big, and so on. */
  small: readonly CanvasImageSource[];
  /** 32 px a stud. */
  full: HTMLImageElement;
}

const HD_SCALE = 4;

/** Part key -> its HD picture's address, for the packs that are on. */
let shown: ReadonlyMap<string, string> = new Map();
/** Their addresses. */
let shownUrls: ReadonlySet<string> = new Set();
/** Packs are on, but the server's list of them hasn't come yet. */
let listPending = false;
const levels = new Map<string, HdLevels>();
/** Being loaded; each settles when it has come or failed, and never rejects. */
const loading = new Map<string, Promise<void>>();
/** Pictures that didn't come: how often, and when to ask again. */
const failed = new Map<string, { times: number; retryAt: number }>();
/** While above 0 every part draws its own picture (withOwnPictures). */
let paused = 0;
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
export function setHdPictures(next: ReadonlyMap<string, string>, opts: { listPending?: boolean } = {}): void {
  const before = shown;
  shown = next;
  shownUrls = new Set(next.values());
  listPending = opts.listPending === true;
  // Those of a pack switched off, removed or updated are let go: a full
  // picture takes up to a hundred MB while it's drawn close.
  for (const url of [...levels.keys(), ...failed.keys()]) if (!shownUrls.has(url)) drop(url);
  for (const [key, set] of [...listeners]) if (before.get(key) !== next.get(key)) for (const l of [...set]) l();
}

function drop(url: string): void {
  levels.delete(url);
  failed.delete(url);
  forgetSprite(url);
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
  if (!loading.has(url) && (failed.get(url)?.retryAt ?? 0) <= Date.now()) load(key, url);
  return null;
}

/** The wait before a picture that didn't come is asked for again: 10 s, then twice as long each time, up to 5 minutes. */
export const hdRetryDelay = (times: number): number => Math.min(300_000, 10_000 * 2 ** (times - 1));

function load(key: string, url: string): void {
  const done = loadSprite(url)
    .then((img) => {
      if (!shownUrls.has(url)) return drop(url); // switched off meanwhile
      const made = levelsOf(img);
      if (!made) throw new Error('no canvas');
      failed.delete(url);
      levels.set(url, made);
      if (shown.get(key) === url) for (const l of [...(listeners.get(key) ?? [])]) l();
    })
    .catch(() => {
      // The part keeps its own picture. Every redraw comes by here: without a
      // pause a big layout would ask again and again.
      forgetSprite(url);
      if (!shownUrls.has(url)) return;
      const times = (failed.get(url)?.times ?? 0) + 1;
      failed.set(url, { times, retryAt: Date.now() + hdRetryDelay(times) });
    })
    .finally(() => loading.delete(url));
  loading.set(url, done);
}

/**
 * Waits until these parts' HD pictures can be drawn, so an exported, printed
 * or shared picture isn't a mix of them and the parts' own. One that fails,
 * or takes longer than `timeoutMs` in all, is left to the part's own picture.
 */
export async function hdPicturesReady(parts: () => Iterable<PartWire | undefined>, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (listPending && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  if (shown.size === 0) return;
  const waiting = new Set<Promise<void>>();
  for (const part of parts()) {
    if (hdLevelsOf(part)) continue;
    const url = hdUrlOf(part);
    const one = url ? loading.get(url) : undefined;
    if (one) waiting.add(one);
  }
  if (waiting.size > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(waiting), new Promise((r) => (timer = setTimeout(r, Math.max(0, end - Date.now()))))]);
    clearTimeout(timer);
  }
  // The parts on the map take them over (useHdLevels) before the next draw.
  await new Promise((r) => setTimeout(r, 0));
}

/**
 * Draws with the parts' own pictures, whatever is on: for a picture that is
 * kept on the server for everyone (a module's, a layout's card).
 */
export function withOwnPictures<T>(draw: () => T): T {
  paused++;
  try {
    return draw();
  } finally {
    paused--;
  }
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
  const small: HTMLCanvasElement[] = [];
  let from: CanvasImageSource = full;
  for (let k = 2 / HD_SCALE; small.length < 2 || Math.max(full.naturalWidth, full.naturalHeight) * k >= 2; k /= 2) {
    const next = halved(from, full.naturalWidth * k, full.naturalHeight * k);
    if (!next) return null;
    small.push(next);
    from = next;
  }
  return { small, full };
}

/** The level for a picture drawn at `scale` times its part's own size. */
export function levelFor(hd: HdLevels, scale: number): CanvasImageSource {
  if (scale > 2.001) return hd.full;
  // The smallest that still has a pixel for each one drawn (a hair over is still it).
  let i = 0;
  while (i + 1 < hd.small.length && scale <= 1.001 / 2 ** i) i++;
  return hd.small[i]!;
}

/**
 * How big a canvas is being drawn: pixels per map unit. Asked once for all
 * the parts of one draw, which share it (a part's turn doesn't matter):
 * reading the canvas's transform for each of thousands took as long as
 * drawing them.
 */
let drawing: { ctx: unknown; scale: number } | null = null;
function scaleOf(c: CanvasRenderingContext2D): number {
  if (drawing?.ctx !== c) {
    const m = c.getTransform();
    if (!drawing) queueMicrotask(() => (drawing = null)); // a draw never waits, so it's over by then
    drawing = { ctx: c, scale: Math.hypot(m.a, m.b) };
  }
  return drawing.scale;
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
    if (paused > 0) {
      const own = (shape as Konva.Image).image();
      if (own) c.drawImage(own, 0, 0, shape.width(), shape.height());
      return;
    }
    c.drawImage(levelFor(hd, scaleOf(c)), 0, 0, shape.width(), shape.height());
  };
}

/** Test hook. */
export function _resetHdPicturesForTests(): void {
  setHdPictures(new Map());
  levels.clear();
  loading.clear();
  failed.clear();
}
