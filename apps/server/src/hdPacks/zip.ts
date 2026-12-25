// Reads an HD pack's zip, which may come from a network and is not trusted.
// It must hold exactly pack.json and the pictures that names, flat: no
// folders, paths, links, passwords or anything else. The sizes come from the
// central directory, every one is limited before anything is unpacked, and
// each entry's checksum is checked.

import { crc32, inflateRawSync } from 'node:zlib';
import { imageSize } from '@cld/parts-catalog';
import { HD_LIMITS, hdSizeAllowed, parseHdPack, type HdPackInfo } from './format.js';

export class HdPackRefused extends Error {}

const damaged = () => new HdPackRefused('The zip is damaged, so nothing was installed.');
const unusable = () => new HdPackRefused('This isn’t an HD pack this server can use, so nothing was installed.');

interface Entry {
  name: string;
  method: number;
  crc: number;
  packed: number;
  size: number;
  at: number;
}

function directory(buf: Buffer): Entry[] {
  let end = buf.length - 22;
  const least = Math.max(0, buf.length - 65_557);
  while (end >= least && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < least || end < 0) throw damaged();
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  if (count > HD_LIMITS.maxPictures + 1) throw unusable();
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw damaged();
    const unix = buf.readUInt8(p + 5) === 3;
    const mode = buf.readUInt32LE(p + 38) >>> 16;
    const flags = buf.readUInt16LE(p + 8);
    const nameLen = buf.readUInt16LE(p + 28);
    const e: Entry = {
      name: buf.toString('utf8', p + 46, p + 46 + nameLen),
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      packed: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      at: buf.readUInt32LE(p + 42),
    };
    if (flags & 1 || (unix && (mode & 0o170000) === 0o120000) || (e.method !== 0 && e.method !== 8)) throw unusable();
    out.push(e);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

function unpack(buf: Buffer, e: Entry, max: number): Buffer {
  if (e.size > max) throw unusable();
  if (e.at + 30 > buf.length || buf.readUInt32LE(e.at) !== 0x04034b50) throw damaged();
  const start = e.at + 30 + buf.readUInt16LE(e.at + 26) + buf.readUInt16LE(e.at + 28);
  if (start + e.packed > buf.length) throw damaged();
  const packed = buf.subarray(start, start + e.packed);
  let data: Buffer;
  try {
    data = e.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, e.size) });
  } catch {
    throw damaged();
  }
  if (data.length !== e.size || crc32(data) !== e.crc) throw damaged();
  return data;
}

/** Whether the zip says it is an HD pack (it may still be refused). */
export function looksLikeHdPack(buf: Buffer): boolean {
  try {
    const e = directory(buf).find((x) => x.name === 'pack.json');
    return !!e && /"kind"\s*:\s*"hd-pictures"/.test(unpack(buf, e, HD_LIMITS.maxPackJsonBytes).toString('utf8'));
  } catch {
    return false;
  }
}

export interface HdPackFiles {
  info: HdPackInfo;
  /** pack.json as it came, and each picture by file name. */
  files: Map<string, Buffer>;
}

/** The pack in a zip, every picture checked. Throws HdPackRefused with words for people. */
export function readHdPackZip(buf: Buffer): HdPackFiles {
  if (buf.length > HD_LIMITS.maxZipBytes) throw new HdPackRefused(`The zip is bigger than ${HD_LIMITS.maxZipBytes / 1024 / 1024} MB.`);
  const entries = directory(buf);
  const json = entries.find((e) => e.name === 'pack.json');
  if (!json) throw unusable();
  const jsonBytes = unpack(buf, json, HD_LIMITS.maxPackJsonBytes);
  const info = parseHdPack(jsonBytes.toString('utf8'));
  if (!info || entries.length !== info.pictures.size + 1) throw unusable();
  const files = new Map([['pack.json', jsonBytes]]);
  let total = 0;
  for (const e of entries) {
    if (e === json) continue;
    const stem = e.name.endsWith('.png') ? e.name.slice(0, -4) : '';
    if (info.pictures.get(stem.toLowerCase())?.name !== stem || files.has(e.name)) throw unusable();
    total += e.size;
    if (total > HD_LIMITS.maxTotalBytes) throw unusable();
    const data = unpack(buf, e, HD_LIMITS.maxPictureBytes);
    if (!isPng(data) || !hdSizeAllowed(imageSize(data))) throw unusable();
    files.set(e.name, data);
  }
  return { info, files };
}

export function isPng(data: Buffer): boolean {
  return data.length >= 33 && data.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' && data.toString('latin1', 12, 16) === 'IHDR';
}
