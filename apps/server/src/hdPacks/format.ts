// An HD pack: sharper pictures for the parts of one folder of a parts
// library ("Train HD" for Train/). Pictures and credits only, no part data,
// so it never changes a part's size, its connections or a layout. The
// desktop app's src/parts/HdPacks.h reads the same file; the tool that makes
// packs, and what each field means: scripts/hd-parts in the desktop repo.

/** Who made what a picture was drawn from. The licenses (CC BY) ask to show this. */
export interface HdCredit {
  author: string;
  license: string;
  source?: string;
  changes?: string;
}

export interface HdPicture {
  /** The part's file name without its ending, as the pack spells it. */
  name: string;
  /** SHA-256 of the part's own picture it was drawn from. */
  of: string;
  /** Indexes into `credits`. */
  credits: number[];
}

export interface HdPackInfo {
  id: string;
  name: string;
  /** The folder of a parts library it has pictures for. */
  parent: string;
  version: string;
  /** The oldest server that can use it. */
  minWeb?: string;
  credits: HdCredit[];
  /** By name, lower case. */
  pictures: Map<string, HdPicture>;
}

/** A picture is this many times its part's own. */
export const HD_SCALE = 4;
/** What the parts' own pictures have to be: BlueBrick's 8 px a stud. */
export const HD_LIMITS = {
  maxZipBytes: 100 * 1024 * 1024,
  maxPackJsonBytes: 4 * 1024 * 1024,
  maxPictureBytes: 8 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxPictures: 4000,
  maxSide: 16384,
  maxPixels: 40_000_000,
} as const;

const PACK_ID = /^hd-[a-z0-9][a-z0-9-]{0,60}$/;
const VERSION = /^\d{1,5}(\.\d{1,5}){1,3}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** ASCII, and a plain file name on any computer. */
const PICTURE_NAME = /^(?![. ])[ -~]{1,120}(?<![. ])$/;
const isPictureName = (name: string): boolean => PICTURE_NAME.test(name) && !/[/\\:*?"<>|]/.test(name);

export const isPackId = (v: unknown): v is string => typeof v === 'string' && PACK_ID.test(v);

const text = (o: Record<string, unknown>, key: string): string => (typeof o[key] === 'string' ? (o[key] as string).trim().slice(0, 300) : '');
const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** pack.json, checked; null when it isn't one this server can read. */
export function parseHdPack(json: string): HdPackInfo | null {
  let o: Record<string, unknown>;
  try {
    o = object(JSON.parse(json));
  } catch {
    return null;
  }
  if (o.format !== 1 || o.kind !== 'hd-pictures') return null;
  const id = text(o, 'id');
  const name = text(o, 'name');
  const parent = text(o, 'parent');
  const version = text(o, 'version');
  const minWeb = text(object(o.minAppVersion), 'web');
  if (!isPackId(id) || !name || !isPictureName(parent) || !VERSION.test(version) || (minWeb && !VERSION.test(minWeb))) return null;
  const credits: HdCredit[] = [];
  for (const raw of Array.isArray(o.credits) ? o.credits : []) {
    const c = object(raw);
    const author = text(c, 'author');
    const license = text(c, 'license');
    if (!author || !license) return null;
    const source = text(c, 'source');
    const changes = text(c, 'changes');
    credits.push({ author, license, ...(/^https?:\/\/[^\s"<>]+$/.test(source) ? { source } : {}), ...(changes ? { changes } : {}) });
  }
  const entries = Object.entries(object(o.pictures));
  if (entries.length === 0 || entries.length > HD_LIMITS.maxPictures) return null;
  const pictures = new Map<string, HdPicture>();
  for (const [key, raw] of entries) {
    const p = object(raw);
    const of = text(p, 'of');
    const numbers = Array.isArray(p.credits) ? p.credits : [];
    // Without a credit it can't be shown the way its license asks.
    if (!isPictureName(key) || !SHA256.test(of) || numbers.length === 0 || pictures.has(key.toLowerCase())) return null;
    if (!numbers.every((n): n is number => Number.isInteger(n) && n >= 0 && n < credits.length)) return null;
    pictures.set(key.toLowerCase(), { name: key, of, credits: numbers });
  }
  return { id, name, parent, version, ...(minWeb ? { minWeb } : {}), credits, pictures };
}

/** Compares "1.10" and "1.9" part by part. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Whether a picture of this size may be opened at all. */
export function hdSizeAllowed(size: { w: number; h: number } | null): size is { w: number; h: number } {
  return !!size && size.w > 0 && size.h > 0 && size.w <= HD_LIMITS.maxSide && size.h <= HD_LIMITS.maxSide && size.w * size.h <= HD_LIMITS.maxPixels;
}
