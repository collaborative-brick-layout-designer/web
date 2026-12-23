// y-websocket protocol handler. Routes the standard message types over
// a single WebSocket per (layout, client):
//
//   message-type   payload                  reply (server)
//   ──────────────────────────────────────────────────────────────────
//   sync          encoding/decoding via    sync step 2 + any local
//                 y-protocols/sync         updates the client is missing
//   awareness     awareness updates        broadcast to other clients
//
// Reference: y-websocket's bin/utils.js and the y-protocols documentation.
// This file is small because Yjs's protocol library does the heavy lifting.

import { keepBeforeBulkDelete } from '../history/bulkDelete.js';
import type { WebSocket } from '@fastify/websocket';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { DocSession } from './docHub.js';
import { CLOSE_LAYOUT_GONE, MAX_AWARENESS_BYTES, docHub } from './docHub.js';
import {
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  encodeAwarenessUpdate,
  sendBytes,
} from './protocol.js';
import { resolveLayoutView } from '../access/resolveResourceRole.js';
import { isCredentialActive, revokedReason, type Credential } from '../auth/credentials.js';
import { writeAuditEvent } from '../audit/writeAuditEvent.js';
import { checkIncomingDecoded, type MergeCheck } from './mergeGuard.js';
import { checkStateVector, checkUpdate } from './updateGuard.js';
import {
  MAX_PENDING_BYTES,
  MAX_PENDING_DS_BYTES,
  copyPayer,
  dropPending,
  mayLeaveForeignWaits,
  newForeignWaits,
  noteForeignWaits,
  pendingBytes,
  pendingDsBytes,
  restorePending,
  savePending,
  claimReady,
  dropFreshReady,
  putReadyBack,
  readyBytes,
  takeReady,
  type Ready,
  withoutPending,
} from './pending.js';
import { copyBudget, newPace, workBudget, type Pace } from './pacing.js';
import { concerns, onAccessChanged, suspendedIn } from './liveAccess.js';
import { COPY_BUDGET_SPENT, checkGridSizesDecoded, heldValueProblem } from './gridGuard.js';
import { backgroundUrlProblem } from './backgroundGuard.js';
import { memberKeyProblem } from './memberGuard.js';
import { PLACES_COPY_BUDGET_SPENT, placesProblem } from './placesGuard.js';
import { SESSION_COPY_BUDGET_SPENT, VIEWER_DROPPED, liveSessionProblem, noteClaims, opsProblemSafe as opsProblem, sessionRuns as opsRuns, type OpsSender } from './opsGuard.js';
import { readSidecarCache } from '@cld/ydoc';
import { sharedModulesIn } from '@cld/modules';
import { LOCK_COPY_BUDGET_SPENT, LOCK_NOT_PUT_BACK, repairShared, sharedLockCheck, type LockBreak } from './sharedGuard.js';
import { sharedPartLookup } from './sharedGeometry.js';
import { decodeIncoming, guardWork, type DecodedUpdate } from './decoded.js';
import { MAX_HELD_UPDATES, deletesPresent, waitsOn } from './held.js';
import { MAX_UPDATE_WORK, ownWork, yjsWork } from './yjsWork.js';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { deviceName } from '../auth/session.js';
import { publicName } from '../utils/publicName.js';
import { stampVisit } from '../sharedModules/visits.js';

/**
 * Close code and reason for an update refused because it would merge
 * another layout into this one (ws/mergeGuard.ts). 1008 is a close both
 * apps already treat as final: the desktop stops reconnecting and keeps
 * its copy as an unsaved file, the web says so instead of retrying, so the
 * same update isn't sent again and again.
 */
export const CLOSE_MERGE_REFUSED = 1008;
export const MERGE_REFUSED_REASON = 'layout_merge_refused';

/**
 * Close reason for an update refused because the apps can't read it
 * (ws/updateGuard.ts: the desktop's own check), or because it depends on
 * more changes the layout doesn't have than a room holds (ws/pending.ts).
 * The same 1008 as above, so neither app sends it again; the name is the
 * one the desktop gives an update it can't read.
 */
export const UPDATE_REFUSED_REASON = 'unreadable_update';

/**
 * Close reason for an update an operating session doesn't allow
 * (ws/opsGuard.ts): a viewer's that isn't their crew's to make, or a change
 * to the map's sheets while a session runs. The same 1008: older apps stop
 * and keep their copy; newer ones load the layout again (a viewer has no
 * other changes to lose) and say why.
 */
export const OPS_REFUSED_REASON = 'ops_refused';

/**
 * How often we re-check whether the connected user still has access to
 * this layout (and that their session / token is still live). Catches
 * the "admin removes a collaborator while they're editing" case so a
 * removed user can't keep editing until they refresh. 30s is short
 * enough that real users barely notice; long enough that the database
 * load is negligible. Mutable only so tests can shorten it.
 */
export const wsTiming = { revalidateMs: 30_000 };

export interface WsAuth {
  /** Credential the socket authenticated with; re-checked periodically. */
  credential?: Credential | undefined;
  /**
   * Cap the connection at viewer regardless of the user's layout role —
   * an API token without the `layouts:write` scope.
   */
  readOnly?: boolean;
  /**
   * A site admin looking at a layout they have no role on (resolveLayoutView): the
   * connection reads and nothing else. Nothing it sends changes the layout or
   * shows to anyone: no edits, no presence (it is not attached as a person, so
   * the room has no entry for it), and no "last visit" stamp when it leaves.
   */
  adminView?: boolean;
  /** Who is on the other end, for the audit log: the User-Agent. */
  client?: string | undefined;
  /**
   * What the client sent before this was wired (the route checks access and
   * loads the layout first): handled in order, right after (earlyMessages).
   */
  early?: EarlyMessages | undefined;
}

/** Messages a socket sent before its handler was ready, kept in order (a client sends sync step 1 on open). */
export interface EarlyMessages {
  /** Stops keeping them and hands them over. */
  take(): Buffer[];
}

/** At most this many early messages (or bytes) are kept; past it the connection is told to slow down. */
const EARLY_MAX_MESSAGES = 256;
const EARLY_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Keep what `ws` sends from now until `take()`: wired before any await, so
 * a message sent while access is checked and the layout loads isn't lost.
 */
export function earlyMessages(ws: WebSocket): EarlyMessages {
  const kept: Buffer[] = [];
  let bytes = 0;
  const onMessage = (data: Buffer) => {
    bytes += data.length;
    if (kept.length >= EARLY_MAX_MESSAGES || bytes > EARLY_MAX_BYTES) {
      ws.close(CLOSE_SLOW_DOWN, SLOW_DOWN_REASON);
      return;
    }
    kept.push(data);
  };
  ws.on('message', onMessage);
  return {
    take() {
      ws.off('message', onMessage);
      return kept.splice(0);
    },
  };
}

/** Where a refused or flagged update came from, for the log and the audit. */
export interface Sender {
  layoutId: string;
  userId: string;
  client: string;
  credential?: Credential | undefined;
  /** What this connection has already logged or audited: each once per connection. */
  noted: Set<string>;
  /** How fast this connection may send (ws/pacing.ts). */
  pace: Pace;
  /**
   * A viewer who may write as a session's crew (ws/opsGuard.ts): signed in
   * with full rights and not suspended. A read-only token or a suspended
   * person is held to viewer with this false, so the exception never
   * reaches them.
   */
  crew?: boolean;
  /** For an update held back (ws/held.ts): the role it was sent with, checked again as it lands. */
  heldRole?: 'owner' | 'editor';
  /** No account's: an edit whose sender isn't known any more (landReady). */
  unknown?: boolean;
  /** A site admin's read-only look (WsAuth.adminView): only reads are answered. */
  adminView?: boolean;
}

/** Close code and reason for a connection sending faster than ws/pacing.ts allows: "try again later". */
export const CLOSE_SLOW_DOWN = 1013;
export const SLOW_DOWN_REASON = 'slow_down';

/**
 * Per-connection lifecycle. The handler does NOT close the WS itself;
 * callers handle close + access denial. Returns the function to call when
 * the socket disconnects (cleans up listeners and detaches from the hub).
 *
 * `role` is the user's resolved role on this layout. Viewers receive the
 * full sync stream (so they can see live edits) and may send sync step 1
 * (the "what am I missing?" request that makes the server answer with the
 * doc), but the server drops any sync step 2 / update they send —
 * preventing a hostile viewer from corrupting the doc. Awareness updates
 * are still accepted from viewers (their own presence only, see
 * DocSession.applyClientAwareness): cursor/selection is cosmetic.
 *
 * Persisting and broadcasting doc / awareness updates is done ONCE per
 * layout by the DocSession (see DocSession.startBroadcasting); this
 * function only wires the per-socket message handling and bookkeeping.
 */
export async function attachWsHandlers(
  ws: WebSocket,
  layoutId: string,
  userId: string,
  role: 'owner' | 'editor' | 'viewer' = 'editor',
  auth: WsAuth = {},
): Promise<() => Promise<void>> {
  const { credential } = auth;
  // Not const: a site admin who loses a real role mid-session becomes a read-only look (checkOnce).
  let adminView = auth.adminView ?? false;
  let readOnly = (auth.readOnly ?? false) || adminView;
  const sender: Sender = { layoutId, userId, client: auth.client ?? '', credential, noted: new Set(), pace: newPace(), adminView };
  // A suspended person, or a suspended owner's layout, is read-only; checked
  // again with the role (below).
  const [suspendedNow, session, account] = await Promise.all([
    suspendedIn(userId, layoutId),
    docHub.getOrCreate(layoutId),
    db.select({ displayName: schema.users.displayName }).from(schema.users).where(eq(schema.users.id, userId)).get(),
  ]);
  let suspended = suspendedNow;
  const cap = (r: 'owner' | 'editor' | 'viewer') => (readOnly || suspended ? 'viewer' : r);
  // An admin's look is attached without a person behind it: no presence entry is ever taken from it.
  if (adminView) docHub.attach(session, ws);
  else docHub.attach(session, ws, userId, publicName(userId, account?.displayName));
  if (session.closed) {
    // The layout was deleted between hydrate and attach.
    ws.close(CLOSE_LAYOUT_GONE, 'layout_deleted');
    return async () => {
      await docHub.detach(session, ws);
    };
  }

  // 1. Send the current state to the new client (sync step 1).
  sendSyncStep1(ws, session);

  // 2. Send the current awareness so the new client knows about peers.
  if (session.awareness.getStates().size > 0) {
    sendBytes(
      ws,
      encodeAwarenessUpdate(session.awareness, [...session.awareness.getStates().keys()]),
    );
  }

  // 3. Doc and awareness updates (persist + fan-out) are handled by the
  //    session's single listeners.

  // 4. Wire up message handling: what came early first, in order, then the rest.
  let currentRole = cap(role);
  sender.crew = !readOnly && !suspended;
  const early = auth.early?.take() ?? [];
  const onMessage = (data: Buffer) => {
    // Nothing more is read from a connection being closed (what follows a
    // refused update, a revoked sign-in's last messages).
    if (ws.readyState !== ws.OPEN) return;
    // Pacing (ws/pacing.ts): past it the connection is closed with 1013
    // "try again later"; both apps reconnect and their sync step 2 brings
    // whatever was not taken, so nothing is lost.
    if (!sender.pace.messages.take(1) || !sender.pace.bytes.take(data.length)) {
      slowDown(ws, session, sender, data.length);
      return;
    }
    try {
      handleMessage(ws, session, new Uint8Array(data), currentRole, sender);
    } catch {
      // Drop malformed messages silently — Yjs protocol errors should
      // never propagate to the client.
    }
  };
  ws.on('message', onMessage);
  for (const data of early) onMessage(data);

  // 5. Access checks: every revalidateMs, and at once when a route changes
  //    who may open this layout (ws/liveAccess.ts). A removed user is
  //    disconnected; a downgraded or suspended one is held to viewer.
  const checkOnce = async (): Promise<void> => {
    // The session / token may have expired or been revoked (logout
    // elsewhere, admin "revoke all", token revoked on the Devices page)
    // without us hearing about it.
    if (credential !== undefined && !(await isCredentialActive(credential))) {
      ws.close(1008, revokedReason(credential));
      return;
    }
    const { role: refreshedRole, adminView: refreshedAdminView } = await resolveLayoutView(userId, layoutId);
    if (refreshedRole === null) {
      // Access revoked. Close with our "not_found" code so the client
      // surfaces the same error as a stale page reload would.
      ws.close(4404, 'access_revoked');
      return;
    }
    suspended = await suspendedIn(userId, layoutId);
    // Role downgraded (or upgraded), or suspended: later messages are
    // handled at the new tier. The user still has access, so the
    // connection stays; the editor's UI catches up when it refetches the
    // layout.
    // Whether the access is a role or an admin's look is taken afresh too:
    // a site admin whose role was taken away keeps a read-only look, with no
    // crew standing and no presence of their own.
    if (refreshedAdminView && !adminView) {
      adminView = true;
      readOnly = true;
      sender.adminView = true;
      const owned = session.releaseAwareness(ws);
      if (owned.length > 0 && !session.closed) awarenessProtocol.removeAwarenessStates(session.awareness, owned, ws);
    }
    currentRole = cap(refreshedRole);
    sender.crew = !readOnly && !suspended;
  };
  let checking = false;
  let checkAgain = false;
  const check = async (): Promise<void> => {
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    try {
      do {
        checkAgain = false;
        try {
          await checkOnce();
        } catch {
          /* DB transient — try again next time */
        }
      } while (checkAgain);
    } finally {
      checking = false;
    }
  };
  const revalidateTimer = setInterval(() => void check(), wsTiming.revalidateMs);
  const stopListening = onAccessChanged((c) => {
    if (concerns(c, userId, layoutId)) void check();
  });

  return async () => {
    clearInterval(revalidateTimer);
    stopListening();
    // Remove this client's own awareness entries (only those it still
    // owns) so others see them disappear.
    const owned = session.releaseAwareness(ws);
    if (owned.length > 0 && !session.closed) {
      awarenessProtocol.removeAwarenessStates(session.awareness, owned, ws);
    }
    await docHub.detach(session, ws);
    // "Updated while you were away" counts from here (sharedModules/visits.ts),
    // also when this was the last connection and the room closed with it.
    if (adminView) return;
    await stampVisit(layoutId, userId).catch((err: unknown) => {
      // (A layout deleted meanwhile has nobody to remember.)
      if (!session.closed) console.error("[ws] couldn't note when someone left layout %s", layoutId, err);
    });
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * One message from a connection that is open and within its pace (the
 * socket's 'message' listener above). Exported for the fuzz harness
 * (src/fuzz/room.ts), which sends it messages the way that listener does.
 */
export function handleMessage(
  ws: WebSocket,
  session: DocSession,
  msg: Uint8Array,
  role: 'owner' | 'editor' | 'viewer',
  sender: Sender,
): void {
  const decoder = decoding.createDecoder(msg);
  const messageType = decoding.readVarUint(decoder);
  // A site admin's look only asks for the document (sync step 1): their writes and
  // presence are dropped here, whatever the role below says.
  if (sender.adminView && messageType !== MESSAGE_SYNC) return;
  switch (messageType) {
    case MESSAGE_SYNC: {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      const syncType = decoding.readVarUint(decoder);
      if (syncType === syncProtocol.messageYjsSyncStep1) {
        // A read ("send me what I'm missing"): how every client, viewers
        // included, gets the document at all. One no app writes is dropped.
        // Answered a few times per connection, then at most every
        // step1EveryMs (ws/pacing.ts): the apps ask once per connection.
        const stateVector = decoding.readVarUint8Array(decoder);
        if (checkStateVector(stateVector) !== null) return;
        if (!sender.pace.step1.take(1)) return;
        withoutPending(session.doc, () => syncProtocol.writeSyncStep2(encoder, session.doc, stateVector));
      } else if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
        // The client's own state / edits: write paths. A viewer's are
        // dropped (a hostile viewer can't corrupt the doc), but for a
        // session's crew, who may move cars and flip switches within their
        // role (ws/opsGuard.ts): checked below, before anything else reads it.
        if (sender.adminView || (role === 'viewer' && !sender.crew)) return;
        const update = decoding.readVarUint8Array(decoder);
        // Checked before it is applied, so a refused one leaves the doc as
        // it was: first that both apps can read it, then what it holds.
        const unreadable = checkUpdate(update);
        if (unreadable !== null) {
          refuseUpdate(ws, session, sender, update.length, 'unreadable', unreadable);
          return;
        }
        // Decoded once for the checks that read its structs (ws/decoded.ts).
        // One Yjs can't decode passes them; Yjs refuses it on its own below.
        const decoded = decodeIncoming(update);
        if (role === 'viewer') {
          // Nothing a viewer sends is held back or worked out later: it is
          // checked now, against the layout as it is, or dropped.
          if (!decoded) return;
          const bad = opsProblem(session.doc, decoded, session.layoutId, opsSender(ws, session, sender, role), update);
          if (bad === VIEWER_DROPPED) return;
          if (bad !== null) {
            refuseOps(ws, session, sender, update.length, bad);
            return;
          }
        }
        // What applying it costs (ws/yjsWork.ts): within a limit per
        // update, and per person (ws/pacing.ts workBudget: past it, they slow down).
        if (decoded) {
          const work = yjsWork(session.doc, decoded);
          if (work > MAX_UPDATE_WORK && ownWork(session.doc, decoded) <= MAX_UPDATE_WORK) {
            // Too much only with what waits in the room: that goes, and the
            // sender tries again (what it sends then holds all the room lacks).
            dropPending(session.doc);
            slowDown(ws, session, sender, update.length);
            return;
          }
          if (work > MAX_UPDATE_WORK) {
            refuseUpdate(ws, session, sender, update.length, 'unreadable', `applying it would take ${work} steps, more than ${MAX_UPDATE_WORK}`);
            return;
          }
          const allowance = workBudget(sender.userId);
          if (!allowance.available()) {
            slowDown(ws, session, sender, update.length);
            return;
          }
          allowance.charge(work);
        }
        // One that would leave some of it waiting for an earlier edit and
        // delete something the room has is held whole until that edit
        // arrives (ws/held.ts), then checked and applied as one.
        if (decoded && role !== 'viewer' && holdIfEarly(ws, session, sender, update, decoded, role)) return;
        claimReady(session.doc, null); // (what a step of the server's own left)
        const taken = takeUpdate(ws, session, sender, update, decoded, role);
        if (role === 'viewer') {
          // Nothing lands on a viewer's word but what was checked above.
          const bytes = dropFreshReady(session.doc);
          if (bytes > 0) console.warn(`[ws] layout ${session.layoutId}: dropped ${bytes} bytes that had waited for an earlier edit (a viewer's came instead)`);
        } else claimReady(session.doc, { userId: sender.userId, role, client: ws });
        if (taken) landHeld(session);
        if (role !== 'viewer') landReady(session);
      }
      if (encoding.length(encoder) > 1) {
        sendBytes(ws, encoding.toUint8Array(encoder));
      }
      break;
    }
    case MESSAGE_AWARENESS: {
      // Presence: only this connection's own entries, within limits (DocSession.applyClientAwareness).
      const update = decoding.readVarUint8Array(decoder);
      if (update.length > MAX_AWARENESS_BYTES) return;
      // A message holding none of this connection's own entries (an older
      // web page sends everyone's presence back) isn't counted against its
      // pacing: in a crowded layout that closed idle people with 1013. Its
      // bytes still count.
      if (session.applyClientAwareness(ws, update) === 0) sender.pace.messages.give(1);
      break;
    }
    default:
      // Unknown message type — ignore.
      break;
  }
}

/**
 * The checks of an update that read the room (grid and drawing settings,
 * merges), applying it, and the limits on what it leaves waiting: for one
 * that just arrived, and for one held until the edit before it arrived
 * (landHeld). False when it was refused (the connection is then closed).
 */
function takeUpdate(ws: WebSocket, session: DocSession, sender: Sender, update: Uint8Array, decoded: DecodedUpdate | null, role: 'owner' | 'editor' | 'viewer'): boolean {
  // What an operating session allows (ws/opsGuard.ts), against the layout as
  // it is now (for a held update: as it is when it lands). A viewer's was
  // checked as it came in, and nothing has changed since.
  if (role !== 'viewer') {
    if (!decoded) {
      if (sessionRunsSafe(session)) {
        refuseOps(ws, session, sender, update.length, 'it can’t be read, while a session runs');
        return false;
      }
    } else {
      const bad = opsProblem(session.doc, decoded, session.layoutId, opsSender(ws, session, sender, role), update);
      if (bad !== null) {
        refuseOps(ws, session, sender, update.length, bad);
        return false;
      }
    }
  }
  // The few it works out on a copy of the layout count against the
  // sender's copy budget (ws/pacing.ts): past it, they slow down. One
  // that lands changes waiting on another editor counts against the
  // room's and theirs instead (ws/pending.ts copyPayer).
  const payer = copyPayer(session.doc, decoded, sender.userId);
  // (Asked once: an update its checks may work out on a copy is worked out
  // by all of them, rather than slowed down by what its own first copy cost.)
  const mayPay = payer.available();
  const mayCopy = () => mayPay;
  // A session can be deleted once it has ended (ws/opsGuard.ts).
  const copiedForSessions = guardWork.copyBytes;
  const badSession = decoded ? liveSessionProblem(session.doc, decoded, update, mayCopy) : null;
  payer.charge(guardWork.copyBytes - copiedForSessions);
  if (badSession === SESSION_COPY_BUDGET_SPENT) {
    slowDown(ws, session, sender, update.length);
    return false;
  }
  if (badSession !== null) {
    refuseOps(ws, session, sender, update.length, badSession);
    return false;
  }
  const copied = guardWork.copyBytes;
  const badGrid = decoded ? checkGridSizesDecoded(session.doc, update, decoded, mayCopy) : null;
  payer.charge(guardWork.copyBytes - copied);
  if (badGrid === COPY_BUDGET_SPENT) {
    slowDown(ws, session, sender, update.length);
    return false;
  }
  if (badGrid !== null) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', badGrid);
    return false;
  }
  // The background picture only ever comes from this server (backgroundGuard.ts).
  const badBackground = decoded ? backgroundUrlProblem(session.doc, session.layoutId, decoded) : null;
  if (badBackground !== null) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', badBackground);
    return false;
  }
  // A module's part keys hold only what the apps write (memberGuard.ts).
  const badMember = decoded ? memberKeyProblem(session.doc, decoded) : null;
  if (badMember !== null) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', badMember);
    return false;
  }
  // Places stay within their limits (placesGuard.ts).
  const copiedForPlaces = guardWork.copyBytes;
  const badPlaces = decoded ? placesProblem(session.doc, decoded, update, mayCopy) : null;
  payer.charge(guardWork.copyBytes - copiedForPlaces);
  if (badPlaces === PLACES_COPY_BUDGET_SPENT) {
    slowDown(ws, session, sender, update.length);
    return false;
  }
  if (badPlaces !== null) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', badPlaces);
    return false;
  }
  // A shared module's parts stay its owner's (sharedGuard.ts): one this
  // breaks is put back once it is in (below).
  const copiedForLock = guardWork.copyBytes;
  const lockCheck = decoded ? sharedLockCheck(session.doc, update, decoded, mayCopy, sharedPartLookup(session.layoutId)) : null;
  payer.charge(guardWork.copyBytes - copiedForLock);
  if (lockCheck === LOCK_COPY_BUDGET_SPENT) {
    slowDown(ws, session, sender, update.length);
    return false;
  }
  if (lockCheck === LOCK_NOT_PUT_BACK) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', lockCheck);
    return false;
  }
  const broken: LockBreak | null = lockCheck;
  const check = checkIncomingDecoded(session.doc, update, decoded);
  if (check.refuse) {
    refuseMerge(ws, session, sender, check);
    return false;
  }
  if (check.suspicious) flagUpdate(session, sender, check);
  const sharedBefore = sharedPlacedIds(session.doc);
  const pending = savePending(session.doc);
  // Many parts deleted at once: the layout as it was goes in its history first.
  if (decoded) keepBeforeBulkDelete(session, decoded, sender.unknown ? null : sender.userId);
  try {
    // Origin = this socket, so our own broadcasts skip this client.
    Y.applyUpdate(session.doc, update, ws);
  } catch (err) {
    if (once(sender, 'apply_error')) {
      console.error(
        `[ws] could not apply an update to layout ${session.layoutId} from user ${sender.userId} ` +
          `(${sender.client || 'unknown client'}; later ones from this connection aren't logged): ${String(err)}`,
      );
    }
  }
  if (broken) putSharedBack(session, sender, update.length, broken);
  if (decoded && role === 'viewer') noteClaims(decoded, opsSender(ws, session, sender, role));
  lookOverNewShared(session, sharedBefore);
  // What it left waiting for changes the room doesn't have is kept up
  // to a limit (ws/pending.ts), with the updates the room holds back
  // (ws/held.ts). Past it, what this update left goes; what it
  // integrated stays (stored and sent like any edit).
  const nowPending = pendingBytes(session.doc);
  if (nowPending + session.held.bytes + readyBytes(session.doc) > MAX_PENDING_BYTES && nowPending > pending.bytes) {
    restorePending(session.doc, pending);
    refuseUpdate(ws, session, sender, update.length, 'incomplete', `it leaves ${nowPending} bytes waiting for changes the layout doesn't have`);
    return false;
  }
  // Deletions waiting are read again with every update: far less of them.
  const nowDs = pendingDsBytes(session.doc);
  if (nowDs > MAX_PENDING_DS_BYTES && nowDs > (pending.ds?.length ?? 0)) {
    restorePending(session.doc, pending);
    refuseUpdate(ws, session, sender, update.length, 'incomplete', `it leaves ${nowDs} bytes of deletions waiting for changes the layout doesn't have`);
    return false;
  }
  // Changes left waiting on another editor's: only while the room's
  // budget for them lasts (ws/pending.ts), and on whoever left them.
  const foreign = newForeignWaits(session.doc, pending, decoded);
  if (foreign.length > 0) {
    if (!mayLeaveForeignWaits(session.doc)) {
      restorePending(session.doc, pending);
      refuseUpdate(ws, session, sender, update.length, 'incomplete', 'it leaves changes waiting for another editor\'s, past what the layout takes for now');
      return false;
    }
    noteForeignWaits(session.doc, foreign, sender.userId);
  }
  return true;
}

/**
 * Hold `update` back if some of it would wait for an earlier edit the room
 * doesn't have and it deletes something the room has (ws/held.ts): applied
 * now, the deletion would land before what replaces it. True when it was
 * held or refused. A drawing setting it writes out of range, where that can
 * be told now, is refused at once; the rest is checked when it lands.
 */
function holdIfEarly(ws: WebSocket, session: DocSession, sender: Sender, update: Uint8Array, decoded: DecodedUpdate, role: 'owner' | 'editor' | 'viewer'): boolean {
  const waitsFor = waitsOn(session.doc, decoded);
  if (!waitsFor || !deletesPresent(session.doc, decoded.ds)) return false;
  const bad = heldValueProblem(session.doc, decoded);
  if (bad !== null) {
    refuseUpdate(ws, session, sender, update.length, 'unreadable', bad);
    return true;
  }
  const { held } = session;
  if (held.count >= MAX_HELD_UPDATES || held.bytes + pendingBytes(session.doc) + readyBytes(session.doc) + update.length > MAX_PENDING_BYTES) {
    // Past what a room holds: "try again later". The app reconnects and its
    // sync step 2 brings this and the edit it waits for together.
    closeSlowDown(ws, session);
    if (once(sender, 'held_full')) {
      console.warn(
        `[ws] closed a connection to layout ${session.layoutId} from user ${sender.userId} (${sender.client || 'unknown client'}): ` +
          `the room holds ${held.count} updates (${held.bytes} bytes) waiting for the edits before them`,
      );
    }
    return true;
  }
  held.add({ client: ws, sender: { ...sender, heldRole: role === 'owner' ? 'owner' : 'editor' }, update, decoded, waitsFor });
  return true;
}

/** Apply the held updates whose earlier edits have now arrived (each may let others land). */
function landHeld(session: DocSession): void {
  for (let entry = session.held.takeReady(session.doc); entry; entry = session.held.takeReady(session.doc)) {
    const ws = entry.client as WebSocket;
    if (ws.readyState !== ws.OPEN || !session.clients.has(ws)) continue;
    // (Only an owner's or editor's update is ever held.)
    const role = entry.sender.heldRole ?? 'editor';
    takeUpdate(ws, session, entry.sender, entry.update, entry.decoded, role);
    claimReady(session.doc, { userId: entry.sender.userId, role, client: ws });
  }
}

/** What the checks note once per connection: nothing here has one, and landReady logs what it drops itself. */
const NOTED = ['ops_refused', 'update_refused', 'slow_down', 'shared_put_back', 'merge_suspected'] as const;

/**
 * Take what waited in the room and doesn't have to any more (ws/pending.ts)
 * like an update that arrives: the same checks, against the layout as it is
 * now, then sent to everyone. It is checked as what the person sent whose
 * message made it ready, whoever writes now, and against their copy budget;
 * when that isn't known, or they have left, as nobody's in particular (no
 * role in a session). What the checks refuse is dropped, and no connection
 * is closed for it. What a spent budget keeps from being checked stays for
 * a later edit, within what a room holds waiting.
 */
export function landReady(session: DocSession): void {
  const { doc } = session;
  const later: Ready[] = [];
  const dropped = (bytes: number, why: string) =>
    console.warn(`[ws] layout ${session.layoutId}: dropped ${bytes} bytes that had waited for an earlier edit (${why})`);
  claimReady(doc, null);
  for (let entries = takeReady(doc); entries.length > 0; entries = takeReady(doc)) {
    for (const entry of entries) {
      const { update } = entry;
      const socket = entry.by?.client as WebSocket | undefined;
      const by = socket && socket.readyState === socket.OPEN && session.clients.has(socket) ? entry.by : null;
      // (An id no account has. Not '': a session's guests have that one.)
      const userId = by?.userId ?? `(unknown) ${session.layoutId}`;
      if (!copyBudget(userId).available()) {
        later.push(entry);
        continue;
      }
      const decoded = checkUpdate(update) === null ? decodeIncoming(update) : null;
      if (!decoded || yjsWork(doc, decoded) > MAX_UPDATE_WORK) {
        dropped(update.length, 'it can’t be read');
        continue;
      }
      let refused: string | null = null;
      // Nobody's connection: a refusal is noted here, and everyone gets what lands.
      const nobody = {
        OPEN: 1,
        readyState: 1,
        send: () => {},
        close: (_code: number, reason: string) => {
          refused ??= reason;
        },
      } as unknown as WebSocket;
      const from: Sender = { layoutId: session.layoutId, userId, unknown: by === null, client: '', noted: new Set(NOTED), pace: newPace() };
      const taken = takeUpdate(nobody, session, from, update, decoded, by?.role ?? 'editor');
      claimReady(doc, by);
      if (taken) landHeld(session);
      if (refused === SLOW_DOWN_REASON) later.push(entry);
      else if (refused !== null) dropped(update.length, refused);
    }
  }
  let room = MAX_PENDING_BYTES - pendingBytes(doc) - session.held.bytes;
  const kept = later.filter((e) => {
    if (e.update.length > room) {
      dropped(e.update.length, 'the layout holds too much that waits');
      return false;
    }
    room -= e.update.length;
    return true;
  });
  putReadyBack(doc, kept);
}

/**
 * What an audit event says about the sender's app: "Desktop app 2.0.12" or
 * a rough browser name ("Firefox on Linux"), never the user agent, which
 * the layout's viewers can read (docs/PRIVACY-DATA.md).
 */
export function auditClient(userAgent: string): string | null {
  const desktop = /(?:Collaborative)?BrickLayoutDesigner\/(\S+)/.exec(userAgent);
  if (desktop) return `Desktop app ${desktop[1]}`;
  return deviceName(userAgent || undefined);
}

function mergePayload(sender: Sender, check: MergeCheck): Record<string, unknown> {
  return {
    client: auditClient(sender.client),
    via: sender.credential?.kind ?? null,
    updateBytes: check.updateBytes,
    foreignLayers: check.foreignLayers,
    unseenClients: check.unseenClients,
    layoutLayers: check.docLayers,
  };
}

/**
 * The update would merge another layout's layers into this one: drop it
 * whole, end this connection with a reason both apps know, and say so in
 * the log and the audit.
 */
function refuseMerge(ws: WebSocket, session: DocSession, sender: Sender, check: MergeCheck): void {
  session.held.drop(ws);
  console.warn(
    `[ws] refused an update to layout ${session.layoutId} from user ${sender.userId} (${sender.client || 'unknown client'}): ` +
      `it adds ${check.foreignLayers} layer entries from another layout (${check.updateBytes} bytes, ` +
      `${check.unseenClients} unseen clients; the layout has ${check.docLayers} layers)`,
  );
  try {
    ws.close(CLOSE_MERGE_REFUSED, MERGE_REFUSED_REASON);
  } catch {
    /* already closed */
  }
  writeAuditEvent({
    layoutId: session.layoutId,
    userId: sender.unknown ? null : sender.userId,
    eventType: 'layout_merge_refused',
    payload: mergePayload(sender, check),
  }).catch((err) => console.error('[ws] could not write the layout_merge_refused audit event', err));
}

/** Sending faster than ws/pacing.ts allows: close with 1013 "try again later" (the apps reconnect), logged once. */
function slowDown(ws: WebSocket, session: DocSession, sender: Sender, bytes: number): void {
  closeSlowDown(ws, session);
  if (!once(sender, 'slow_down')) return;
  console.warn(
    `[ws] closed a connection to layout ${session.layoutId} from user ${sender.userId} (${sender.client || 'unknown client'}): ` +
      `it sent faster than allowed (last message ${bytes} bytes)`,
  );
}

/** Close with 1013 "try again later"; what the connection held back goes (its next sync step 2 brings it again). */
function closeSlowDown(ws: WebSocket, session: DocSession): void {
  session.held.drop(ws);
  try {
    ws.close(CLOSE_SLOW_DOWN, SLOW_DOWN_REASON);
  } catch {
    /* already closed */
  }
}

/** True the first time this connection notes `what`. */
function once(sender: Sender, what: string): boolean {
  if (sender.noted.has(what)) return false;
  sender.noted.add(what);
  return true;
}

/**
 * The update can't be read by both apps, or leaves too much waiting for
 * changes the layout doesn't have: drop it, end this connection with a
 * reason both apps treat as final, and say so once in the log and the audit.
 */
/** The origin of the server's step putting shared modules back (sent to everyone, the sender too). */
export const SHARED_REPAIR_ORIGIN = 'cld-shared-repair';

/**
 * An update that broke the lock on shared modules is in: put them back as
 * they were, in the server's own step, which everyone gets (the sender
 * too, whose copy then matches the layout's again). Its connection stays
 * open: closing it would leave the change in the app's copy, sent again
 * and again (sharedGuard.ts).
 */
/** The shared placed modules of a room, with the sidecar they were read from. */
function sharedPlacedIds(doc: Y.Doc): { cache: unknown; ids: Set<string> } {
  try {
    const cache = readSidecarCache(doc);
    return { cache, ids: new Set(sharedModulesIn(cache).map((p) => p.placedId)) };
  } catch {
    return { cache: null, ids: new Set() };
  }
}

/** Shared modules that came in with an update (placed, or put back): their places are their owners' (sharedModules/ownerPlaces.ts). */
function lookOverNewShared(session: DocSession, before: { cache: unknown; ids: Set<string> }): void {
  const now = sharedPlacedIds(session.doc);
  if (now.cache === before.cache) return;
  const came = new Set([...now.ids].filter((id) => !before.ids.has(id)));
  if (came.size === 0) return;
  void import('../sharedModules/ownerPlaces.js')
    .then(({ ownersPlaces }) => ownersPlaces(session.layoutId, came))
    .catch((err: unknown) => console.error("[ws] couldn't look over the shared modules of layout %s", session.layoutId, err));
}

function putSharedBack(session: DocSession, sender: Sender, updateBytes: number, broken: LockBreak): void {
  guardWork.sharedPutBack += 1;
  try {
    repairShared(session.doc, broken, SHARED_REPAIR_ORIGIN);
  } catch (err) {
    console.error(`[ws] could not put the shared modules of layout ${session.layoutId} back: ${String(err)}`);
  }
  // Extra copies that were there already: the owner's version says which one goes (sharedModules/repair.ts).
  if ([...broken.before.shared.values()].some((m) => [...m.counts.values()].some((n) => n > 1))) {
    void import('../sharedModules/repair.js')
      .then(({ repairSharedParts }) => repairSharedParts(session, { wholeSets: true }))
      .catch((err: unknown) => console.error("[ws] couldn't look over the shared modules of layout %s", session.layoutId, err));
  }
  if (!once(sender, 'shared_put_back')) return;
  console.warn(
    `[ws] put shared modules back in layout ${session.layoutId} after an update from user ${sender.userId} (${sender.client || 'unknown client'}): ${broken.why} (${updateBytes} bytes)`,
  );
  writeAuditEvent({
    layoutId: session.layoutId,
    userId: sender.userId,
    eventType: 'layout_update_refused',
    payload: { client: auditClient(sender.client), via: sender.credential?.kind ?? null, updateBytes, kind: 'locked', why: broken.why, putBack: broken.modules.length },
  }).catch((err) => console.error('[ws] could not write the layout_update_refused audit event', err));
}

/** Who sends an update, as the session guard reads it. */
function opsSender(ws: WebSocket, session: DocSession, sender: Sender, role: 'owner' | 'editor' | 'viewer'): OpsSender {
  return {
    userId: sender.userId,
    role,
    crew: sender.crew === true,
    ownsClient: (client) => session.awarenessOwners.get(client) === ws,
    claims: session.opsClaims,
  };
}

function sessionRunsSafe(session: DocSession): boolean {
  try {
    return opsRuns(session.doc);
  } catch {
    return true;
  }
}

/** An update the operating session doesn't allow: dropped, the connection closed with OPS_REFUSED_REASON, said once in the log and the audit. */
function refuseOps(ws: WebSocket, session: DocSession, sender: Sender, updateBytes: number, why: string): void {
  session.held.drop(ws);
  try {
    ws.close(CLOSE_MERGE_REFUSED, OPS_REFUSED_REASON);
  } catch {
    /* already closed */
  }
  if (!once(sender, 'ops_refused')) return;
  console.warn(`[ws] refused an update to layout ${session.layoutId} from user ${sender.userId} (${sender.client || 'unknown client'}): ${why} (${updateBytes} bytes)`);
  writeAuditEvent({
    layoutId: session.layoutId,
    userId: sender.userId,
    eventType: 'layout_update_refused',
    payload: { client: auditClient(sender.client), via: sender.credential?.kind ?? null, updateBytes, kind: 'ops', why },
  }).catch((err) => console.error('[ws] could not write the layout_update_refused audit event', err));
}

function refuseUpdate(
  ws: WebSocket,
  session: DocSession,
  sender: Sender,
  updateBytes: number,
  kind: 'unreadable' | 'incomplete',
  why: string,
): void {
  session.held.drop(ws);
  try {
    ws.close(CLOSE_MERGE_REFUSED, UPDATE_REFUSED_REASON);
  } catch {
    /* already closed */
  }
  if (!once(sender, 'update_refused')) return;
  console.warn(
    `[ws] refused an update to layout ${session.layoutId} from user ${sender.userId} (${sender.client || 'unknown client'}): ${why} (${updateBytes} bytes)`,
  );
  writeAuditEvent({
    layoutId: session.layoutId,
    userId: sender.userId,
    eventType: 'layout_update_refused',
    payload: { client: auditClient(sender.client), via: sender.credential?.kind ?? null, updateBytes, kind, why },
  }).catch((err) => console.error('[ws] could not write the layout_update_refused audit event', err));
}

/** Applied, but unusual enough for the admins to see (mergeGuard.ts); once per connection. */
function flagUpdate(session: DocSession, sender: Sender, check: MergeCheck): void {
  if (!once(sender, 'merge_suspected')) return;
  console.warn(
    `[ws] layout ${session.layoutId}: an update from user ${sender.userId} (${sender.client || 'unknown client'}) ` +
      `brings items from ${check.unseenClients} clients this layout has never seen (${check.updateBytes} bytes); applied`,
  );
  writeAuditEvent({
    layoutId: session.layoutId,
    userId: sender.userId,
    eventType: 'layout_merge_suspected',
    payload: mergePayload(sender, check),
  }).catch((err) => console.error('[ws] could not write the layout_merge_suspected audit event', err));
}

function sendSyncStep1(ws: WebSocket, session: DocSession): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, session.doc);
  sendBytes(ws, encoding.toUint8Array(encoder));
}
