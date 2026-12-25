// HD packs (hdPacks/packs.ts): what's installed and which parts have an HD
// picture, the pictures, and the admin's part of it.
//
//   GET    /api/parts/hd-packs            the packs and their pictures, for drawing (anyone)
//   GET    /api/parts/hd-packs/:id        one pack's credits (anyone)
//   GET    /parts/hd/:id/:hash/:file      a picture; `hash` changes with the pack, so it is cached for good
//   GET    /api/admin/hd-packs            installed, and on offer when there is a list
//   POST   /api/admin/hd-packs/:id/install  download it from the list, or its update
//   DELETE /api/admin/hd-packs/:id        remove it
//
// Installing from a zip is Admin › Part libraries' own "Install a pack from
// a zip", which knows an HD pack when it sees one (routes/admin.ts).
// Which packs a person has on is their preference hdPacks (preferences.ts).

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { writeAuditEvent } from '../audit/writeAuditEvent.js';
import { requireGlobalAdmin } from '../auth/cookie.js';
import { serverCanUse, hdPacks, installHdPack, librariesWith, removeHdPack, type InstalledHdPack } from '../hdPacks/packs.js';
import { downloadHdPack, hdPacksAddress, listedHdPacks } from '../hdPacks/list.js';
import { HdPackRefused, type HdPackFiles } from '../hdPacks/zip.js';
import { perPerson } from '../utils/rateLimits.js';

/** Installs a checked pack and writes it down. Throws HdPackRefused. */
export async function installAndLog(app: FastifyInstance, pack: HdPackFiles, userId: string) {
  const { updated } = await installHdPack(pack, app);
  const { id, name, version, parent } = pack.info;
  await writeAuditEvent({
    resourceKind: 'part_library',
    resourceId: id,
    userId,
    eventType: updated ? 'admin_part_library_update' : 'admin_part_library_install',
    payload: { name, slug: id, hdPack: true, version, pictures: pack.info.pictures.size },
  });
  return { id, name, version, parent, updated };
}

/** One a person can turn on: this server can use it, and has parts it draws. */
const inUse = (p: InstalledHdPack) => p.usable.size > 0 && serverCanUse(p.info.minWeb);

export async function hdPackRoutes(app: FastifyInstance): Promise<void> {
  const read = { apiToken: 'parts:read', rateLimit: perPerson(120, '1 minute') } as const;

  app.get('/api/parts/hd-packs', { config: read }, async (req, reply) => {
    const packs = (await hdPacks(app)).filter(inUse);
    // Asked again every time, answered with a 304: a change shows at once.
    const etag = `"hd-${packs.map((p) => `${p.info.id}.${p.hash}.${p.usable.size}`).join('-') || 'none'}"`;
    reply.header('etag', etag).header('cache-control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return {
      packs: packs.map((p) => ({
        id: p.info.id,
        name: p.info.name,
        parent: p.info.parent,
        version: p.info.version,
        hash: p.hash,
        // Part key -> file name without .png.
        pictures: Object.fromEntries(p.usable),
      })),
    };
  });

  app.get<{ Params: { id: string } }>('/api/parts/hd-packs/:id', { config: read }, async (req, reply) => {
    const p = (await hdPacks(app)).find((x) => x.info.id === req.params.id);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    const partsOf = p.info.credits.map((): string[] => []);
    for (const pic of p.info.pictures.values()) for (const n of pic.credits) partsOf[n]!.push(pic.name);
    reply.header('cache-control', 'no-cache');
    return {
      id: p.info.id,
      name: p.info.name,
      parent: p.info.parent,
      version: p.info.version,
      pictures: p.info.pictures.size,
      credits: p.info.credits.map((c, i) => ({ ...c, parts: partsOf[i]!.sort() })).filter((c) => c.parts.length > 0),
    };
  });

  app.get<{ Params: { id: string; hash: string; file: string } }>(
    '/parts/hd/:id/:hash/:file',
    { config: { rateLimit: perPerson(6000, '1 minute') } },
    async (req, reply) => {
      const p = (await hdPacks(app)).find((x) => x.info.id === req.params.id);
      const stem = req.params.file.endsWith('.png') ? req.params.file.slice(0, -4) : '';
      // Only a name the pack lists is ever made into a path.
      const name = p?.info.pictures.get(stem.toLowerCase())?.name;
      const path = p && name === stem ? join(p.dir, `${name}.png`) : null;
      const size = path ? await stat(path).then((s) => s.size, () => null) : null;
      if (!p || !path || size === null) return reply.code(404).header('cache-control', 'no-store').send({ error: 'not_found' });
      // An address from before an update gets today's picture, but isn't kept.
      return reply
        .header('content-type', 'image/png')
        .header('content-length', size)
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', req.params.hash === p.hash ? 'public, max-age=31536000, immutable' : 'no-store')
        .send(createReadStream(path));
    },
  );

  app.get('/api/admin/hd-packs', async (req) => {
    requireGlobalAdmin(req);
    const installed = (await hdPacks(app)).map((p) => ({
      id: p.info.id,
      name: p.info.name,
      parent: p.info.parent,
      version: p.info.version,
      pictures: p.info.pictures.size,
      // Fewer when a library's parts changed since they were drawn.
      used: p.usable.size,
      libraries: p.libraries,
      tooNew: !serverCanUse(p.info.minWeb),
    }));
    if (!hdPacksAddress()) return { installed, offers: [], listFailed: false };
    try {
      const offers = [];
      for (const { url: _url, sha256: _sha, minWeb, ...o } of await listedHdPacks()) {
        offers.push({ ...o, tooNew: !serverCanUse(minWeb), hasParts: (await librariesWith(o.parent, app)).length > 0 });
      }
      return { installed, offers, listFailed: false };
    } catch (err) {
      app.log.warn({ err }, 'the list of HD packs did not come');
      return { installed, offers: [], listFailed: true };
    }
  });

  app.post<{ Params: { id: string } }>( // codeql[js/missing-rate-limiting]
    '/api/admin/hd-packs/:id/install',
    // As the parts' own Download Center: all the packs at once is more than ten.
    { config: { rateLimit: perPerson(60, '1 minute') } },
    async (req, reply) => {
      const me = requireGlobalAdmin(req);
      if (!hdPacksAddress()) return reply.code(404).send({ error: 'not_found' });
      try {
        return await installAndLog(app, await downloadHdPack(req.params.id), me.id);
      } catch (err) {
        if (err instanceof HdPackRefused) return reply.code(422).send({ error: 'hd_pack_refused', message: err.message });
        app.log.warn({ err }, 'an HD pack was not installed');
        return reply.code(502).send({ error: 'download_failed', message: 'The download didn’t work. Please try again.' });
      }
    },
  );

  app.delete<{ Params: { id: string } }>( // codeql[js/missing-rate-limiting]
    '/api/admin/hd-packs/:id',
    { config: { rateLimit: perPerson(30, '1 minute') } },
    async (req, reply) => {
      const me = requireGlobalAdmin(req);
      const p = (await hdPacks(app)).find((x) => x.info.id === req.params.id);
      if (!p) return reply.code(404).send({ error: 'not_found' });
      // People's own choice of it stays, and counts again if it comes back.
      await removeHdPack(p.info.id);
      await writeAuditEvent({
        resourceKind: 'part_library',
        resourceId: p.info.id,
        userId: me.id,
        eventType: 'admin_part_library_delete',
        payload: { name: p.info.name, slug: p.info.id, hdPack: true },
      });
      return { ok: true };
    },
  );
}
