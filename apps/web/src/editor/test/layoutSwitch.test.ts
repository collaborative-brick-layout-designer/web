// Switching layouts never mixes them: each layout id gets its own doc and
// provider, and a layout left with offline edits keeps its own connection
// until they're sent, to that layout only.

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';

type Handler = (arg: unknown) => void;
const providers: FakeProvider[] = [];

class FakeSocket extends EventTarget {
  sent: Uint8Array[] = [];
  send(b: Uint8Array): void {
    this.sent.push(b);
  }
  /** The server's sync step 2: it has handled all that was sent before. */
  answer(): void {
    this.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([0, 1, 0]).buffer }));
  }
}

class FakeProvider {
  handlers = new Map<string, Handler[]>();
  awareness: Awareness;
  // (sendOnlyOwnPresence swaps it for its own.)
  _awarenessUpdateHandler = (): void => undefined;
  wsconnected = true;
  synced = false;
  ws = new FakeSocket();
  disconnected = false;
  destroyed = false;
  constructor(
    _url: string,
    readonly room: string,
    readonly doc: Y.Doc,
    opts: { awareness?: Awareness } = {},
  ) {
    this.awareness = opts.awareness ?? new Awareness(doc);
    providers.push(this);
  }
  on(event: string, h: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), h]);
  }
  off(event: string, h: Handler) {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((x) => x !== h));
  }
  emit(event: string, arg: unknown) {
    if (event === 'sync') this.synced = arg as boolean;
    for (const h of this.handlers.get(event) ?? []) h(arg);
  }
  connects = 0;
  connect() {
    this.connects++;
  }
  disconnect() {
    this.disconnected = true;
  }
  destroy() {
    this.destroyed = true;
  }
}

vi.mock('y-websocket', () => ({ WebsocketProvider: FakeProvider }));

const { MERGE_REFUSED, UPDATE_REFUSED, layoutsStillSending, useLayoutDoc } = await import('../useLayoutDoc');
const { dropRefusedCopy, markRefusedCopyKept, useRefusedCopies } = await import('../refusedCopies');

function destroyed(doc: Y.Doc): () => boolean {
  let gone = false;
  doc.on('destroy', () => (gone = true));
  return () => gone;
}

function unloadAsks(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

function addLayer(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    doc.getMap('layerData').set(id, new Y.Map());
    doc.getArray<string>('layers').push([id]);
  });
}

describe('switching layouts', () => {
  afterEach(() => {
    providers.length = 0;
    vi.useRealTimers();
    for (const c of useRefusedCopies.getState().copies) dropRefusedCopy(c.key);
  });

  it('gives each layout id its own doc and provider, and closes the one left', () => {
    const { result, rerender } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    act(() => addLayer(a.doc, 'only-in-A'));
    expect(result.current.doc).toBe(a.doc);

    rerender({ id: 'B' });
    const b = providers.at(-1)!;
    expect(b).not.toBe(a);
    expect(b.room).toBe('B');
    expect(b.doc).not.toBe(a.doc);
    expect(b.doc.getArray('layers').toArray()).toEqual([]);
    // A was synced: nothing left to send, so its connection closes now.
    expect(a.destroyed).toBe(true);
    expect(layoutsStillSending()).toEqual([]);
  });

  it('a layout left with offline edits sends them to itself when back online, then closes', () => {
    vi.useFakeTimers();
    const { rerender, unmount } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    // Offline: the edit stays in A's doc until the connection is back.
    a.wsconnected = false;
    act(() => a.emit('sync', false));
    act(() => addLayer(a.doc, 'offline-edit'));

    rerender({ id: 'B' });
    const b = providers.at(-1)!;
    expect(a.destroyed).toBe(false);
    expect(layoutsStillSending()).toEqual(['A']);
    expect(b.doc.getArray('layers').toArray()).toEqual([]);

    // Back online: A's provider resyncs A (its step 2 carries the edit).
    a.wsconnected = true;
    act(() => a.emit('sync', true));
    // (Sent, but not taken yet: the server may still refuse it.)
    act(() => vi.advanceTimersByTime(5000));
    expect(a.destroyed).toBe(false);
    act(() => a.ws.answer());
    expect(a.destroyed).toBe(true);
    expect(layoutsStillSending()).toEqual([]);
    expect(b.doc.getArray('layers').toArray()).toEqual([]);
    unmount();
  });

  it('a left layout whose connection ends for good stops waiting', () => {
    const { rerender, unmount } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    a.wsconnected = false;
    act(() => a.emit('sync', false));
    act(() => addLayer(a.doc, 'offline-edit'));
    rerender({ id: 'B' });
    expect(layoutsStillSending()).toEqual(['A']);
    act(() => a.emit('connection-close', { code: 4404, reason: 'access_revoked' }));
    expect(a.destroyed).toBe(true);
    expect(layoutsStillSending()).toEqual([]);
    unmount();
  });

  it('says plainly when the server refuses a merge, and stops reconnecting', () => {
    const { result } = renderHook(() => useLayoutDoc('C'));
    const p = providers.at(-1)!;
    act(() => p.emit('connection-close', { code: 1008, reason: 'layout_merge_refused' }));
    expect(result.current.loadError?.message).toBe(MERGE_REFUSED);
    expect(p.disconnected).toBe(true);
  });

  it('keeps the refused copy after leaving the editor, and asks before the page closes until it is kept', () => {
    const { unmount } = renderHook(() => useLayoutDoc('C'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    act(() => addLayer(p.doc, 'synced'));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'made-offline'));
    const gone = destroyed(p.doc);
    act(() => p.emit('connection-close', { code: 1008, reason: 'layout_merge_refused' }));
    unmount();
    expect(gone()).toBe(false);
    const [copy] = useRefusedCopies.getState().copies;
    expect(copy?.layoutId).toBe('C');
    expect(copy?.doc.getArray('layers').toArray()).toEqual(['synced', 'made-offline']);
    expect(unloadAsks()).toBe(true);
    // Saved or downloaded: no longer asks; let go: the doc goes.
    markRefusedCopyKept(copy!.key);
    expect(unloadAsks()).toBe(false);
    dropRefusedCopy(copy!.key);
    expect(gone()).toBe(true);
    expect(useRefusedCopies.getState().copies).toEqual([]);
  });

  it('a left layout refused by the server keeps its copy too', () => {
    const { rerender, unmount } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    a.wsconnected = false;
    act(() => a.emit('sync', false));
    act(() => addLayer(a.doc, 'offline-edit'));
    rerender({ id: 'B' });
    const gone = destroyed(a.doc);
    act(() => a.emit('connection-close', { code: 1008, reason: 'layout_merge_refused' }));
    expect(layoutsStillSending()).toEqual([]);
    expect(a.destroyed).toBe(true);
    expect(gone()).toBe(false);
    expect(useRefusedCopies.getState().copies.map((c) => c.layoutId)).toEqual(['A']);
    unmount();
  });

  // Audit 2026-10-20: offline edits were dropped when the connection came
  // back to a sign-in that had ended (or a layout deleted) meanwhile.
  // Full review area 4, Bug 12: signed out while open, the layout stays
  // open (read only), not replaced by "This layout is private".
  it('edits made offline are kept when the person was signed out meanwhile', () => {
    const { result, unmount } = renderHook(() => useLayoutDoc('E'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    act(() => addLayer(p.doc, 'synced'));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'made-offline'));
    const gone = destroyed(p.doc);
    act(() => p.emit('connection-close', { code: 1008, reason: 'unauthorized' }));
    expect(result.current.loadError).toBeNull();
    expect(result.current.signedOut).toBe(true);
    expect(result.current.doc).toBe(p.doc);
    expect(p.disconnected).toBe(true);
    // Left before signing in again: the edits are kept as a copy.
    unmount();
    expect(gone()).toBe(false);
    const [copy] = useRefusedCopies.getState().copies;
    expect(copy?.why).toBe('signed_out');
    expect(copy?.doc.getArray('layers').toArray()).toEqual(['synced', 'made-offline']);
    expect(unloadAsks()).toBe(true);
  });

  it('signed in again, the same layout reconnects and sends what was kept', () => {
    const { result } = renderHook(() => useLayoutDoc('G'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'made-offline'));
    act(() => p.emit('connection-close', { code: 1008, reason: 'session_revoked' }));
    expect(result.current.signedOut).toBe(true);
    const connects = p.connects;
    act(() => result.current.reconnect?.());
    expect(result.current.signedOut).toBe(false);
    expect(p.connects).toBe(connects + 1);
    expect(result.current.doc?.getArray('layers').toArray()).toContain('made-offline');
    expect(useRefusedCopies.getState().copies).toEqual([]);
  });

  it('signed out before the layout opened says to sign in', () => {
    const { result } = renderHook(() => useLayoutDoc('H'));
    const p = providers.at(-1)!;
    act(() => p.emit('connection-close', { code: 1008, reason: 'unauthorized' }));
    expect(result.current.loadError).not.toBeNull();
    expect(result.current.signedOut).toBe(false);
  });

  it('signed out with nothing unsent keeps no copy', () => {
    const { unmount } = renderHook(() => useLayoutDoc('F'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    act(() => addLayer(p.doc, 'synced'));
    act(() => p.emit('connection-close', { code: 1008, reason: 'unauthorized' }));
    unmount();
    expect(useRefusedCopies.getState().copies).toEqual([]);
  });

  it('a left layout deleted before its offline edits got there keeps them', () => {
    const { rerender, unmount } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    a.wsconnected = false;
    act(() => a.emit('sync', false));
    act(() => addLayer(a.doc, 'offline-edit'));
    rerender({ id: 'B' });
    act(() => a.emit('connection-close', { code: 4404, reason: 'not_found' }));
    expect(layoutsStillSending()).toEqual([]);
    const [copy] = useRefusedCopies.getState().copies;
    expect(copy?.why).toBe('gone');
    expect(copy?.doc.getArray('layers').toArray()).toEqual(['offline-edit']);
    unmount();
  });

  it('says plainly when the server cannot read a change, and keeps the copy', () => {
    const { result, unmount } = renderHook(() => useLayoutDoc('E'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    act(() => addLayer(p.doc, 'unreadable-edit'));
    const gone = destroyed(p.doc);
    act(() => p.emit('connection-close', { code: 1008, reason: 'unreadable_update' }));
    expect(result.current.loadError?.message).toBe(UPDATE_REFUSED);
    expect(p.disconnected).toBe(true);
    unmount();
    expect(gone()).toBe(false);
    const copy = useRefusedCopies.getState().copies.find((c) => c.layoutId === 'E');
    expect(copy?.why).toBe('unreadable');
    expect(copy?.doc.getArray('layers').toArray()).toEqual(['unreadable-edit']);
    dropRefusedCopy(copy!.key);
  });

  it('offline changes a session started meanwhile doesn’t allow: says so, and keeps the copy', () => {
    const { result, unmount } = renderHook(() => useLayoutDoc('F'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'offline-edit'));
    act(() => p.emit('connection-close', { code: 1008, reason: 'ops_refused' }));
    expect(result.current.loadError?.message).toMatch(/An operating session doesn't allow the changes/);
    unmount();
    const copy = useRefusedCopies.getState().copies.find((c) => c.layoutId === 'F');
    expect(copy?.why).toBe('session');
    expect(copy?.doc.getArray('layers').toArray()).toEqual(['offline-edit']);
    dropRefusedCopy(copy!.key);
  });

  // The server's copy comes back first ('sync'), and only then does it read
  // the edits made offline and refuse them: the page loaded the layout
  // again, and they were gone.
  it('offline changes a session refuses after the connection is back in step are kept too', () => {
    const { result, unmount } = renderHook(() => useLayoutDoc('F'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'offline-edit'));
    p.wsconnected = true;
    act(() => p.emit('sync', true));
    act(() => p.emit('connection-close', { code: 1008, reason: 'ops_refused' }));
    expect(result.current.loadError?.message).toMatch(/An operating session doesn't allow the changes/);
    unmount();
    expect(useRefusedCopies.getState().copies).toMatchObject([{ layoutId: 'F', why: 'session' }]);
    expect(useRefusedCopies.getState().copies[0]!.doc.getArray('layers').toArray()).toEqual(['offline-edit']);
  });

  it('a layout left just after the connection came back keeps what the server then refuses', () => {
    const { rerender, unmount } = renderHook(({ id }) => useLayoutDoc(id), { initialProps: { id: 'A' } });
    const a = providers.at(-1)!;
    act(() => a.emit('sync', true));
    a.wsconnected = false;
    act(() => a.emit('sync', false));
    act(() => addLayer(a.doc, 'offline-edit'));
    a.wsconnected = true;
    act(() => a.emit('sync', true));
    rerender({ id: 'B' });
    expect(layoutsStillSending()).toEqual(['A']);
    act(() => a.emit('connection-close', { code: 1008, reason: 'ops_refused' }));
    expect(layoutsStillSending()).toEqual([]);
    expect(useRefusedCopies.getState().copies).toMatchObject([{ layoutId: 'A', why: 'session' }]);
    unmount();
  });

  it('once the server has taken them, nothing is unsent any more', () => {
    const { unmount } = renderHook(() => useLayoutDoc('F'));
    const p = providers.at(-1)!;
    act(() => p.emit('sync', true));
    p.wsconnected = false;
    act(() => p.emit('sync', false));
    act(() => addLayer(p.doc, 'offline-edit'));
    p.wsconnected = true;
    act(() => p.emit('sync', true));
    // It asks with a sync step 1 holding this page's state, as y-protocols writes one.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 0);
    syncProtocol.writeSyncStep1(enc, p.doc);
    expect([...p.ws.sent.at(-1)!]).toEqual([...encoding.toUint8Array(enc)]);
    act(() => p.ws.answer());
    act(() => p.emit('connection-close', { code: 4404, reason: 'access_revoked' }));
    unmount();
    expect(useRefusedCopies.getState().copies).toEqual([]);
    expect(p.destroyed).toBe(true);
  });

  it('a refusal before the layout arrived has nothing to keep', () => {
    const { unmount } = renderHook(() => useLayoutDoc('D'));
    const p = providers.at(-1)!;
    act(() => p.emit('connection-close', { code: 1008, reason: 'layout_merge_refused' }));
    unmount();
    expect(useRefusedCopies.getState().copies).toEqual([]);
    expect(unloadAsks()).toBe(false);
  });
});
