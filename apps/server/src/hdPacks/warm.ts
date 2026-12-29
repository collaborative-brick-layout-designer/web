// Right after start: reads what the HD pack list needs, so the first person
// to ask doesn't wait for it. The same functions and caches as the requests
// use, so one that comes meanwhile shares the work. Never fails: what doesn't
// work here is tried again by the request that wants it.

import { bundledSprites, type ScanLogger } from '../routes/parts.js';
import { hdPacksAddress, shownHdPacks } from './list.js';
import { hdPacks } from './packs.js';

type Logger = ScanLogger & { log: { info: (obj: object, msg?: string) => void } };

export async function warmHdPacks(logger: Logger, fetchList?: Parameters<typeof shownHdPacks>[0]): Promise<void> {
  const unread = (err: unknown) => logger.log.warn({ err }, 'HD packs were not read at start');
  // The installed packs; with none this is one look at a folder.
  const work: Promise<unknown>[] = [hdPacks(logger).catch(unread)];
  // With no address (HD_PACKS_URL empty) there is nothing to offer.
  if (hdPacksAddress()) {
    // Which offers have parts here takes the parts libraries, packs or not.
    work.push(bundledSprites(logger).catch(unread));
    work.push(
      shownHdPacks(fetchList).catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        logger.log.info({ reason }, 'the list of HD packs did not come at start; it is asked for again when wanted');
      }),
    );
  }
  await Promise.all(work);
}
