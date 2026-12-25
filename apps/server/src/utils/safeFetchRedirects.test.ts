// GitHub answers a release's file with a redirect to the release's own
// address, and that with one to another host (how the HD packs come:
// hdPacks/list.ts). Each hop is checked again. No network: node:https is a stand-in.

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ pages: new Map<string, { location?: string; body?: string }>(), asked: [] as string[] }));
vi.mock('node:https', () => ({
  request: (url: URL, _options: unknown, got: (res: unknown) => void) => {
    const req = Object.assign(new EventEmitter(), {
      end: () => {
        web.asked.push(url.href);
        const page = web.pages.get(url.href);
        const headers = page?.location ? { location: page.location } : { 'content-length': String(page?.body?.length ?? 0) };
        const res = Object.assign(new PassThrough(), { statusCode: page ? (page.location ? 302 : 200) : 404, statusMessage: '', headers });
        got(res);
        res.end(page?.body ?? '');
      },
    });
    return req;
  },
}));
const { safeFetch, UnsafeUrlError } = await import('./safeFetch.js');

const LATEST = 'https://github.com/o/hd-packs/releases/latest/download/hd-packs.json';
const TAGGED = 'https://github.com/o/hd-packs/releases/download/v1.0/hd-packs.json';
const STORED = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=a%2Bb&rscd=attachment';

describe('safeFetch through redirects', () => {
  beforeEach(() => {
    web.asked.length = 0;
    web.pages.clear();
    web.pages.set(LATEST, { location: TAGGED }).set(TAGGED, { location: STORED }).set(STORED, { body: '{"format":1}' });
  });

  it('follows GitHub’s to its other host', async () => {
    const res = await safeFetch(LATEST);
    expect([res.status, await res.text()]).toEqual([200, '{"format":1}']);
    expect(web.asked).toEqual([LATEST, TAGGED, STORED]);
  });

  it.each(['https://127.0.0.1/x', 'http://example.com/x', 'https://localhost/x', 'https://[::ffff:10.0.0.1]/x'])('doesn’t follow one to %s', async (location) => {
    web.pages.set(TAGGED, { location });
    await expect(safeFetch(LATEST)).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(web.asked).toEqual([LATEST, TAGGED]);
  });

  it('limits the size where the file is, and the number of redirects', async () => {
    await expect(safeFetch(LATEST, { maxBytes: 5 })).rejects.toThrow(/exceeds 5 bytes/);
    web.pages.set(STORED, { location: LATEST });
    await expect(safeFetch(LATEST)).rejects.toThrow(/too many redirects/);
  });
});
