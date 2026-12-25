// "HD pictures" on a page that only shows a layout (a public link, the
// catalog, an earlier version): those have no Settings, and their visitors
// may have no account. Only there when the server has a pack with pictures
// for this layout's parts.

import { useMemo, useState } from 'react';
import type { BbmMap } from '@cld/model';
import { useEscape } from '../editor/useEscape';
import { HelpButton } from '../help/HelpButton';
import type { HdPack } from '../parts/hdPictures';
import { useHdPacks } from '../parts/HdPicturesFeed';
import { HdPacksSettings } from './HdPacksSettings';

/** The packs with a picture for a part of this layout. */
export function hdPacksFor(map: Pick<BbmMap, 'layers'>, packs: readonly HdPack[] | undefined): HdPack[] {
  if (!packs?.length) return [];
  const parts = new Set<string>();
  for (const l of map.layers) if (l.type === 'brick') for (const b of l.bricks) parts.add(b.partNumber.toLowerCase());
  return packs.filter((p) => [...parts].some((k) => Object.hasOwn(p.pictures, k)));
}

export function HdPicturesButton({ map, className }: { map: BbmMap; className: string }) {
  const packs = useHdPacks().data?.packs;
  const here = useMemo(() => hdPacksFor(map, packs), [map, packs]);
  const [open, setOpen] = useState(false);
  if (here.length === 0) return null;
  return (
    <>
      <button type="button" aria-haspopup="dialog" title="Sharper pictures for the parts" className={className} onClick={() => setOpen(true)}>
        HD pictures
      </button>
      {open && <HdPicturesDialog packs={here} onClose={() => setOpen(false)} />}
    </>
  );
}

function HdPicturesDialog({ packs, onClose }: { packs: HdPack[]; onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="HD pictures" className="flex max-h-[85dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-section border border-line bg-panel p-5 text-ink shadow-xl">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-lg font-bold">HD pictures</h2>
          <HelpButton helpKey="settings.hdPacks" />
        </div>
        <HdPacksSettings packs={packs} />
        <button type="button" onClick={onClose} className="min-h-11 self-end rounded-control border border-border px-4 text-sm font-semibold hover:bg-soft">
          Close
        </button>
      </div>
    </div>
  );
}
