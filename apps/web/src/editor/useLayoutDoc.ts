// Owns the Y.Doc lifecycle for the editor.
//
// In Phase 4 this is a thin shim over y-websocket's `WebsocketProvider`.
// The provider:
//   - opens `ws://.../ws/layout/:id` (or wss in prod)
//   - performs the y-websocket sync handshake on connect
//   - streams local edits to the server, applies remote edits to the doc
//   - exposes a `Awareness` instance for cursor/selection broadcasts
//
// Persistence is now the server's job — every accepted update is written
// to `layout_updates` and periodically compacted into a fresh snapshot
// (see apps/server/src/ws/docHub.ts). The client doesn't ship a
// "save" message anymore: the server appends every accepted update to
// `layout_updates` before relaying it, so an edit is durable as soon as
// the socket is connected and synced. Save / Cmd-S therefore reports
// whether that is the case (see `saveNow`), and the editor offers a local
// .bbm download when it isn't.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { Awareness } from 'y-protocols/awareness';
import { canReadDoc, keepSidecarThroughUndo, mayAddDuplicates, removeDuplicateItems, repairSidecarCache, stampMemberKeys, stampShared } from '@cld/ydoc';
import { skipSweepAfterBigDeletes } from './bigDeletes';
import { watchModuleMerges } from './moduleMergeGuard';
import { keepRefusedCopy, type RefusedWhy } from './refusedCopies';
import { announceSignInEnded } from '../demo/demoVisitor';
import { notePresenceLayout } from './awareness';
import { OfflineEditWatch, replacedText } from './offlineEdits';
import { DOWNLOAD_ORIGIN, downloadLayout, keepOpenWhileFirstSync } from './layoutDownload';

export type SaveStatus =
  | { kind: 'connecting' }
  | { kind: 'synced' }
  /** `longer`: still not back OFFLINE_AFTER_MS after it dropped (the pill says "Offline"). */
  | { kind: 'reconnecting'; lastSyncedAt: number | null; longer?: boolean }
  | { kind: 'offline'; lastSyncedAt: number | null }
  | { kind: 'error'; message: string }
  /** The module editor: changes not saved yet (Save sends them). */
  | { kind: 'unsaved' }
  | { kind: 'saving' };

export interface LayoutDocState {
  doc: Y.Doc | null;
  awareness: Awareness | null;
  /** Connection status — drives the synced/reconnecting indicator. */
  status: SaveStatus;
  /**
   * Explicit Save / Cmd-S. Resolves 'saved' when the socket is connected
   * and synced (every edit has then reached the server, which persists
   * each update), 'offline' otherwise.
   */
  saveNow: () => Promise<SaveResult>;
  /**
   * The module editor: work to finish before a save counts as done (its
   * picture), so "Saved" only shows once everything has arrived.
   */
  setAfterSave?: (fn: (() => Promise<unknown>) | null) => void;
  /** The module editor: the next save's "What changed" note. */
  setSaveNote?: (note: string) => void;
  /** Surfaced to the UI for "couldn't connect" cases (auth, 404, etc). */
  loadError: Error | null;
  loading: boolean;
  /**
   * Signed out while the layout was open (a sign-out elsewhere, a sign-in
   * that ran out): it stays open, read only, and nothing is lost; after
   * signing in again, `reconnect` picks up where it left off and sends
   * what wasn't sent.
   */
  signedOut?: boolean;
  reconnect?: () => void;
}

/**
 * Origin tag used on every transaction the local user makes. UndoManager
 * is configured with `trackedOrigins: new Set([LOCAL_ORIGIN])` so undo
 * only walks back transactions matching this id. The origin is
 * deliberately a runtime symbol so a server-relayed update (origin =
 * the WebsocketProvider instance) doesn't get reverted by Cmd-Z.
 */
export const LOCAL_ORIGIN = Symbol('cld-local-origin');
/** Tidying after concurrent edits (meta.cache, duplicate parts): not an undo step. */
const SIDECAR_REPAIR_ORIGIN = Symbol('cld-sidecar-repair');

export type SaveResult = 'saved' | 'offline';

/** No answer from the server at all for this long: say so. */
const SYNC_TIMEOUT_MS = 10_000;
/**
 * Connected, and the layout on its way: a big layout on a slow phone or
 * show Wi-Fi can take a while to arrive and be read.
 */
const SYNCING_TIMEOUT_MS = 60_000;

/** Retrying this long after the connection dropped: the pill says "Offline". */
export const OFFLINE_AFTER_MS = 5_000;

/** Why a layout won't open when its doc is newer than this page reads. */
export const UNREADABLE_LAYOUT =
  'This layout was saved by a newer version of Collaborative Brick Layout Designer. Reload the page to get the newest version, then open it again.';

/** Load errors the editor's error screen words (and offers Sign in for the last). */
export const LAYOUT_NOT_FOUND = "This layout isn't here: it may have been deleted, or it isn't shared with you. Ask its owner for access.";
export const LOAD_TIMED_OUT = "The layout hasn't opened yet. Check your connection: it opens by itself as soon as it gets through.";
export const SIGN_IN_TO_OPEN = 'This layout is private. Sign in with an account it is shared with to open it.';
/** The demo was reset (or turned off) while this layout was open: the page also offers to start again (demo/DemoResetNotice). */
export const DEMO_WAS_RESET = 'The demo was reset, so this layout went back to the start.';
/** The server refused what this page sent because it held another layout's parts (ws/mergeGuard.ts). */
export const MERGE_REFUSED =
  "The server didn't take this page's changes: they looked like another layout's parts going into this one, so the layout on the server wasn't changed. Nothing you did is lost: your copy is kept on this page. Save it as a new layout or download it.";

const MERGE_REFUSED_REASON = 'layout_merge_refused';

/** The server refused what this page sent because the apps can't read it (ws/updateGuard.ts). */
export const UPDATE_REFUSED =
  "The server didn't take this page's latest changes: they hold something the apps can't read, so the layout on the server wasn't changed. Nothing you did is lost: your copy is kept on this page. Save it as a new layout or download it.";

/** The same for changes made offline that an operating session, started meanwhile, doesn't allow. */
export const SESSION_REFUSED =
  "An operating session doesn't allow the changes you made while you were offline (one is running in this layout now, or the one you were in was deleted meanwhile), so the layout on the server wasn't changed. Nothing you did is lost: your copy is kept on this page. Save it as a new layout or download it.";

const UPDATE_REFUSED_REASON = 'unreadable_update';

/** The server refused a change an operating session doesn't allow (apps/server/src/ws/opsGuard.ts): the page loads the layout again. */
const OPS_REFUSED_REASON = 'ops_refused';
/** Set before that reload, so the page can say why (EditorPage). */
export const OPS_REFUSED_NOTE = 'cld:ops-refused';
export const OPS_REFUSED_TEXT = 'Your last change wasn’t taken: it’s outside what your role may do in this session. The layout was loaded again.';

/**
 * Close codes after which a connection never comes back: retrying can't
 * succeed (and y-websocket would otherwise reconnect with backoff forever).
 * An account put on hold (privacy) reconnects read only by itself.
 */
/** Why the server closes a live connection whose sign-in ended (apps/server/src/auth/credentials.ts, routes/ws.ts). */
const SIGNED_OUT_REASONS = new Set(['session_revoked', 'token_revoked', 'unauthorized']);

function isFinalClose(event: CloseEvent): boolean {
  if (event.code === 1008 && event.reason === 'account_restricted') return false;
  return event.code === 4404 || event.code === 1008;
}

/** Why a final close ended the layout, for the kept copy's card. */
function whyEnded(event: CloseEvent): RefusedWhy {
  if (event.reason === MERGE_REFUSED_REASON) return 'merge';
  if (event.reason === UPDATE_REFUSED_REASON) return 'unreadable';
  if (event.reason === OPS_REFUSED_REASON) return 'session';
  return event.code === 4404 ? 'gone' : 'signed_out';
}

/**
 * Layouts left (another layout opened in the app, Back, the layouts list)
 * with edits the server hasn't got yet: made offline, they reach the
 * server once the connection is back. Each keeps its own doc and provider,
 * for its own layout id only, until then; nothing is shared with the
 * layout opened next.
 */
const leaving = new Set<{ layoutId: string; provider: WebsocketProvider; doc: Y.Doc }>();

/** Layout ids whose left-behind edits are still on their way (tests, the unload guard). */
export function layoutsStillSending(): string[] {
  return [...leaving].map((l) => l.layoutId);
}

function onUnloadWhileSending(e: BeforeUnloadEvent): void {
  if (leaving.size === 0) return;
  e.preventDefault();
  e.returnValue = '';
}

/**
 * Calls `taken` once the server has handled everything sent on this
 * connection so far: the server answers in order, so its answer to one more
 * sync step 1 ("what am I missing?") comes after it took, or refused, what
 * went before. 'sync' alone doesn't say so: it comes with the server's copy,
 * before the server has read our edits. Not called when the connection
 * closes first (refused, dropped). Returns what stops waiting.
 */
export function whenServerHasIt(provider: WebsocketProvider, taken: () => void): () => void {
  const ws = provider.ws as WebSocket | null;
  if (!ws) return () => undefined;
  const stop = (): void => ws.removeEventListener('message', onMessage);
  const onMessage = (e: MessageEvent): void => {
    // A sync message (0), step 2 (1).
    const head = new Uint8Array(e.data as ArrayBuffer, 0, 2);
    if (head[0] !== 0 || head[1] !== 1) return;
    stop();
    taken();
  };
  ws.addEventListener('message', onMessage);
  // Sync (0), step 1 (0), then our state vector with its length in front.
  const state = Y.encodeStateVector(provider.doc);
  const length: number[] = [];
  for (let n = state.length; ; n >>>= 7) {
    length.push(n > 127 ? (n & 127) | 128 : n);
    if (n <= 127) break;
  }
  ws.send(new Uint8Array([0, 0, ...length, ...state]));
  return stop;
}

/** Keep a left layout's connection until the server has its edits, then close it. */
function finishSending(layoutId: string, provider: WebsocketProvider, doc: Y.Doc): void {
  const entry = { layoutId, provider, doc };
  leaving.add(entry);
  if (leaving.size === 1 && typeof window !== 'undefined') window.addEventListener('beforeunload', onUnloadWhileSending);
  const done = (keepDoc = false): void => {
    if (!leaving.delete(entry)) return;
    provider.off('sync', onSync);
    provider.off('connection-close', onClose);
    provider.disconnect();
    provider.destroy();
    if (!keepDoc) doc.destroy();
    if (leaving.size === 0 && typeof window !== 'undefined') window.removeEventListener('beforeunload', onUnloadWhileSending);
  };
  // Synced again: our reply to the server's step 1 (all it lacks) went out
  // before its step 2 arrived. Close once the server has taken it (it may
  // still refuse it: onClose keeps the copy).
  const onSync = (isSynced: boolean): void => {
    if (isSynced) whenServerHasIt(provider, () => done());
  };
  const onClose = (event: CloseEvent | null): void => {
    if (!event || !isFinalClose(event)) return;
    // Ended for good (refused, signed out, the layout gone) with its edits
    // never sent: the copy is kept (refusedCopies).
    done(keepRefusedCopy(layoutId, doc, whyEnded(event)));
  };
  provider.on('sync', onSync);
  provider.on('connection-close', onClose);
  // Left just after the connection came back.
  if (provider.wsconnected && provider.synced) onSync(true);
}

/**
 * The presence this tab shares, empty (null) until the layout has opened
 * here: y-protocols starts it as `{}`, which others can't draw (a tab still
 * opening a big layout used to blank everyone's editor), and re-sends it
 * every 15 s. usePublishAwareness fills it once the layout is open.
 */
export function newLivePresence(doc: Y.Doc, layoutId = ''): Awareness {
  const awareness = new Awareness(doc);
  awareness.setLocalState(null);
  notePresenceLayout(awareness, layoutId);
  return awareness;
}

/**
 * Make the provider send only this tab's own presence. y-websocket sends
 * every entry that changed, other people's too: each tab sent everyone's
 * cursor back to the server, about 20 messages a second per person moving,
 * so a crowded layout closed idle people for sending too fast.
 */
export function sendOnlyOwnPresence(provider: WebsocketProvider): void {
  const { awareness } = provider;
  const sendChanged = provider._awarenessUpdateHandler;
  awareness.off('update', sendChanged);
  const sendOwn = (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown): void => {
    const self = (c: number): boolean => c === awareness.clientID;
    const own = { added: changes.added.filter(self), updated: changes.updated.filter(self), removed: changes.removed.filter(self) };
    if (own.added.length + own.updated.length + own.removed.length > 0) sendChanged(own, origin);
  };
  // (destroy() takes the handler the provider holds off again.)
  provider._awarenessUpdateHandler = sendOwn;
  awareness.on('update', sendOwn);
}

/**
 * After a dropped connection, show who's here again at once. Without this
 * both sides showed nobody for up to 15 s after even a one-second drop:
 * - This tab forgets the others when the connection closes, but keeps the
 *   count each of them was at, and then ignores the server's list of who
 *   is here because those counts aren't newer. So the counts of people no
 *   longer shown are forgotten too.
 * - The others were told this tab left, and ignore its unchanged presence
 *   when it comes back. So on reconnecting it is sent again, as a new one.
 * (y-protocols re-sends a presence every 15 s, which is what fixed it before.)
 */
export function keepPresenceAcrossReconnects(provider: WebsocketProvider): () => void {
  const { awareness } = provider;
  const onStatus = (event: { status: string }): void => {
    if (event.status === 'connected') {
      const mine = awareness.getLocalState();
      if (mine !== null) awareness.setLocalState(mine);
      return;
    }
    for (const id of [...awareness.meta.keys()]) {
      if (id !== awareness.clientID && !awareness.getStates().has(id)) awareness.meta.delete(id);
    }
  };
  provider.on('status', onStatus);
  return () => provider.off('status', onStatus);
}

/** Build the WS URL relative to the current page (so dev + prod both work). */
function wsUrlBase(): string {
  if (typeof window === 'undefined') return '';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

/**
 * Whether `mine` holds anything `server` lacks: what the layout reads as
 * changes when mine is put on top of the server's copy. Only the doc's
 * shared types that `mine` reads are compared.
 */
export function holdsEditsServerLacks(server: Y.Doc, mine: Y.Doc): boolean {
  const both = new Y.Doc();
  Y.applyUpdate(both, Y.encodeStateAsUpdate(server));
  const read = (): string => {
    const out: Record<string, unknown> = {};
    for (const [name, type] of mine.share) {
      // A shared type nothing here reads (the doc only holds it untyped): skip it.
      if (type.constructor === Y.AbstractType) continue;
      out[name] = both.get(name, type.constructor as typeof Y.AbstractType<unknown>).toJSON();
    }
    return JSON.stringify(out);
  };
  const before = read();
  Y.applyUpdate(both, Y.encodeStateAsUpdate(mine));
  const after = read();
  both.destroy();
  return before !== after;
}

/**
 * `canEdit`: whether the person may edit the layout now (their role on it;
 * undefined until known). When it goes from yes to no while the layout is
 * open, the server has been dropping their edits since, and drops any
 * made offline too: the layout starts again from the server's copy, and a
 * copy holding edits the server lacks is kept (refusedCopies, 'view_only').
 */
export function useLayoutDoc(layoutId: string, canEdit?: boolean): LayoutDocState {
  const [doc, setDoc] = useState<Y.Doc | null>(null);
  const [awareness, setAwareness] = useState<Awareness | null>(null);
  const [status, setStatus] = useState<SaveStatus>({ kind: 'connecting' });
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const providerRef = useRef<WebsocketProvider | null>(null);
  const reconnectRef = useRef<() => void>(() => undefined);
  // Bumped to start the layout again from the server's copy (down to view only).
  const [generation, setGeneration] = useState(0);
  const restarting = useRef(false);
  // The copy from before starting again, until the server's copy is in to compare.
  const toCheck = useRef<Y.Doc | null>(null);
  const couldEdit = useRef(canEdit);

  useEffect(() => {
    const before = couldEdit.current;
    couldEdit.current = canEdit;
    if (before === true && canEdit === false && providerRef.current) {
      restarting.current = true;
      setGeneration((g) => g + 1);
    }
  }, [canEdit]);

  useEffect(() => {
    setDoc(null);
    setAwareness(null);
    setLoading(true);
    setLoadError(null);
    setSignedOut(false);
    setStatus({ kind: 'connecting' });

    const fresh = new Y.Doc();
    skipSweepAfterBigDeletes(fresh);
    // y-websocket appends `/<roomname>` to the base URL; we want the
    // ROOM to be the literal layout id (no slashes), so we include the
    // `/ws/layout` prefix in `wsUrlBase` and use `layoutId` as room.
    const provider = new WebsocketProvider(`${wsUrlBase()}/ws/layout`, layoutId, fresh, {
      // params: we rely on the session cookie for auth; nothing else.
      // Connected once the layout's first copy is in (downloadLayout, below).
      connect: false,
      awareness: newLivePresence(fresh, layoutId),
    });
    sendOnlyOwnPresence(provider);
    keepPresenceAcrossReconnects(provider);
    keepOpenWhileFirstSync(provider);
    providerRef.current = provider;

    let lastSyncedAt: number | null = null;
    // Signed out while open, and not signed in again yet.
    let isSignedOut = false;
    reconnectRef.current = () => {
      if (!isSignedOut || providerRef.current !== provider) return;
      isSignedOut = false;
      setSignedOut(false);
      setStatus({ kind: 'reconnecting', lastSyncedAt });
      provider.connect();
    };
    // Edits made while not connected and synced: sent on reconnect, so a
    // layout left before then finishes sending them (finishSending). They
    // stay "unsent" until the server has taken them: it may refuse them
    // after 'sync' (an operating session doesn't allow them), and this page
    // then holds the only copy.
    let unsent = false;
    let stopWaiting = (): void => undefined;
    // Refused by the server: the doc is handed to refusedCopies, not destroyed.
    let refused = false;
    // Parts changed while not in step, to say if someone else's change replaced them.
    const offlineEdits = new OfflineEditWatch();
    const onOfflineEdit = (tr: Y.Transaction): void => {
      if (tr.origin === LOCAL_ORIGIN && lastSyncedAt !== null && !(provider.wsconnected && provider.synced)) offlineEdits.note(tr);
    };
    fresh.on('afterTransaction', onOfflineEdit);
    const onDocUpdate = (_u: Uint8Array, origin: unknown): void => {
      if (origin !== provider && origin !== DOWNLOAD_ORIGIN && !(provider.wsconnected && provider.synced)) unsent = true;
    };
    fresh.on('update', onDocUpdate);
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    // Said "hasn't opened yet"; the provider keeps trying, and the layout
    // opens by itself if it gets through after all.
    let timedOut = false;
    const waitFor = (ms: number) => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        // Surface a clear message rather than spinning forever.
        timedOut = true;
        setLoadError(new Error(LOAD_TIMED_OUT));
        setStatus({ kind: 'error', message: 'connection timed out' });
      }, ms);
    };

    // A layout written by a newer (or much older) version than this page
    // reads: stop syncing rather than edit what we don't understand.
    const meta = fresh.getMap('meta');
    // Not to be connected (a layout this page can't read, or left).
    let stopped = false;
    const unreadable = (): boolean => {
      if (canReadDoc(meta.get('schemaVersion'))) return false;
      stopped = true;
      provider.disconnect();
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      setDoc(null);
      setLoadError(new Error(UNREADABLE_LAYOUT));
      return true;
    };
    const onMeta = (): void => {
      unreadable();
    };
    meta.observe(onMeta);

    const onSync = (isSynced: boolean): void => {
      if (isSynced) {
        if (unsent) {
          stopWaiting();
          stopWaiting = whenServerHasIt(provider, () => {
            unsent = false;
          });
        }
        if (unreadable()) return;
        // Started again at view only: keep the copy from before if the server lacks some of it.
        const earlier = toCheck.current;
        if (earlier) {
          toCheck.current = null;
          if (!(holdsEditsServerLacks(fresh, earlier) && keepRefusedCopy(layoutId, earlier, 'view_only'))) earlier.destroy();
        }
        if (syncTimer) {
          clearTimeout(syncTimer);
          syncTimer = null;
        }
        if (timedOut) {
          timedOut = false;
          setLoadError(null);
        }
        lastSyncedAt = Date.now();
        if (offlineEdits.size > 0) {
          // (Once our edits and theirs have both been applied: the repairs run 50 ms after.)
          setTimeout(() => {
            const { replaced, of } = offlineEdits.settle(fresh);
            // (The editor's store, loaded when it's needed: this file is also read where it isn't.)
            if (replaced > 0)
              void import('./editorStore').then(({ useEditorStore }) =>
                useEditorStore.getState().showNotice(replacedText(replaced, of), 'error', 12000),
              );
          }, 300);
        }
        setLoading(false);
        setDoc(fresh);
        setAwareness(provider.awareness);
        clearOffline();
        setStatus({ kind: 'synced' });
      }
    };

    // Still not back this long after the connection dropped: say "Offline"
    // (y-websocket keeps saying "connecting" while it retries). Back means
    // synced again: a connection that opens and drops at once (a proxy up
    // while the server or the network behind it is not) is not back, and
    // it said "Reconnecting…" for as long as that went on.
    let offlineTimer: ReturnType<typeof setTimeout> | null = null;
    let longer = false;
    const clearOffline = (): void => {
      if (offlineTimer) clearTimeout(offlineTimer);
      offlineTimer = null;
      longer = false;
    };
    const onStatus = (event: { status: 'disconnected' | 'connecting' | 'connected' }): void => {
      switch (event.status) {
        case 'connected':
          // 'sync' follows once the layout has arrived and been read:
          // give a big one on a slow phone time for that.
          if (syncTimer && !timedOut && lastSyncedAt === null) waitFor(SYNCING_TIMEOUT_MS);
          break;
        case 'connecting':
          setStatus({ kind: 'reconnecting', lastSyncedAt, longer });
          if (lastSyncedAt !== null && !offlineTimer && !longer)
            offlineTimer = setTimeout(() => {
              offlineTimer = null;
              // Stopped meanwhile (signed out, the layout gone): that says why itself.
              if (stopped || isSignedOut || !provider.shouldConnect) return;
              longer = true;
              setStatus({ kind: 'reconnecting', lastSyncedAt, longer: true });
            }, OFFLINE_AFTER_MS);
          break;
        case 'disconnected':
          // Already offline a while: it stays saying so, not flicking back each try.
          setStatus(longer ? { kind: 'reconnecting', lastSyncedAt, longer: true } : { kind: 'offline', lastSyncedAt });
          break;
      }
    };

    const onConnectionClose = (event: CloseEvent | null): void => {
      if (!event) return;
      if (event.code === 1008 && SIGNED_OUT_REASONS.has(event.reason) && lastSyncedAt !== null) {
        // Signed out while it was open: it stays open, read only, keeping
        // what wasn't sent; signing in again picks up from here (reconnect).
        provider.disconnect();
        isSignedOut = true;
        setSignedOut(true);
        setStatus({ kind: 'offline', lastSyncedAt });
        announceSignInEnded();
        return;
      }
      if (event.code === 1008 && event.reason === OPS_REFUSED_REASON && !unsent) {
        // A move the session doesn't allow (another job's car, the sheets
        // while it runs): nothing else waits to be sent, so the layout is
        // loaded again as the server has it, and the page says why.
        provider.disconnect();
        try {
          window.sessionStorage.setItem(OPS_REFUSED_NOTE, layoutId);
        } catch {
          /* no storage: it just loads again */
        }
        window.location.reload();
        return;
      }
      if (isFinalClose(event)) {
        // Terminal: retrying can't succeed, and y-websocket would
        // otherwise keep reconnecting with backoff forever. Edits made
        // offline never reached the server (signed out meanwhile, or the
        // layout deleted), so their copy is kept like a refused one.
        const hadUnsent = unsent;
        unsent = false;
        provider.disconnect();
        const why = whyEnded(event);
        if (why === 'merge' || why === 'unreadable' || why === 'session' || hadUnsent) refused = keepRefusedCopy(layoutId, fresh, why);
        if (syncTimer) {
          clearTimeout(syncTimer);
          syncTimer = null;
        }
        // Signed out (a demo reset, a sign-in that ran out): the demo notice checks /me.
        const demoEnded = event.reason === 'demo_reset' || event.reason === 'demo_off';
        if (event.code === 1008 || demoEnded) announceSignInEnded();
        setLoadError(
          new Error(
            demoEnded
              ? DEMO_WAS_RESET
              : event.code === 4404
              ? LAYOUT_NOT_FOUND
              : why === 'merge'
                ? MERGE_REFUSED
                : why === 'unreadable'
                  ? UPDATE_REFUSED
                  : why === 'session'
                  ? SESSION_REFUSED
                  : event.reason === 'account_pending_deletion'
                    ? 'Your account is being deleted, so you were signed out. Sign in again to keep it.'
                    : SIGN_IN_TO_OPEN,
          ),
        );
      } else if (event.code === 4429) {
        setLoadError(
          new Error(
            event.reason === 'limit_reached'
              ? 'Too many people have this layout open right now. Try again in a little while.'
              : 'This browser has too many layouts open at once. Close a few tabs, then try again.',
          ),
        );
      }
    };

    provider.on('sync', onSync);
    provider.on('status', onStatus);
    provider.on('connection-close', onConnectionClose);

    // After someone else's edit: when two people changed modules or labels
    // at once, rewrite meta.cache from the merged items so apps that only
    // read meta.cache (the desktop) see both (@cld/ydoc repairSidecarCache).
    let repairTimer: ReturnType<typeof setTimeout> | null = null;
    let duplicatesPossible = false;
    const onTransaction = (tr: Y.Transaction) => {
      // (Also after an undo: it can take back items meta.cache still has.)
      if (tr.origin !== provider && tr.origin !== DOWNLOAD_ORIGIN && !(tr.origin instanceof Y.UndoManager)) return;
      // Only an insert can leave an item there twice; a part moved in place
      // can't, and the look through every item (all 7,520 parts of a big
      // layout, after each of someone else's moves) is skipped.
      if (mayAddDuplicates(tr)) duplicatesPossible = true;
      if (repairTimer) return;
      repairTimer = setTimeout(() => {
        repairTimer = null;
        repairSidecarCache(fresh, SIDECAR_REPAIR_ORIGIN);
        // Module part keys under a lower shape stamp (two stamps written
        // at the same instant): older builds must refuse the layout.
        stampMemberKeys(fresh);
        // The same for a shared module under a lower stamp (doc shape 4).
        stampShared(fresh);
        // Two people moving the same part or ruler, or painting the same
        // cell, at once leave it there twice.
        if (duplicatesPossible) {
          duplicatesPossible = false;
          removeDuplicateItems(fresh, SIDECAR_REPAIR_ORIGIN);
        }
      }, 50);
    };
    fresh.on('afterTransaction', onTransaction);
    // Two people changing one module's name or look at the same instant:
    // the change made here is put back on top of theirs (moduleMergeGuard.ts).
    const stopModuleMerges = watchModuleMerges(fresh);
    // An undo right after someone else wrote the same module, label or
    // sidecar at the same instant doesn't leave it missing (@cld/ydoc).
    const stopSidecarUndo = keepSidecarThroughUndo(fresh, SIDECAR_REPAIR_ORIGIN);

    // The layout's first copy over HTTP, with progress (layoutDownload.ts),
    // then the live connection, which only sends what changed since. Without
    // the copy (signed out, offline, not shared), the live connection brings
    // the layout or says why it can't.
    const leaving = new AbortController();
    void downloadLayout(layoutId, fresh, leaving.signal).then(() => {
      if (stopped || leaving.signal.aborted) return;
      if (lastSyncedAt === null) waitFor(SYNC_TIMEOUT_MS);
      provider.connect();
    });

    return () => {
      clearOffline();
      stopWaiting();
      stopped = true;
      leaving.abort();
      if (syncTimer) clearTimeout(syncTimer);
      meta.unobserve(onMeta);
      provider.off('sync', onSync);
      provider.off('status', onStatus);
      provider.off('connection-close', onConnectionClose);
      fresh.off('afterTransaction', onTransaction);
      stopModuleMerges();
      stopSidecarUndo();
      fresh.off('update', onDocUpdate);
      fresh.off('afterTransaction', onOfflineEdit);
      if (repairTimer) clearTimeout(repairTimer);
      if (providerRef.current === provider) providerRef.current = null;
      if (restarting.current) {
        // Down to view only: the server takes none of this copy's edits any
        // more. It waits to be compared with the server's copy (onSync).
        restarting.current = false;
        provider.disconnect();
        provider.destroy();
        toCheck.current?.destroy();
        toCheck.current = fresh;
        return;
      }
      if (unsent && isSignedOut) {
        // Left while signed out with edits the server hasn't got: they're
        // kept as a copy (refusedCopies), as when a layout ends.
        provider.destroy();
        if (!keepRefusedCopy(layoutId, fresh, 'signed_out')) fresh.destroy();
        return;
      }
      if (unsent) {
        // Left with edits the server hasn't got: they still go to THIS
        // layout when the connection is back, never to the next one.
        finishSending(layoutId, provider, fresh);
        return;
      }
      provider.disconnect();
      provider.destroy();
      if (!refused) fresh.destroy();
    };
  }, [layoutId, generation]);

  // Leaving the layout before the server's copy came in: nothing to compare with.
  useEffect(
    () => () => {
      toCheck.current?.destroy();
      toCheck.current = null;
    },
    [layoutId],
  );

  // Edits stream over the socket and the server persists each update on
  // receipt, so "saved" means: connected and synced right now.
  const reconnect = useCallback(() => reconnectRef.current(), []);

  const saveNow = useCallback(async (): Promise<SaveResult> => {
    const p = providerRef.current;
    return p && p.wsconnected && p.synced ? 'saved' : 'offline';
  }, []);

  return useMemo(
    () => ({ doc, awareness, status, saveNow, loadError, loading, signedOut, reconnect }),
    [doc, awareness, status, saveNow, loadError, loading, signedOut, reconnect],
  );
}
