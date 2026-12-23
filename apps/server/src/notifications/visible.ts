// A club's rows reach only its members: the bell's lists and counts, and
// what goes out later by email or as a pop-up, all ask here.

import { eq, inArray, or, type SQL } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

/** The rows of `userId` that aren't a club's own, or whose club they are in now. */
export async function membersOnly(userId: string): Promise<SQL> {
  const n = schema.notifications;
  const clubs = (await db.select({ o: schema.orgMembers.orgId }).from(schema.orgMembers).where(eq(schema.orgMembers.userId, userId)).all()).map((r) => r.o);
  const open = eq(n.needsMembership, false);
  return clubs.length ? or(open, inArray(n.clubOrgId, clubs))! : open;
}
