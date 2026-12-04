// Read a zip of custom parts in the browser, safely, and upload each part
// through the same API as the single-part dialog (so the server's own XML,
// sprite, size and quota checks apply to every part; this file only keeps
// a hostile zip from hurting the browser and decides what goes where).
//
// The folder rules are the desktop app's "Upload to server..." (PartsUpload
// scanFolder): every <name>.xml with a matching <name>.gif or <name>.png is
// a part; <name>.set.xml (a <group> of SubParts) is a set; a .gif is 8 px
// a stud and a .png is what its <PixelsPerStud> says, so a hi-res .png wins
// when the XML declares more than 8. Everything else is ignored.
//
// The reader works from the central directory and never trusts a local
// header's sizes; it inflates one entry at a time through the browser's
// DecompressionStream, counting bytes as they come, so memory stays bounded
// by the limits below and nothing inflates a whole archive blindly.

export const ZIP_LIMITS = {
  /** The zip file itself. */
  maxZipBytes: 64 * 1024 * 1024,
  /** Entries in the central directory (files and folders). */
  maxEntries: 2000,
  /** One entry uncompressed: the server's limit for a part's XML plus sprite. */
  maxEntryBytes: 4 * 1024 * 1024,
  /** Everything read out of the zip, uncompressed. */
  maxTotalBytes: 128 * 1024 * 1024,
  /** Uncompressed / compressed for an entry over `ratioFloorBytes` (a zip bomb squeezes far more). */
  maxRatio: 200,
  ratioFloorBytes: 64 * 1024,
} as const;

/** The server's cap on one part's XML and sprite together. */
const MAX_PART_BYTES = 4 * 1024 * 1024;

export class ZipRefused extends Error {}

/** Bytes of a zip, read a range at a time (a File is never held whole). */
export interface ZipSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export function sourceFromBytes(bytes: Uint8Array): ZipSource {
  return { size: bytes.length, read: async (s, e) => bytes.subarray(s, e) };
}

export function sourceFromFile(file: Blob): ZipSource {
  return { size: file.size, read: async (s, e) => new Uint8Array(await file.slice(s, e).arrayBuffer()) };
}

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  isDir: boolean;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** An entry's name made safe, or null when it must be refused (traversal, absolute path, NUL). */
export function safeEntryName(raw: string): string | null {
  if (raw.includes('\0')) return null;
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;
  const parts = name.split('/');
  if (parts.some((p) => p === '..')) return null;
  return name;
}

/** The central directory, checked against the limits. Throws ZipRefused. */
export async function readZipDirectory(src: ZipSource): Promise<ZipEntry[]> {
  const L = ZIP_LIMITS;
  if (src.size > L.maxZipBytes) throw new ZipRefused(`That zip is larger than ${L.maxZipBytes / 1024 / 1024} MB.`);
  if (src.size < 22) throw new ZipRefused('That isn’t a zip file.');
  const tailLen = Math.min(src.size, 65_557);
  const tail = await src.read(src.size - tailLen, src.size);
  const tv = view(tail);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipRefused('That isn’t a zip file.');
  const count = tv.getUint16(eocd + 10, true);
  const dirSize = tv.getUint32(eocd + 12, true);
  const dirOffset = tv.getUint32(eocd + 16, true);
  if (count === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) throw new ZipRefused('ZIP64 zips aren’t supported.');
  if (count > L.maxEntries) throw new ZipRefused(`That zip has more than ${L.maxEntries} files.`);
  if (dirOffset + dirSize > src.size || dirSize > 4 * 1024 * 1024) throw new ZipRefused('That zip is damaged.');
  const dir = await src.read(dirOffset, dirOffset + dirSize);
  const dv = view(dir);
  const out: ZipEntry[] = [];
  let off = 0;
  let total = 0;
  let packed = 0;
  for (let n = 0; n < count; n++) {
    if (off + 46 > dir.length || dv.getUint32(off, true) !== CEN) throw new ZipRefused('That zip is damaged.');
    const madeBy = dv.getUint16(off + 4, true) >> 8;
    const flags = dv.getUint16(off + 8, true);
    const method = dv.getUint16(off + 10, true);
    const compressedSize = dv.getUint32(off + 20, true);
    const size = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const external = dv.getUint32(off + 38, true);
    const localOffset = dv.getUint32(off + 42, true);
    if (off + 46 + nameLen > dir.length) throw new ZipRefused('That zip is damaged.');
    const rawName = new TextDecoder('utf-8').decode(dir.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new ZipRefused('Zips with a password aren’t supported.');
    if (madeBy === 3 && ((external >>> 16) & 0o170000) === 0o120000) throw new ZipRefused(`The zip holds a link (${rawName}), which isn’t allowed.`);
    const name = safeEntryName(rawName);
    if (name === null) throw new ZipRefused(`The zip holds an unsafe path (${rawName.slice(0, 80)}).`);
    const isDir = name.endsWith('/');
    if (!isDir) {
      if (method !== 0 && method !== 8) throw new ZipRefused(`${name} is packed in a way that isn’t supported.`);
      if (compressedSize === 0xffffffff || size === 0xffffffff) throw new ZipRefused('ZIP64 zips aren’t supported.');
      if (size > L.maxEntryBytes) throw new ZipRefused(`${name} is larger than ${L.maxEntryBytes / 1024 / 1024} MB unpacked.`);
      if (size > L.ratioFloorBytes && size / Math.max(1, compressedSize) > L.maxRatio) throw new ZipRefused(`${name} is packed suspiciously small (a zip bomb?).`);
      if (method === 0 && size !== compressedSize) throw new ZipRefused('That zip is damaged.');
      total += size;
      packed += compressedSize;
      if (total > L.maxTotalBytes) throw new ZipRefused(`That zip unpacks to more than ${L.maxTotalBytes / 1024 / 1024} MB.`);
    }
    out.push({ name, method, compressedSize, size, localOffset, isDir });
  }
  // Entries that overlap each other reuse bytes: claimed sizes can't add up to more than the file.
  if (packed > src.size) throw new ZipRefused('That zip is damaged.');
  return out;
}

/** One entry's bytes, inflated while counting, stopping at the size its directory entry declared. */
export async function readZipEntry(src: ZipSource, e: ZipEntry): Promise<Uint8Array> {
  const head = await src.read(e.localOffset, e.localOffset + 30);
  const hv = view(head);
  if (head.length < 30 || hv.getUint32(0, true) !== LOC) throw new ZipRefused('That zip is damaged.');
  const start = e.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
  if (start + e.compressedSize > src.size) throw new ZipRefused('That zip is damaged.');
  const packed = await src.read(start, start + e.compressedSize);
  if (e.method === 0) return packed;
  if (typeof DecompressionStream === 'undefined') throw new ZipRefused('This browser can’t unpack zips. Update it, or use the desktop app.');
  const input = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(packed);
      c.close();
    },
  });
  const reader = input.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > e.size) throw new ZipRefused(`${e.name} unpacks larger than the zip says.`);
      chunks.push(value);
    }
  } catch (err) {
    void reader.cancel().catch(() => undefined);
    if (err instanceof ZipRefused) throw err;
    throw new ZipRefused(`${e.name} is damaged.`);
  }
  if (got !== e.size) throw new ZipRefused(`${e.name} unpacks to a different size than the zip says.`);
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ---- which files are parts ---------------------------------------------

export interface ZipPart {
  /** The part number: the file's name without .xml (or .set.xml). */
  key: string;
  kind: 'part' | 'set';
  displayName: string;
  xml: Uint8Array;
  sprite?: Uint8Array;
  mime?: 'image/gif' | 'image/png';
}

export interface ZipSkip {
  name: string;
  reason: string;
}

export interface ZipScan {
  items: ZipPart[];
  skipped: ZipSkip[];
  /** Files that aren't parts (the part list, notes...). */
  ignored: number;
}

const text = (b: Uint8Array) => new TextDecoder('utf-8').decode(b);

/** `<PixelsPerStud>`, or 8 when the XML doesn't say. */
export function declaredPxPerStud(xml: string): number {
  const m = /<PixelsPerStud>\s*([0-9.]+)\s*<\/PixelsPerStud>/i.exec(xml);
  const n = m ? Number(m[1]) : 8;
  return Number.isFinite(n) && n > 0 ? n : 8;
}

/** The English `<Description>`, when there is one. */
export function englishDescription(xml: string): string {
  const m = /<Description>[\s\S]*?<en>([\s\S]*?)<\/en>/i.exec(xml);
  if (!m) return '';
  return m[1]!
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** A `<group>` root with at least one `<SubPart>`: what the server takes as a set. */
export function looksLikeSet(xml: string): boolean {
  // Strip declarations and comments until nothing changes, so a nested or
  // overlapping "<!-<!---->-" can't leave a new one behind.
  let body = xml;
  for (let prev = ''; body !== prev; ) {
    prev = body;
    body = body.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  }
  const root = /<([A-Za-z_][\w.-]*)[\s>/]/.exec(body);
  return root?.[1] === 'group' && /<SubPart[\s>]/.test(xml);
}

const baseName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
const isJunk = (name: string) => name.startsWith('__MACOSX/') || baseName(name).startsWith('._');

/** What a zip holds, as parts and sets to upload and files left out (with why). Throws ZipRefused for a zip that breaks a limit. */
export async function scanPartsZip(src: ZipSource): Promise<ZipScan> {
  const entries = (await readZipDirectory(src)).filter((e) => !e.isDir && !isJunk(e.name));
  // Folders don't matter, as in the desktop's scan: the file's own name is the part number.
  const sprites = new Map<string, ZipEntry>(); // lower-case "<key>.gif" / ".png" -> entry
  const xmls: ZipEntry[] = [];
  let ignored = 0;
  for (const e of entries) {
    const base = baseName(e.name);
    if (/\.xml$/i.test(base)) xmls.push(e);
    else if (/\.(gif|png)$/i.test(base)) sprites.set(`${e.name.slice(0, e.name.lastIndexOf('/') + 1)}${base}`.toLowerCase(), e);
    else ignored++;
  }
  const items: ZipPart[] = [];
  const skipped: ZipSkip[] = [];
  const seen = new Set<string>();
  let used = 0;
  const budget = (n: number) => {
    used += n;
    if (used > ZIP_LIMITS.maxTotalBytes) throw new ZipRefused(`That zip unpacks to more than ${ZIP_LIMITS.maxTotalBytes / 1024 / 1024} MB.`);
  };
  const matchedSprites = new Set<ZipEntry>();
  xmls.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of xmls) {
    const base = baseName(e.name);
    const dir = e.name.slice(0, e.name.length - base.length);
    const isSetName = /\.set\.xml$/i.test(base);
    const key = base.replace(isSetName ? /\.set\.xml$/i : /\.xml$/i, '');
    if (!key.trim()) {
      skipped.push({ name: e.name, reason: 'It has no name.' });
      continue;
    }
    const dup = `${isSetName ? 'set' : 'part'}:${key}`;
    if (seen.has(dup)) {
      skipped.push({ name: e.name, reason: 'Another file in the zip has the same part number.' });
      continue;
    }
    let xmlBytes: Uint8Array;
    try {
      budget(e.size);
      xmlBytes = await readZipEntry(src, e);
    } catch (err) {
      if (err instanceof ZipRefused && /more than/.test(err.message)) throw err;
      skipped.push({ name: e.name, reason: err instanceof Error ? err.message : 'It couldn’t be read.' });
      continue;
    }
    const xml = text(xmlBytes);
    const displayName = englishDescription(xml) || key;
    if (isSetName && looksLikeSet(xml)) {
      seen.add(dup);
      items.push({ key, kind: 'set', displayName, xml: xmlBytes });
      continue;
    }
    if (isSetName) {
      skipped.push({ name: e.name, reason: 'It is named like a set but isn’t a group of parts.' });
      continue;
    }
    // The sprite the desktop picks: a hi-res .png when the XML declares more than 8 px a stud.
    const order = declaredPxPerStud(xml) !== 8 ? ['.png', '.gif'] : ['.gif', '.png'];
    const found = order.map((x) => ({ x, entry: sprites.get(`${dir}${key}${x}`.toLowerCase()) })).find((s) => s.entry);
    if (!found?.entry) {
      skipped.push({ name: e.name, reason: 'There is no picture (.gif or .png) with the same name.' });
      continue;
    }
    if (e.size + found.entry.size > MAX_PART_BYTES) {
      skipped.push({ name: e.name, reason: 'The part and its picture are over 4 MB together.' });
      continue;
    }
    let sprite: Uint8Array;
    try {
      budget(found.entry.size);
      sprite = await readZipEntry(src, found.entry);
    } catch (err) {
      if (err instanceof ZipRefused && /more than/.test(err.message)) throw err;
      skipped.push({ name: e.name, reason: err instanceof Error ? err.message : 'Its picture couldn’t be read.' });
      continue;
    }
    matchedSprites.add(found.entry);
    seen.add(dup);
    items.push({ key, kind: 'part', displayName, xml: xmlBytes, sprite, mime: found.x === '.png' ? 'image/png' : 'image/gif' });
  }
  // A picture with no part beside it is left out, like any other file.
  ignored += [...sprites.values()].filter((s) => !matchedSprites.has(s)).length;
  // Parts first, then the sets that use them (as the desktop sends them).
  items.sort((a, b) => (a.kind === b.kind ? a.key.localeCompare(b.key) : a.kind === 'part' ? -1 : 1));
  return { items, skipped, ignored };
}

// ---- upload --------------------------------------------------------------

/** A custom part you already have: the ones a re-upload updates. */
export interface ExistingPart {
  id: string;
  partNumber: string;
  ownerUserId: string | null;
  ownerOrgId: string | null;
  kind?: 'set' | undefined;
}

export interface UploadApi {
  create(body: UploadBody): Promise<unknown>;
  replace(id: string, body: UploadBody): Promise<unknown>;
}

export interface UploadBody {
  partNumber: string;
  displayName: string;
  xmlBase64: string;
  spriteBase64?: string;
  spriteMime?: 'image/gif' | 'image/png';
  category?: string;
}

export interface UploadReport {
  added: string[];
  updated: string[];
  skipped: ZipSkip[];
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Which of your own parts a part number names: only ones you own yourself
 * (never a club's or one shared with you), by exact number, so a re-upload
 * updates yours and the server still decides whether you may.
 */
export function mineByNumber(existing: readonly ExistingPart[], myUserId: string): Map<string, ExistingPart> {
  const mine = new Map<string, ExistingPart>();
  for (const p of existing) if (p.ownerUserId === myUserId && !p.ownerOrgId) mine.set(p.partNumber, p);
  return mine;
}

const GIVE_UP_AFTER = 5;

/** Send each part: new ones created, ones you already have replaced. The server checks every one. */
export async function uploadParts(
  items: readonly ZipPart[],
  mine: ReadonlyMap<string, ExistingPart>,
  api: UploadApi,
  onProgress: (done: number, total: number, current: string) => void = () => undefined,
  shouldStop: () => boolean = () => false,
): Promise<UploadReport> {
  const report: UploadReport = { added: [], updated: [], skipped: [] };
  let failuresInARow = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    onProgress(i, items.length, it.key);
    if (shouldStop() || failuresInARow >= GIVE_UP_AFTER) {
      report.skipped.push({ name: it.key, reason: shouldStop() ? 'Stopped before it was sent.' : 'Not sent: the uploads before it kept failing.' });
      continue;
    }
    const have = mine.get(it.key);
    if (have && (have.kind === 'set') !== (it.kind === 'set')) {
      report.skipped.push({ name: it.key, reason: have.kind === 'set' ? 'You already have a set with this number.' : 'You already have a part with this number.' });
      continue;
    }
    const body: UploadBody = {
      partNumber: it.key,
      displayName: it.displayName,
      xmlBase64: toBase64(it.xml),
      ...(it.kind === 'set' ? {} : { spriteBase64: toBase64(it.sprite!), spriteMime: it.mime! }),
    };
    try {
      if (have) {
        await api.replace(have.id, body);
        report.updated.push(it.key);
      } else {
        await api.create(it.kind === 'set' ? { ...body, category: 'My sets' } : body);
        report.added.push(it.key);
      }
      failuresInARow = 0;
    } catch (err) {
      failuresInARow++;
      report.skipped.push({ name: it.key, reason: err instanceof Error ? err.message : 'The server refused it.' });
    }
  }
  onProgress(items.length, items.length, '');
  return report;
}
