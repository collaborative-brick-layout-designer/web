// Operating sessions in the editor (Live Ops design 4): making one, its
// crew, start, pause and end (leaving the cars, or putting every car back),
// jobs sent out and done, the log written by whoever moved, and a car or
// switch outside your role's reach left as it was with the reason; the
// Session tab's words.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Y from 'yjs';
import networkFile from '../../../../../fixtures/contracts/route-search.json?raw';
import { ensureRecordMaps, OPS_JOBS_KEY, OPS_LOG_KEY, OPS_SESSIONS_KEY, readRecordsFromDoc, readSwitchStatesFromDoc, TRAINS_KEY, writeRecord } from '@cld/ydoc';
import { asStock, replayLog, startDrag, TrackNetwork } from '@cld/parts-catalog/browser';
import { putCarsOnTrack, readStanding, writeCutChange } from '../cuts';
import { setSwitch } from '../mutations';
import { outOfReach } from '../render/CarDragLayer';
import { bannerText, crewMember, deleteSession, endSession, newSession, nextSession, nextSessionNumber, pauseSession, readSessionState, setJobStatus, setSession, startSession, useLiveSessionState } from '../sessions';
import { installRowFocus } from '../../ui/rowFocus';
import { saveStock } from '../trains';
import { LOCAL_ORIGIN } from '../useLayoutDoc';
import { OpsSessionTab } from '../OpsSessionTab';
import { readOps, type OpsView } from '../ops';
import { api } from '../../api';
import { CarBar } from '../CarBar';
import { useEditorStore } from '../editorStore';
import { createUndoManager, undoAndPick, useUndoManager } from '../useUndoManager';

afterEach(cleanup);

const net0 = JSON.parse(networkFile) as { parts: Record<string, never>; bricks: { id: string; part: string; points: number[][]; connexions: never }[] };
const net = new TrackNetwork(net0.bricks.map((b) => ({ id: b.id, partKey: b.part, conns: net0.parts[b.part]!, points: b.points.flat(), orientation: 0, connexions: b.connexions })));
const car = (id: string) => asStock({ id, number: id.toUpperCase(), length: 12, trucks: [{ at: 3 }, { at: -3 }] });
const at = (brick: string, s: number) => ({ brick, from: 0, to: 1, s, facing: 'to' as const });

function layout(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap('meta').set('version', 5);
  ensureRecordMaps(doc);
  for (const id of ['a', 'b']) saveStock(doc, car(id));
  putCarsOnTrack(doc, net, {}, ['a', 'b'], at('M', 30));
  doc.transact(() => {
    writeRecord(doc, 'places', { id: 'pl-1', name: 'Mill', kind: 'industry', spots: [{ id: 's', name: 'Dock', track: { brick: 'M', from: 0, to: 1 } }], accepts: [], ships: [], tags: [], notes: '' });
    writeRecord(doc, OPS_JOBS_KEY, { id: 'j1', name: 'Mill Turn', kind: 'turn', train: '', order: 1, stop_a: { place: 'pl-1', at: 1 } });
  });
  return doc;
}
const sessionOf = (doc: Y.Doc, id?: string) => readRecordsFromDoc(doc, OPS_SESSIONS_KEY).find((s) => !id || s.id === id)!;

describe('a session, from setting up to the next one', () => {
  it('starts with you as its host and the cars as they stood; pauses; ends leaving the cars, or putting them back', () => {
    for (const back of [false, true]) {
      const doc = layout();
      const id = newSession(doc, null, Date.UTC(2026, 10, 22, 12));
      expect(sessionOf(doc)).toMatchObject({ status: 'setup', name: 'Session 1 — Nov 22', crew: [] });
      setSession(doc, id, { crew: [crewMember('vic', 'Vic', 'crew')] });
      expect(startSession(doc, id, 'alice', 'lay-1')).toBeNull();
      expect(sessionOf(doc, id)).toMatchObject({ status: 'running', host: 'alice', layout: 'lay-1' });
      const was = readStanding(doc).trains.map((t) => [t.id, t.position]);
      // A second session can't start while one runs.
      const other = newSession(doc);
      expect(startSession(doc, other, 'alice', 'lay-1')).toMatch(/running already/);
      // The host moves the cars.
      const st = readSessionState(doc, 'alice', 'lay-1', false);
      expect(st.reach.role).toBe('host');
      expect(bannerText(st)).toBe('Session 1 — Nov 22 running · you’re the Host');
      const { trains, stock } = readStanding(doc);
      const drag = startDrag(net, trains, stock, {}, trains[0]!.id, 0, 'new')!;
      const m = drag.to({ x: 10, y: 0 })!;
      writeCutChange(doc, m.change, 5, { reach: st.reach, id, userId: 'alice' });
      expect(readRecordsFromDoc(doc, OPS_LOG_KEY).filter((e) => e.kind === 'move').every((e) => e.by === 'alice' && e.session === id)).toBe(true);
      pauseSession(doc, id, 'alice');
      expect(readSessionState(doc, 'alice', 'lay-1', false).locked).toBe(false);
      endSession(doc, id, 'alice', back);
      expect(sessionOf(doc, id).status).toBe('ended');
      const now = readStanding(doc).trains.filter((t) => t.units.length > 0).map((t) => [t.id, t.position]);
      if (back) expect(now).toEqual(was);
      else expect(now).not.toEqual(was);
      // The next session: the same crew, the cars where this one left them.
      const next = nextSession(doc, readSessionState(doc, 'alice', 'lay-1', false).past[0]!);
      expect(readRecordsFromDoc(doc, OPS_SESSIONS_KEY).find((s) => s.id === next)).toMatchObject({ status: 'setup', crew: [{ userId: 'vic', role: 'crew' }] });
    }
  });

  it('a job sent out and done is logged; a crew reaches its stops only once the job is out', () => {
    const doc = layout();
    const id = newSession(doc);
    setSession(doc, id, { crew: [{ ...crewMember('vic', 'Vic', 'crew'), job: 'j1' }] });
    startSession(doc, id, 'alice', 'lay-1');
    expect(readSessionState(doc, 'vic', 'lay-1', false).reach.why).toMatch(/isn’t out yet/);
    setJobStatus(doc, 'j1', 'out', id, 'alice');
    const vic = readSessionState(doc, 'vic', 'lay-1', false);
    expect([...vic.reach.bricks]).toEqual(['M']);
    expect(readRecordsFromDoc(doc, OPS_LOG_KEY).filter((e) => e.kind === 'job')).toMatchObject([{ what: 'j1', to: 'out', by: 'alice' }]);
  });
});

describe('outside your role’s reach', () => {
  it('a switch elsewhere isn’t flipped, and says why; one in reach is, logged, without tidying other keys', () => {
    const doc = layout();
    doc.transact(() => (doc.getMap('meta').get('switchStates') as Y.Map<number>).set('GONE/0', 1));
    const id = newSession(doc);
    setSession(doc, id, { crew: [{ ...crewMember('vic', 'Vic', 'crew'), job: 'j1' }] });
    startSession(doc, id, 'alice', 'lay-1');
    setJobStatus(doc, 'j1', 'out', id, 'alice');
    const reach = readSessionState(doc, 'vic', 'lay-1', false).reach;
    expect(setSwitch(doc, 'OTHER/0', 1, { reach, id, userId: 'vic' })).toMatch(/dispatcher sets the main line/);
    expect(readSwitchStatesFromDoc(doc)['OTHER/0']).toBeUndefined();
    expect(setSwitch(doc, 'M/0', 1, { reach, id, userId: 'vic' })).toBe('');
    expect(readSwitchStatesFromDoc(doc)).toEqual({ 'GONE/0': 1, 'M/0': 1 });
    expect(readRecordsFromDoc(doc, OPS_LOG_KEY).filter((e) => e.kind === 'switch')).toMatchObject([{ what: 'M/0', by: 'vic' }]);
  });

  it('a car standing elsewhere, or put elsewhere, is a move outside the reach', () => {
    const doc = layout();
    const id = newSession(doc);
    setSession(doc, id, { crew: [{ ...crewMember('yan', 'Yan', 'yardmaster'), places: ['pl-other'] }] });
    startSession(doc, id, 'alice', 'lay-1');
    const reach = readSessionState(doc, 'yan', 'lay-1', false).reach;
    const { trains, stock } = readStanding(doc);
    const m = startDrag(net, trains, stock, {}, trains[0]!.id, 0, 'new')!.to({ x: 10, y: 0 })!;
    expect(outOfReach(reach, m, trains)).toMatch(/nothing to move/);
    expect(outOfReach(readSessionState(doc, 'alice', 'lay-1', false).reach, m, trains)).toBe('');
    void TRAINS_KEY;
  });
});

describe('the Session tab', () => {
  const view = { places: [{ id: 'pl-1', name: 'Mill', place: { kind: 'industry' } }], jobs: [{ id: 'j1', name: 'Mill Turn', stops: [], status: 'out' }], trains: [] } as unknown as OpsView;
  const tab = (doc: Y.Doc, user: string, canEdit: boolean) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OpsSessionTab doc={doc} view={view} state={readSessionState(doc, user, 'lay-1', false)} canEdit={canEdit} userId={user} layoutId="lay-1" touch={false} />
      </QueryClientProvider>,
    );

  it('offers the first session to an editor, and says who sets them up to a viewer', () => {
    const doc = layout();
    tab(doc, 'vic', false);
    expect(screen.getByText(/owner or an editor sets up sessions/)).toBeTruthy();
    tab(doc, 'alice', true).unmount();
    const r = tab(doc, 'alice', true);
    expect(r.getByTestId('ops-session-new').textContent).toBe('Start your first session');
    fireEvent.click(r.getByTestId('ops-session-new'));
    expect(sessionOf(doc).status).toBe('setup');
  });

  it('with past sessions listed, the button isn’t for a first one', () => {
    const doc = layout();
    const id = newSession(doc);
    startSession(doc, id, 'alice', 'lay-1');
    endSession(doc, id, 'alice', false);
    const r = tab(doc, 'alice', true);
    expect(r.getByRole('list', { name: 'Past sessions' })).toBeTruthy();
    expect(r.getByTestId('ops-session-new').textContent).toBe('New session');
  });

  it('a club’s members can be crew of the club’s layout, beside the people it is shared with', async () => {
    const doc = layout();
    newSession(doc);
    vi.spyOn(api.collaborators, 'list').mockResolvedValue({ collaborators: [{ userId: 'vic', displayName: 'Vic' }], invites: [] } as never);
    vi.spyOn(api.orgs, 'members').mockResolvedValue({ members: [{ userId: 'mel', displayName: 'Mel' }, { userId: 'vic', displayName: 'Vic' }], invites: [] } as never);
    const r = render(
      <QueryClientProvider client={new QueryClient()}>
        <OpsSessionTab doc={doc} view={view} state={readSessionState(doc, 'alice', 'lay-1', false)} canEdit userId="alice" layoutId="lay-1" clubSlug="train-club" touch={false} />
      </QueryClientProvider>,
    );
    await r.findByRole('option', { name: 'Mel' });
    await r.findByRole('option', { name: 'Vic' });
    fireEvent.change(r.getByTestId('ops-crew-pick'), { target: { value: 'mel' } });
    fireEvent.click(r.getByTestId('ops-crew-add'));
    expect(sessionOf(doc).crew).toMatchObject([{ userId: 'mel', name: 'Mel', role: 'crew' }]);
    vi.restoreAllMocks();
  });

  it('a running session: the host pauses and ends it with a choice; the dispatcher’s board', () => {
    const doc = layout();
    const id = newSession(doc);
    startSession(doc, id, 'alice', 'lay-1');
    const r = tab(doc, 'alice', true);
    expect(r.getByTestId('ops-session-status').textContent).toMatch(/running · you’re the Host/);
    fireEvent.click(r.getByTestId('ops-session-end'));
    expect(r.getByTestId('ops-end-dialog').textContent).toMatch(/Put every car back/);
    fireEvent.click(r.getByTestId('ops-end-leave'));
    expect(sessionOf(doc).status).toBe('ended');
  });
});

describe('Undo while a session runs', () => {
  afterEach(() => useEditorStore.setState({ opsSession: null }));
  const logOf = (doc: Y.Doc, kind: string) => readRecordsFromDoc(doc, OPS_LOG_KEY).filter((e) => e.kind === kind);
  /** The session as the editor holds it, for this person. */
  const hold = (doc: Y.Doc, id: string, userId: string) => {
    const session = { reach: readSessionState(doc, userId, 'lay-1', false).reach, id, userId, name: 'Session 1', clock: null };
    act(() => useEditorStore.getState().setOpsSession(session));
    return session;
  };
  const moveFirst = (doc: Y.Doc, session: Parameters<typeof writeCutChange>[3]) => {
    const { trains, stock } = readStanding(doc);
    writeCutChange(doc, startDrag(net, trains, stock, {}, trains[0]!.id, 0, 'new')!.to({ x: 10, y: 0 })!.change, Date.now(), session);
  };

  it('puts the cars back and leaves the log as it was, with the move back added', () => {
    const doc = layout();
    const id = newSession(doc);
    startSession(doc, id, 'alice', 'lay-1');
    const session = hold(doc, id, 'alice');
    const um = createUndoManager(doc);
    const was = readStanding(doc).trains.filter((t) => t.units.length > 0).map((t) => [t.id, t.position]);
    moveFirst(doc, session);
    const entries = readRecordsFromDoc(doc, OPS_LOG_KEY);
    expect(entries.length).toBeGreaterThan(0);
    undoAndPick(doc, um, 'undo');
    expect(readStanding(doc).trains.filter((t) => t.units.length > 0).map((t) => [t.id, t.position])).toEqual(was);
    // Each entry that was there still is, unchanged (the server refuses anything else).
    const now = new Map(readRecordsFromDoc(doc, OPS_LOG_KEY).map((e) => [e.id, e]));
    for (const e of entries) expect(now.get(e.id)).toEqual(e);
    expect(replayLog(readSessionState(doc, 'alice', 'lay-1', false).running!.start!, readSessionState(doc, 'alice', 'lay-1', false).log, id)[was[0]![0] as string]).toEqual(was[0]![1]);
    // A switch too, there and back.
    setSwitch(doc, 'M/0', 1, session);
    undoAndPick(doc, um, 'undo');
    expect(readSwitchStatesFromDoc(doc)).toEqual({});
    expect(logOf(doc, 'switch').map((e) => e.to)).toEqual(expect.arrayContaining([1, null]));
    expect(logOf(doc, 'switch')).toHaveLength(2);
  });

  it('never reaches back to before the session (the track is locked); that work can be undone again once it is over', () => {
    const doc = layout();
    const { result } = renderHook(() => useUndoManager(doc));
    act(() => doc.transact(() => doc.getMap('meta').set('author', 'Ada'), LOCAL_ORIGIN));
    // (Edits within a moment are one step.)
    act(() => result.current.manager!.stopCapturing());
    let id = '';
    act(() => void (id = newSession(doc)));
    act(() => void startSession(doc, id, 'alice', 'lay-1'));
    const session = hold(doc, id, 'alice');
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.undo());
    expect(sessionOf(doc, id).status).toBe('running');
    act(() => moveFirst(doc, session));
    expect(result.current.canUndo).toBe(true);
    act(() => endSession(doc, id, 'alice', false));
    act(() => useEditorStore.getState().setOpsSession(null));
    // The move, then what was done before the session; never the session itself.
    act(() => result.current.undo());
    expect(doc.getMap('meta').get('author')).toBe('Ada');
    act(() => result.current.undo());
    expect(doc.getMap('meta').get('author')).toBeUndefined();
    expect(sessionOf(doc, id).status).toBe('ended');
  });
});

describe('a session after the last one', () => {
  const board = (doc: Y.Doc) => {
    const jobs = readOps(doc).jobs;
    const view = { places: [], jobs, trains: [] } as unknown as OpsView;
    return (
      <QueryClientProvider client={new QueryClient()}>
        <OpsSessionTab doc={doc} view={view} state={readSessionState(doc, 'alice', 'lay-1', false)} canEdit userId="alice" layoutId="lay-1" touch={false} />
      </QueryClientProvider>
    );
  };

  it('starts with every job waiting, and a job marked done by mistake goes out again', () => {
    const doc = layout();
    const first = newSession(doc);
    startSession(doc, first, 'alice', 'lay-1');
    setJobStatus(doc, 'j1', 'out', first, 'alice');
    setJobStatus(doc, 'j1', 'done', first, 'alice');
    endSession(doc, first, 'alice', false);
    startSession(doc, nextSession(doc, readSessionState(doc, 'alice', 'lay-1', false).past[0]!), 'alice', 'lay-1');
    const r = render(board(doc));
    expect(r.getByTestId('ops-board-status').textContent).toBe('Waiting');
    for (const [press, then] of [['Send out', 'Out'], ['Done', 'Done'], ['Send out again', 'Out']] as const) {
      const b = r.getByRole('button', { name: press });
      b.focus();
      fireEvent.click(b);
      r.rerender(board(doc));
      expect(r.getByTestId('ops-board-status').textContent).toBe(then);
      // The keyboard stays on the job's button.
      expect(document.activeElement).toBe(b);
    }
  });

  it('doesn’t ask to end the next session because the last one was ended meanwhile by someone else', () => {
    const doc = layout();
    const first = newSession(doc);
    startSession(doc, first, 'alice', 'lay-1');
    const r = render(board(doc));
    fireEvent.click(r.getByTestId('ops-session-end'));
    expect(r.getByTestId('ops-end-dialog')).toBeTruthy();
    endSession(doc, first, 'owner', false);
    r.rerender(board(doc));
    newSession(doc);
    r.rerender(board(doc));
    expect(r.getByTestId('ops-session')).toBeTruthy();
    expect(r.queryByTestId('ops-end-dialog')).toBeNull();
  });
});

describe('a car’s bar in a session', () => {
  afterEach(() => useEditorStore.setState({ opsSession: null, pickedCar: null }));
  it('a dispatcher isn’t offered its load (the server refuses it from one who only views the layout)', () => {
    const doc = layout();
    const id = newSession(doc);
    setSession(doc, id, { crew: [crewMember('dan', 'Dan', 'dispatcher')] });
    startSession(doc, id, 'alice', 'lay-1');
    const { trains, stock } = readStanding(doc);
    const bar = (userId: string) => {
      useEditorStore.setState({ pickedCar: 'a', opsSession: { reach: readSessionState(doc, userId, 'lay-1', false).reach, id, userId, name: 'S', clock: null } });
      const r = render(<CarBar doc={doc} net={net} trains={trains} stock={stock} states={{}} groups={[]} />);
      const offered = r.queryByTestId('car-load-loaded') !== null;
      r.unmount();
      return offered;
    };
    expect(bar('alice')).toBe(true);
    expect(bar('dan')).toBe(false);
  });
});

describe('deleting a past session', () => {
  const sessionIds = (doc: Y.Doc) => readRecordsFromDoc(doc, OPS_SESSIONS_KEY).map((x) => x.id);
  const logIds = (doc: Y.Doc) => readRecordsFromDoc(doc, OPS_LOG_KEY).map((e) => e.id);
  const entry = (id: string, session: string, kind = 'move') => ({ id, session, at: 1, by: 'alice', kind, what: 'x', from: null, to: null, note: '' });
  /** Sessions that ended, `moves` moves in each one's log. */
  function withPast(moves: Record<string, number>, doc = layout()): Y.Doc {
    doc.transact(() => {
      Object.entries(moves).forEach(([id, n], i) => {
        writeRecord(doc, OPS_SESSIONS_KEY, { id, name: `Session ${i + 1} — Nov 2${i}`, status: 'ended', host: 'alice', crew: [], layout: 'lay-1', startedAt: i + 1, endedAt: i + 2 });
        for (let k = 0; k < n; k++) writeRecord(doc, OPS_LOG_KEY, entry(`log-${id}-${k}`, id));
      });
    });
    return doc;
  }
  /** Two copies of one layout; `sync` brings them together. */
  function two(from: Y.Doc) {
    const other = new Y.Doc();
    const sync = () => {
      Y.applyUpdate(other, Y.encodeStateAsUpdate(from, Y.encodeStateVector(other)));
      Y.applyUpdate(from, Y.encodeStateAsUpdate(other, Y.encodeStateVector(from)));
    };
    sync();
    return { other, sync };
  }

  it('takes the session and all of its log in one change, and nothing else', () => {
    const doc = withPast({ s1: 3, s2: 2 });
    const rest = () => JSON.stringify([TRAINS_KEY, 'rollingStock', OPS_JOBS_KEY, 'places'].map((k) => (doc.getMap('meta').get(k) as Y.Map<unknown>).toJSON()));
    const before = rest();
    let updates = 0;
    doc.on('update', () => updates++);
    expect(deleteSession(doc, 's1')).toBeNull();
    expect(updates).toBe(1);
    expect(sessionIds(doc)).toEqual(['s2']);
    expect(logIds(doc)).toEqual(['log-s2-0', 'log-s2-1']);
    expect(rest()).toBe(before);
  });

  it('is no undo step, and leaves the steps around it as they are', () => {
    const doc = withPast({ s1: 1 });
    const manager = createUndoManager(doc);
    const author = (v: string) => doc.transact(() => doc.getMap('meta').set('author', v), LOCAL_ORIGIN);
    author('Ada');
    manager.stopCapturing();
    author('Ben');
    manager.undo();
    expect([manager.undoStack.length, manager.redoStack.length]).toEqual([1, 1]);
    deleteSession(doc, 's1');
    expect([manager.undoStack.length, manager.redoStack.length]).toEqual([1, 1]);
    manager.redo();
    expect(doc.getMap('meta').get('author')).toBe('Ben');
    manager.undo();
    manager.undo();
    expect(doc.getMap('meta').get('author')).toBeUndefined();
    expect(sessionIds(doc)).toEqual([]);
    expect(logIds(doc)).toEqual([]);
  });

  it('not while a session runs or is paused, and never one that isn’t over', () => {
    const doc = withPast({ s1: 1 });
    const id = newSession(doc);
    expect(deleteSession(doc, id)).toMatch(/has ended/);
    startSession(doc, id, 'alice', 'lay-1');
    expect(deleteSession(doc, 's1')).toMatch(/running or paused/);
    pauseSession(doc, id, 'alice');
    expect(deleteSession(doc, 's1')).toMatch(/running or paused/);
    expect(deleteSession(doc, id)).toMatch(/running or paused/);
    expect(sessionIds(doc)).toHaveLength(2);
  });

  it('log entries of a session that is gone aren’t shown or counted, and go with the next one deleted', () => {
    const doc = withPast({ s1: 1, s2: 1 });
    doc.transact(() => writeRecord(doc, OPS_LOG_KEY, entry('log-stray', 'long-gone')));
    expect(readSessionState(doc, 'alice', 'lay-1', false).log.map((e) => e.id)).toEqual(['log-s1-0', 'log-s2-0']);
    deleteSession(doc, 's1');
    expect(logIds(doc)).toEqual(['log-s2-0']);
  });

  it('two people deleting the same one, and one deleting while the other starts the next, both come out right', () => {
    const doc = withPast({ s1: 2, s2: 1 });
    const { other, sync } = two(doc);
    deleteSession(doc, 's1');
    deleteSession(other, 's1');
    sync();
    for (const d of [doc, other]) expect([sessionIds(d), logIds(d)]).toEqual([['s2'], ['log-s2-0']]);
    // Offline, with a copy that still has it.
    const next = nextSession(other, readSessionState(other, 'ben', 'lay-1', false).past[0]!);
    startSession(other, next, 'ben', 'lay-1');
    deleteSession(doc, 's2');
    sync();
    for (const d of [doc, other]) {
      expect(sessionIds(d)).toEqual([next]);
      expect(readSessionState(d, 'ben', 'lay-1', false).running?.id).toBe(next);
      expect(logIds(d)).toEqual([]);
    }
    // Gone already: nothing to do, and nothing to say.
    expect(deleteSession(withPast({ s9: 1 }), 's1')).toBeNull();
  });

  it('a full log says what to do, and lets the next session start once one is deleted', () => {
    const doc = withPast({ s1: 12_000, s2: 8000 });
    const id = newSession(doc);
    expect(startSession(doc, id, 'alice', 'lay-1')).toMatch(/Delete a past session, under Past sessions/);
    const sv = Y.encodeStateVector(doc);
    // The work, not the time it takes: the log is read once, not once per
    // entry, and each entry is taken out once, in one change.
    const reads = vi.spyOn(Y.Map.prototype, 'entries');
    const deletes = vi.spyOn(Y.Map.prototype, 'delete');
    let updates = 0;
    doc.on('update', () => updates++);
    expect(deleteSession(doc, 's1')).toBeNull();
    expect([reads.mock.calls.length <= 4, deletes.mock.calls.length, updates]).toEqual([true, 12_001, 1]);
    reads.mockRestore();
    deletes.mockRestore();
    // One small message, whatever its size.
    expect(Y.encodeStateAsUpdate(doc, sv).length).toBeLessThan(1000);
    expect(startSession(doc, id, 'alice', 'lay-1')).toBeNull();
    expect(sessionOf(doc, id).status).toBe('running');
  }, 60_000);

  it('the next session gets a number of its own', () => {
    expect(nextSessionNumber([])).toBe(1);
    expect(nextSessionNumber([{ name: 'Session 3 — Nov 22' }])).toBe(4);
    expect(nextSessionNumber([{ name: 'Fall show 2026' }, { name: 'Sitzung 1 — 2. Nov' }])).toBe(3);
  });

  function Tab({ doc, canEdit = true }: { doc: Y.Doc; canEdit?: boolean }) {
    const state = useLiveSessionState(doc, 'alice', 'lay-1', false)!;
    return <OpsSessionTab doc={doc} view={{ places: [], jobs: [], trains: [] } as unknown as OpsView} state={state} canEdit={canEdit} userId="alice" layoutId="lay-1" touch={false} />;
  }
  const show = (doc: Y.Doc, canEdit = true) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Tab doc={doc} canEdit={canEdit} />
      </QueryClientProvider>,
    );
  const answer = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
  };

  it('the button asks first, then the row goes and the keyboard moves on', async () => {
    const stop = installRowFocus();
    try {
      const doc = withPast({ s1: 1, s2: 12, s3: 0 });
      show(doc);
      const press = (name: RegExp) => {
        const b = screen.getByRole('button', { name });
        b.focus();
        fireEvent.click(b);
      };
      press(/^Delete Session 2/);
      const box = await screen.findByTestId('confirm-dialog');
      expect(box.textContent).toContain('Delete “Session 2 — Nov 21”?');
      expect(box.textContent).toContain('The session and its log (12 moves) go away for everyone on this layout.');
      expect(box.textContent).toContain('The cars, jobs and waybills stay where they are.');
      expect(box.textContent).toContain('This can’t be undone.');
      await answer('Cancel');
      expect(sessionIds(doc)).toHaveLength(3);
      press(/^Delete Session 2/);
      await answer('Delete');
      await waitFor(() => expect(document.activeElement?.textContent).toBe('Session 1 — Nov 20 · 1 move'));
      expect(sessionIds(doc)).toEqual(['s1', 's3']);
      for (const n of [3, 1]) {
        press(new RegExp(`^Delete Session ${n}`));
        await answer('Delete');
      }
      expect(screen.queryByText('Past sessions')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ops-session-new')));
    } finally {
      stop();
    }
  });

  it('someone else deletes the one you’re looking at, or being asked about', async () => {
    const doc = withPast({ s1: 1, s2: 1 });
    const { other, sync } = two(doc);
    show(doc);
    fireEvent.click(screen.getByRole('button', { name: /^Session 2/ }));
    expect(screen.getByRole('list', { name: /Session 2.*log/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Delete Session 2/ }));
    await screen.findByTestId('confirm-dialog');
    deleteSession(other, 's2');
    act(sync);
    expect(screen.queryByRole('list', { name: /Session 2.*log/ })).toBeNull();
    await answer('Delete');
    expect(sessionIds(doc)).toEqual(['s1']);
  });

  it('a session started while you were being asked stays, and so does the past one', async () => {
    const doc = withPast({ s1: 1 });
    show(doc);
    fireEvent.click(screen.getByRole('button', { name: /^Delete Session 1/ }));
    await screen.findByTestId('confirm-dialog');
    act(() => void startSession(doc, newSession(doc), 'ben', 'lay-1'));
    await answer('Delete');
    expect(sessionIds(doc)).toHaveLength(2);
    expect(screen.queryByTestId('ops-session-delete')).toBeNull();
  });

  it('is offered to people who can edit, and only between sessions', () => {
    const doc = withPast({ s1: 1 });
    show(doc, false);
    expect(screen.queryByTestId('ops-session-delete')).toBeNull();
    cleanup();
    show(doc);
    expect(screen.getAllByTestId('ops-session-delete')).toHaveLength(1);
    let id = '';
    act(() => void (id = newSession(doc)));
    expect(screen.getAllByTestId('ops-session-delete')).toHaveLength(1);
    act(() => void startSession(doc, id, 'alice', 'lay-1'));
    expect(screen.queryByTestId('ops-session-delete')).toBeNull();
    act(() => pauseSession(doc, id, 'alice'));
    expect(screen.queryByTestId('ops-session-delete')).toBeNull();
  });

  it('with a full log the past sessions are right under the reason, and deleting one clears it', async () => {
    const doc = withPast({ s1: 1, s2: 19_999 });
    newSession(doc);
    show(doc);
    const full = screen.getByTestId('ops-log-full');
    expect(full.textContent).toContain('Delete a past session');
    const crew = screen.getByRole('list', { name: 'Crew' });
    const past = screen.getByRole('list', { name: 'Past sessions' });
    expect(past.compareDocumentPosition(crew) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Delete Session 1/ }));
    await answer('Delete');
    expect(screen.queryByTestId('ops-log-full')).toBeNull();
    fireEvent.click(screen.getByTestId('ops-session-start'));
    expect(readSessionState(doc, 'alice', 'lay-1', false).running).toBeTruthy();
  });
});
