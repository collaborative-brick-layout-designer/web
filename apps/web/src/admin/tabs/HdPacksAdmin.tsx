// Admin › Parts library: the HD packs this server has, and those on offer.
// Not there at all while there are none.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type AdminHdPacks } from '../../api';
import { HelpButton } from '../../help/HelpButton';
import { invalidateFor } from '../../live/invalidate';
import { HdCredits } from '../../settings/HdPacksSettings';
import { confirmDelete, toastDeleted, toastFailed } from '../../ui/ConfirmDialog';

export function useAdminHdPacks() {
  return useQuery({ queryKey: ['admin-hd-packs'], queryFn: api.admin.hdPacks });
}

/** The packs that go when this library goes: no other library has their parts. */
export function hdPacksOnlyFrom(slug: string, data: AdminHdPacks | undefined): string[] {
  return (data?.installed ?? []).filter((p) => p.libraries.length === 1 && p.libraries[0] === slug).map((p) => p.name);
}

const newer = (a: string, b: string): boolean => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

export function HdPacksAdmin() {
  const qc = useQueryClient();
  const q = useAdminHdPacks();
  const [credits, setCredits] = useState<{ id: string; name: string } | null>(null);
  const changed = () => invalidateFor(qc, 'parts-library');
  const install = useMutation({ mutationFn: api.admin.installHdPack, onSuccess: changed, onError: toastFailed('install the HD pictures') });
  const remove = useMutation({ mutationFn: api.admin.deleteHdPack, onSuccess: changed, onError: toastFailed('remove the HD pictures') });
  const d = q.data;
  if (!d || (d.installed.length === 0 && d.offers.length === 0 && !d.listFailed)) return null;

  const ids = [...new Set([...d.installed, ...d.offers].sort((a, b) => a.parent.localeCompare(b.parent) || a.name.localeCompare(b.name)).map((p) => p.id))];
  const button = 'rounded-lg border border-border px-2 py-1 text-xs text-neutral-300 hover:bg-soft disabled:opacity-50';
  return (
    <section data-testid="admin-hd-packs">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-neutral-300">
        HD pictures
        <HelpButton helpKey="admin.hdPacks" target='[data-testid="admin-hd-packs"]' />
      </h2>
      <p className="mb-3 text-xs text-muted">Sharper pictures for parts this server has. Everyone picks in their own Settings whether to see them.</p>
      <ul className="divide-y divide-line rounded-lg border border-line text-xs">
        {ids.map((id) => {
          const have = d.installed.find((p) => p.id === id);
          const offer = d.offers.find((p) => p.id === id);
          const p = (have ?? offer)!;
          const update = !!have && !!offer && newer(offer.version, have.version);
          const busy = install.isPending || remove.isPending;
          let note = `${p.pictures === 1 ? '1 picture' : `${p.pictures} pictures`} for the ${p.parent} parts · version ${p.version}`;
          if (have?.tooNew) note += ' · not used: it needs a newer version of this server';
          else if (have && have.libraries.length === 0) note += ` · not used: the ${p.parent} parts aren’t installed`;
          else if (have && have.used < have.pictures) note += ` · ${have.pictures - have.used} not used, because those parts have changed`;
          if (update) note += ` · version ${offer!.version} is out`;
          if (!have && offer && !offer.hasParts) note += ` · needs the ${p.parent} parts; get them under More part packs first`;
          if (offer?.tooNew && (!have || update)) note += ' · the new version needs a newer version of this server';
          return (
            <li key={id} data-testid={`admin-hd-${id}`} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
              <div>
                <div className="font-medium text-ink">{p.name}</div>
                <div className="text-muted">{note}</div>
              </div>
              <div className="flex items-center gap-2">
                {offer && !offer.tooNew && offer.hasParts && (!have || update) && (
                  <button type="button" className={button} disabled={busy} onClick={() => install.mutate(id)} aria-label={`${update ? 'Update' : 'Install'} ${p.name}`}>
                    {install.isPending && install.variables === id ? 'Installing…' : update ? 'Update' : 'Install'}
                  </button>
                )}
                {have && (
                  <>
                    <button type="button" className={button} onClick={() => setCredits(have)} aria-label={`Who made ${p.name}`}>
                      Who made them
                    </button>
                    <button
                      type="button"
                      className={`${button} text-danger`}
                      disabled={busy}
                      aria-label={`Remove ${p.name}`}
                      onClick={async () => {
                        const ok = await confirmDelete(p.name, {
                          removes: 'Everyone sees the parts’ usual pictures again.',
                          keeps: 'The parts and all layouts stay as they are. If you install it again, the people who had it on see it again.',
                          verb: 'Remove',
                        });
                        if (ok) remove.mutate(id, { onSuccess: () => toastDeleted(p.name) });
                      }}
                    >
                      Remove
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {d.listFailed && (
        <p className="mt-2 flex items-center gap-3 text-xs text-muted">
          Couldn’t look for more HD pictures.
          <button type="button" className={button} onClick={() => void q.refetch()}>
            Try again
          </button>
        </p>
      )}
      {credits && <HdCredits id={credits.id} name={credits.name} onClose={() => setCredits(null)} />}
    </section>
  );
}
