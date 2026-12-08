// A site admin looking at a layout they have no role on (access/resolveResourceRole.ts
// resolveLayoutView): one audit event, and nothing else. The owner (or the club) gets
// no notice, and the event is written in the generic form (resourceKind 'layout'), so it
// is not in the layout's own history either: only Admin › Audit shows it.
//
// Throttled: one event per admin per layout per ADMIN_VIEW_WINDOW_MS (10 minutes), however
// many connections, reloads or reconnects happen inside it. A view that goes on past the
// window is logged again when the next one opens.

import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { writeAuditEvent } from './writeAuditEvent.js';

export const ADMIN_VIEW_WINDOW_MS = 10 * 60 * 1000;

const lastLogged = new Map<string, number>();

/** For tests. */
export function resetAdminViewThrottle(): void {
  lastLogged.clear();
}

/** Record that `adminId` is viewing `layoutId` (once per window). Returns whether an event was written. */
export async function noteAdminView(adminId: string, layoutId: string, now: number = Date.now()): Promise<boolean> {
  const key = `${adminId}:${layoutId}`;
  const last = lastLogged.get(key);
  if (last !== undefined && now - last < ADMIN_VIEW_WINDOW_MS) return false;
  lastLogged.set(key, now);
  if (lastLogged.size > 5000) for (const [k, t] of lastLogged) if (now - t >= ADMIN_VIEW_WINDOW_MS) lastLogged.delete(k);
  const layout = await db
    .select({ title: schema.layouts.title, ownerUserId: schema.layouts.ownerUserId, ownerOrgId: schema.layouts.ownerOrgId })
    .from(schema.layouts)
    .where(eq(schema.layouts.id, layoutId))
    .get();
  if (!layout) return false;
  const club = layout.ownerOrgId ? await db.select({ name: schema.orgs.name }).from(schema.orgs).where(eq(schema.orgs.id, layout.ownerOrgId)).get() : undefined;
  await writeAuditEvent({
    resourceKind: 'layout',
    resourceId: layoutId,
    userId: adminId,
    eventType: 'admin_layout_view',
    payload: { title: layout.title, ownerUserId: layout.ownerUserId, ownerOrgId: layout.ownerOrgId, clubName: club?.name ?? null },
  });
  return true;
}
