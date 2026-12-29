// The HD packs on this server: PARTS_DIR/hd-packs/<id>/ with pack.json and
// the pictures. The folder is all there is to it (no database row), so one
// an admin copies there works after Reload parts or a restart. They are
// outside every parts library: the catalog, the desktop's parts sync and
// exports never see them.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { imageSize, VANILLA_PX_PER_STUD } from '@cld/parts-catalog';
import { env } from '../env.js';
import { bundledSprites, onPartsCacheInvalidated, type BundledSprite, type ScanLogger } from '../routes/parts.js';
import { appVersion } from '../routes/version.js';
import { compareVersions, HD_LIMITS, HD_SCALE, hdSizeAllowed, isPackId, parseHdPack, type HdPackInfo } from './format.js';
import { forgetHdPackList } from './list.js';
import { HdPackRefused, type HdPackFiles } from './zip.js';

export interface InstalledHdPack {
  info: HdPackInfo;
  dir: string;
  /** Changes with any of its files: part of the pictures' addresses. */
  hash: string;
  /** Slugs of the libraries that have its parts; none: nothing to draw. */
  libraries: string[];
  /** Part key (lower case) -> picture file, for the parts whose own picture it was drawn from. */
  usable: Map<string, string>;
}

const packsRoot = () => resolve(env.partsDir, 'hd-packs');

let cache: Promise<InstalledHdPack[]> | null = null;

/** Forget what was read; the next question reads the folders again. */
export function invalidateHdPacks(): void {
  cache = null;
  forgetHdPackList();
}
onPartsCacheInvalidated(invalidateHdPacks);

/** Every pack that can be read, by id. */
export function hdPacks(logger: ScanLogger): Promise<InstalledHdPack[]> {
  if (cache) return cache;
  const mine = load(logger).catch((err: unknown) => {
    if (cache === mine) cache = null;
    throw err;
  });
  cache = mine;
  return mine;
}

/** Whether this server is new enough; a development server has no version and may use any. */
export function serverCanUse(minWeb: string | undefined): boolean {
  const mine = /^v?(\d+(?:\.\d+){1,3})/.exec(appVersion())?.[1];
  return !minWeb || !mine || mine === '0.0.0' || compareVersions(mine, minWeb) >= 0;
}

const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');

/** Whether the part is from `parent`: in a folder of that name, or a library installed on its own under it. */
export function isFrom(s: Pick<BundledSprite, 'folders' | 'slug'>, parent: string): boolean {
  const want = parent.toLowerCase();
  return s.folders.some((f) => f.toLowerCase() === want) || s.slug === slugOf(parent);
}

async function load(logger: ScanLogger): Promise<InstalledHdPack[]> {
  const root = packsRoot();
  let ids: string[];
  try {
    ids = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isPackId(d.name)).map((d) => d.name).sort();
  } catch {
    return []; // no folder: no packs
  }
  if (ids.length === 0) return [];
  const sprites = await bundledSprites(logger);
  const own = new Map<string, Promise<string>>(); // a part's picture -> its SHA-256
  const shaOf = (file: string) => {
    let sha = own.get(file);
    if (!sha) own.set(file, (sha = readFile(file).then((b) => createHash('sha256').update(b).digest('hex'), () => '')));
    return sha;
  };
  const out: InstalledHdPack[] = [];
  for (const id of ids) {
    const dir = join(root, id);
    try {
      const json = await readFile(join(dir, 'pack.json'));
      const info = json.length <= HD_LIMITS.maxPackJsonBytes ? parseHdPack(json.toString('utf8')) : null;
      if (!info || info.id !== id) throw new Error('pack.json is not an HD pack’s');
      const sizes = new Map<string, { w: number; h: number }>();
      const hash = createHash('sha256').update(json);
      for (const [key, p] of [...info.pictures].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const picture = await pictureHead(join(dir, `${p.name}.png`));
        if (!picture) continue; // missing, or not a picture we open: the part keeps its own
        sizes.set(key, picture.size);
        hash.update(`${key}:${picture.sha}\n`);
      }
      const usable = new Map<string, string>();
      const libraries = new Set<string>();
      for (const s of sprites) {
        if (!isFrom(s, info.parent)) continue;
        libraries.add(s.slug);
        const p = info.pictures.get(s.stem.toLowerCase());
        const size = p && sizes.get(p.name.toLowerCase());
        // Only a library's own part, with BlueBrick's own kind of picture, of
        // exactly the size, and the very one the HD picture was drawn from.
        if (!p || !size || s.imported || s.pxPerStud !== VANILLA_PX_PER_STUD || !s.size || !/\.gif$/i.test(s.file)) continue;
        if (size.w !== s.size.w * HD_SCALE || size.h !== s.size.h * HD_SCALE) continue;
        if ((await shaOf(s.file)) === p.of) usable.set(s.key.toLowerCase(), p.name);
      }
      out.push({ info, dir, hash: hash.digest('hex').slice(0, 16), libraries: [...libraries], usable });
    } catch (err) {
      logger.log.warn({ err, pack: id }, 'HD pack left out: it can’t be read');
    }
  }
  return out;
}

/** A picture's size and checksum; null when it is no PNG of an allowed size. */
async function pictureHead(file: string): Promise<{ size: { w: number; h: number }; sha: string } | null> {
  try {
    const f = await open(file);
    try {
      if ((await f.stat()).size > HD_LIMITS.maxPictureBytes) return null;
      const data = await f.readFile();
      const size = imageSize(data);
      if (!hdSizeAllowed(size)) return null;
      return { size, sha: createHash('sha256').update(data).digest('hex') };
    } finally {
      await f.close();
    }
  } catch {
    return null;
  }
}

/** The libraries that have parts from `parent`. */
export async function librariesWith(parent: string, logger: ScanLogger): Promise<string[]> {
  return [...new Set((await bundledSprites(logger)).filter((s) => isFrom(s, parent)).map((s) => s.slug))];
}

/**
 * Puts a checked pack in place whole, over an older version of it. Refuses
 * one whose parts no library here has.
 */
export async function installHdPack(pack: HdPackFiles, logger: ScanLogger): Promise<{ updated: boolean }> {
  const { info, files } = pack;
  if (!serverCanUse(info.minWeb)) throw new HdPackRefused(`${info.name} needs a newer version of this server.`);
  if ((await librariesWith(info.parent, logger)).length === 0) {
    throw new HdPackRefused(`${info.name} has pictures for the ${info.parent} parts, which this server doesn’t have. Install those first.`);
  }
  const root = packsRoot();
  await mkdir(root, { recursive: true });
  // Names with a dot are no pack's id, so a leftover is never read.
  const fresh = join(root, `.new-${randomUUID()}`);
  const old = join(root, `.old-${randomUUID()}`);
  const target = join(root, info.id);
  try {
    await mkdir(fresh);
    for (const [name, data] of files) await writeFile(join(fresh, name), data, { flag: 'wx' });
    const updated = await rename(target, old).then(() => true, () => false);
    try {
      await rename(fresh, target);
    } catch (err) {
      if (updated) await rename(old, target);
      throw err;
    }
    return { updated };
  } finally {
    await rm(fresh, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
    invalidateHdPacks();
  }
}

export async function removeHdPack(id: string): Promise<void> {
  if (!isPackId(id)) return;
  await rm(join(packsRoot(), id), { recursive: true, force: true });
  invalidateHdPacks();
}

/** After a library was removed: the packs whose parts no library has any more go too. Gives their names. */
export async function removeHdPacksWithoutParts(before: readonly InstalledHdPack[], logger: ScanLogger): Promise<string[]> {
  const gone: string[] = [];
  for (const p of before) {
    // One that had no parts before either is not this library's.
    if (p.libraries.length === 0 || (await librariesWith(p.info.parent, logger)).length > 0) continue;
    await removeHdPack(p.info.id);
    gone.push(p.info.name);
  }
  return gone;
}
