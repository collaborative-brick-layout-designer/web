// The list of HD packs to download: <address>/hd-packs.json, written by the
// tool that makes them (scripts/hd-parts in the desktop repo). The address is
// the newest release of the project's hd-packs repository on GitHub, which
// answers every file with redirects to another host: safeFetch follows them
// and checks each.

import { createHash } from 'node:crypto';
import { env } from '../env.js';
import { safeFetch } from '../utils/safeFetch.js';
import { HD_LIMITS, isPackId } from './format.js';
import { HdPackRefused, readHdPackZip, type HdPackFiles } from './zip.js';

/** Where the list is (HD_PACKS_URL). Empty: nothing about downloading shows. */
let address = env.hdPacksUrl;

/** Admin › Parts library waits for the list, so an address that doesn't answer mustn't hold it up long. */
const LIST_TIMEOUT_MS = 10_000;
const PACK_TIMEOUT_MS = 120_000;

export const hdPacksAddress = (): string => address;
/** Tests point it at a server of their own. */
export function setHdPacksAddress(url: string): void {
  address = url;
  forgetHdPackList();
}

export interface HdPackOffer {
  id: string;
  name: string;
  parent: string;
  version: string;
  minWeb?: string;
  pictures: number;
  size: number;
}
interface ListedPack extends HdPackOffer {
  url: string;
  sha256: string;
}

type Fetch = (url: string, init: { signal: AbortSignal; maxBytes: number }) => Promise<Response>;

async function bytes(url: string, max: number, timeoutMs: number, fetchImpl: Fetch): Promise<Buffer> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), maxBytes: max });
  if (!res.ok || !res.body) throw new HdPackRefused(`The download didn’t work (${res.status}).`);
  const chunks: Uint8Array[] = [];
  let got = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    got += chunk.length;
    if (got > max) throw new HdPackRefused('The download is bigger than it should be, so nothing was installed.');
    chunks.push(chunk);
  }
  const out = Buffer.alloc(got);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The packs on the list; entries that can't be right are left out. */
export async function listedHdPacks(fetchImpl: Fetch = safeFetch as Fetch): Promise<ListedPack[]> {
  if (!address) return [];
  const base = address.endsWith('/') ? address : `${address}/`;
  let list: unknown;
  try {
    list = JSON.parse((await bytes(new URL('hd-packs.json', base).href, HD_LIMITS.maxPackJsonBytes, LIST_TIMEOUT_MS, fetchImpl)).toString('utf8'));
  } catch (err) {
    if (err instanceof SyntaxError) throw new HdPackRefused('The list of HD pictures can’t be read.');
    throw err;
  }
  const o = list as { format?: unknown; packs?: unknown } | null;
  if (o?.format !== 1 || !Array.isArray(o.packs)) throw new HdPackRefused('The list of HD pictures can’t be read.');
  const out: ListedPack[] = [];
  for (const raw of o.packs as Record<string, unknown>[]) {
    const { id, name, parent, version, pictures, size, sha256, file } = raw ?? {};
    const minWeb = (raw?.minAppVersion as { web?: unknown } | undefined)?.web;
    if (!isPackId(id) || typeof name !== 'string' || !name || typeof parent !== 'string' || !parent) continue;
    if (typeof version !== 'string' || !/^\d{1,5}(\.\d{1,5}){1,3}$/.test(version)) continue;
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isInteger(size) || !((size as number) > 0)) continue;
    if (typeof file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.zip$/.test(file) || out.some((p) => p.id === id)) continue;
    out.push({
      id,
      name: name.slice(0, 100),
      parent: parent.slice(0, 120),
      version,
      ...(typeof minWeb === 'string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(minWeb) ? { minWeb } : {}),
      pictures: Number.isInteger(pictures) ? (pictures as number) : 0,
      size: size as number,
      sha256,
      url: new URL(file, base).href,
    });
  }
  return out;
}

/** How long Admin › Parts library shows the same list before it asks again. */
const LIST_KEPT_MS = 10 * 60_000;
let kept: { at: number; packs: Promise<ListedPack[]> } | null = null;

export function forgetHdPackList(): void {
  kept = null;
}

/**
 * The list as Admin › Parts library shows it: kept for a while, and shared by
 * everyone who asks while it is on its way. A failure isn't kept. Installing
 * always asks again (downloadHdPack), so it never goes by an old list.
 */
export function shownHdPacks(fetchImpl?: Fetch): Promise<ListedPack[]> {
  if (kept && Date.now() - kept.at < LIST_KEPT_MS) return kept.packs;
  const mine = { at: Date.now(), packs: listedHdPacks(fetchImpl) };
  kept = mine;
  mine.packs.catch(() => {
    if (kept === mine) kept = null;
  });
  return mine.packs;
}

/** Downloads one pack of the list and checks it is the one the list promised. */
export async function downloadHdPack(id: string, fetchImpl: Fetch = safeFetch as Fetch): Promise<HdPackFiles> {
  forgetHdPackList(); // the page shows what this finds, not an older list
  const listed = (await listedHdPacks(fetchImpl)).find((p) => p.id === id);
  if (!listed) throw new HdPackRefused('That pack isn’t on the list any more.');
  const zip = await bytes(listed.url, Math.min(listed.size, HD_LIMITS.maxZipBytes), PACK_TIMEOUT_MS, fetchImpl);
  if (createHash('sha256').update(zip).digest('hex') !== listed.sha256) throw new HdPackRefused('The download is damaged, so nothing was installed. Please try again.');
  const pack = readHdPackZip(zip);
  if (pack.info.id !== listed.id || pack.info.version !== listed.version || pack.info.parent !== listed.parent) {
    throw new HdPackRefused('The download isn’t the pack the list names, so nothing was installed.');
  }
  return pack;
}
