// Admin › Layouts › Recently deleted › one layout: a site admin looks at a
// layout waiting in its owner's Recently deleted, read only (Aaron, 2026-12-15).
// Nothing can be changed or restored here; the owner restores from their own
// Recently deleted. Opening it is recorded in Admin › Audit (admin_layout_view).

import { useMemo } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type * as Y from 'yjs';
import { decodeDoc } from '@cld/ydoc';
import { api } from '../api';
import { HelpButton } from '../help/HelpButton';
import { LayoutViewer } from '../layouts/PublicLayoutPage';

export function AdminTrashedLayoutPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) return <Navigate to="/admin?tab=layouts" replace />;
  return <TrashedLayout trashId={id} />;
}

function TrashedLayout({ trashId }: { trashId: string }) {
  const navigate = useNavigate();
  const meta = useQuery({ queryKey: ['admin-trashed-layout', trashId], queryFn: () => api.admin.trashedLayout(trashId), retry: false });
  const snapshot = useQuery({
    queryKey: ['admin-trashed-layout-snapshot', trashId],
    queryFn: () => api.admin.trashedLayoutSnapshot(trashId),
    retry: false,
    staleTime: Infinity,
  });
  const doc = useMemo<Y.Doc | null>(() => {
    if (!snapshot.data) return null;
    try {
      return decodeDoc(snapshot.data.bytes);
    } catch {
      return null;
    }
  }, [snapshot.data]);

  if (meta.isError || snapshot.isError) {
    return (
      <div className="grid min-h-screen place-items-center p-8 text-center">
        <div>
          <h1 className="text-xl font-semibold">Deleted layout not found</h1>
          <p className="mt-2 text-sm text-muted">It may have been restored by its owner or erased for good.</p>
          <Link to="/admin?tab=layouts" className="mt-4 inline-block text-sm text-accent-text hover:underline">
            Back to Admin › Layouts
          </Link>
        </div>
      </div>
    );
  }

  const l = meta.data?.layout;
  const back = (
    <button type="button" onClick={() => navigate('/admin?tab=layouts')} className="tap-target inline-flex items-center rounded-lg border border-border bg-panel/95 px-3 py-1.5 text-sm shadow hover:bg-soft">
      Back to Admin
    </button>
  );
  const panel = l ? (
    <aside
      aria-label="Deleted layout"
      data-testid="admin-trash-view-banner"
      className="absolute inset-x-0 bottom-0 z-20 space-y-2 rounded-t-section border border-line bg-panel p-3 text-sm shadow-lg sm:inset-x-auto sm:bottom-3 sm:right-3 sm:top-16 sm:h-fit sm:w-80 sm:rounded-section"
    >
      <h1 className="flex items-center gap-2 text-base font-semibold">
        Viewing a deleted layout as site admin
        <HelpButton helpKey="admin.trashedLayouts" />
      </h1>
      <p className="text-muted">You can look, but not change or restore it. Only its owner can restore it, from their Recently deleted.</p>
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">Owner</dt>
        <dd>{l.ownerOrgName ? `the club ${l.ownerOrgName}` : (l.ownerUserEmail ?? '(deleted user)')}</dd>
        <dt className="text-muted">Deleted</dt>
        <dd>{new Date(l.deletedAt).toLocaleString()}</dd>
        <dt className="text-muted">Erased on</dt>
        <dd>{new Date(l.purgeAt).toLocaleDateString()}</dd>
      </dl>
    </aside>
  ) : null;

  if (!doc) {
    return (
      <div className="h-app relative w-full overflow-hidden bg-panel">
        <div className="absolute left-3 top-3 z-10">{back}</div>
        <p className="grid h-full place-items-center text-muted">Loading…</p>
        {panel}
      </div>
    );
  }
  return <LayoutViewer doc={doc} title={l?.title ?? ''} badge="Deleted · view only" side={panel} topRight={back} />;
}
