// Per-user undo/redo via Y.UndoManager.
//
// Y.UndoManager scopes by `trackedOrigins`: only transactions whose origin
// matches an entry in the set are reversible. Phase 4 (realtime collab)
// will swap LOCAL_ORIGIN for the y-websocket clientID so each user only
// undoes their OWN edits, not their collaborators'. For Phase 3 (single
// user), LOCAL_ORIGIN is enough — every mutation goes through that origin.
//
// Scope: `layerData` (every brick/text/area/ruler edit), the `layers`
// order array (add/delete/reorder layer — without it, undoing deleteLayer
// restored the layer's data but not its id in the order, leaving an
// invisible layer) and `meta` (general info, background color, and the
// sidecar cache: venue, anchored labels, modules, background image) and
// `sidecarItems` (each module and anchored label under its own key, which
// is what readers use once two people's changes are merged: undoing only
// meta.cache left a label someone else's edit had merged in, see
// @cld/ydoc readSidecarCache).
// Connectivity write-backs use their own untracked origin, and remote
// updates carry the provider as origin, so neither lands on the stack.

import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { LOCAL_ORIGIN } from './useLayoutDoc';
import { useEditorStore } from './editorStore';
import { isEditableTarget } from './keyboardGuard';
import { brickIdsInDoc } from './mixedSelection';
import type { PartLookup } from '@cld/modules';
import { keepTrainFields, trainFields } from './cuts';
import { finishShared, sharedBefore } from './sharedSettle';
import { logUndone } from './sessions';
import { OPS_SESSIONS_KEY } from '@cld/ydoc';

export interface UndoState {
  manager: Y.UndoManager | null;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}

/** Build the editor's UndoManager for `doc` (scope + origins above). */
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager(
    [doc.getMap('layerData'), doc.getArray('layers'), doc.getMap('meta'), doc.getMap('sidecarItems')],
    {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      // 200ms group means rapid keypress-driven edits (e.g. holding Q) all
      // collapse into one undo step. Larger drag operations are already
      // single transactions, so this only affects micro-edits.
      captureTimeout: 200,
    },
  );
}

/** Said when an undo or redo found nothing left to change (the desktop says the same). */
export const NOTHING_TO_UNDO = 'Someone else changed that after you, so there was nothing to undo.';
export const NOTHING_TO_REDO = 'Someone else changed that after you, so there was nothing to redo.';

/**
 * Undo or redo, then pick the parts it brought back (an undone Delete, a
 * redone paste), as BlueBrick does. Nothing came back: the selection stays.
 *
 * A step someone else has changed since (they moved the part you moved) is
 * dropped by Yjs without changing anything and without the event the
 * buttons listen for: `after` refreshes them, and the editor says why
 * nothing happened. Returns whether the layout changed.
 *
 * A step that would move or remove only some of a shared module's parts
 * (the server kept the others in an update since: doc shape 5) is finished
 * for the whole module in the same change (sharedSettle.ts), so it never
 * leaves the module pulled apart. `partOf` gives the parts' pivots.
 */
export function undoAndPick(doc: Y.Doc, manager: Y.UndoManager, which: 'undo' | 'redo', after?: () => void, partOf?: PartLookup): boolean {
  const had = which === 'undo' ? manager.canUndo() : manager.canRedo();
  const before = brickIdsInDoc(doc);
  let changed = false;
  const onUpdate = (): void => {
    changed = true;
  };
  doc.on('update', onUpdate);
  try {
    // (In a running session, what it puts back is logged as any move is.)
    logUndone(doc, useEditorStore.getState().opsSession, () => stepWhole(doc, manager, which, partOf));
  } finally {
    doc.off('update', onUpdate);
  }
  after?.();
  if (had && !changed) {
    useEditorStore.getState().showNotice(which === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO, 'error', 7000);
    return false;
  }
  const back = [...brickIdsInDoc(doc)].filter((id) => !before.has(id));
  if (back.length > 0) useEditorStore.getState().setSelection(back);
  return changed;
}

/**
 * Undo or redo, and finish it for any shared module it would pull apart,
 * in one change (one update for the server): it goes on the other stack
 * as one step, so redoing it puts all of it back.
 */
export function stepWhole(doc: Y.Doc, manager: Y.UndoManager, which: 'undo' | 'redo', partOf?: PartLookup): void {
  const trainsBefore = trainFields(doc);
  step(doc, manager, which, partOf);
  keepTrainFields(doc, trainsBefore);
}

function step(doc: Y.Doc, manager: Y.UndoManager, which: 'undo' | 'redo', partOf?: PartLookup): void {
  const before = sharedBefore(doc, partOf);
  if (before.modules.size === 0) {
    if (which === 'undo') manager.undo();
    else manager.redo();
    return;
  }
  try {
    doc.transact(() => {
      if (which === 'undo') manager.undo();
      else manager.redo();
      // What follows is the step's too: the manager files the whole change on the other stack.
      if (which === 'undo') manager.undoing = true;
      else manager.redoing = true;
      finishShared(doc, before, partOf ?? (() => undefined));
    }, manager);
  } finally {
    manager.undoing = false;
    manager.redoing = false;
  }
}

/** The open editor's parts' geometry, for finishing an undo that moves a shared module (set by the editor's canvas). */
export const undoPartLookup: { current: PartLookup | undefined } = { current: undefined };

/** On a step that only set up an operating session (its crew, name or clock). */
const SESSION_SETUP = 'session-setup';

/** Whether these changes are only to the operating sessions' records. */
function onlySessions(doc: Y.Doc, changed: Iterable<unknown>): boolean {
  const meta = doc.getMap('meta');
  const all = meta.get(OPS_SESSIONS_KEY);
  const types = [...changed].filter((t) => t !== meta);
  return all instanceof Y.Map && types.length > 0 && types.every((t) => t === all || (t as Y.AbstractType<unknown>).parent === all);
}

/**
 * While an operating session runs, only what is done in it can be undone:
 * the track is locked, so an undo of an earlier edit would be refused and
 * the layout loaded again. The earlier steps are set aside and come back
 * once the session is paused or over; the ones that set the session up
 * don't, so an undo never takes away a session that ran. Returns a
 * function that stops.
 */
export function holdUndoInSession(doc: Y.Doc, manager: Y.UndoManager, changed: () => void): () => void {
  type Steps = Y.UndoManager['undoStack'];
  type StepEvent = { stackItem: Steps[number]; changedParentTypes: Map<unknown, unknown> };
  let held: { undo: Steps; redo: Steps } | null = null;
  const onStep = ({ stackItem, changedParentTypes }: StepEvent) => stackItem.meta.set(SESSION_SETUP, onlySessions(doc, changedParentTypes.keys()));
  // (A step added to within a moment is one step with it.)
  const onMore = ({ stackItem, changedParentTypes }: StepEvent) => {
    if (stackItem.meta.get(SESSION_SETUP) && !onlySessions(doc, changedParentTypes.keys())) stackItem.meta.set(SESSION_SETUP, false);
  };
  const follow = (running: boolean) => {
    if (running === !!held) return;
    if (running) {
      const keep = (steps: Steps) => steps.splice(0).filter((s) => !s.meta.get(SESSION_SETUP));
      held = { undo: keep(manager.undoStack), redo: keep(manager.redoStack) };
    } else {
      // (Something done in the session: what was undone before it can't be redone, as after any edit.)
      const idle = manager.undoStack.length === 0 && manager.redoStack.length === 0;
      manager.undoStack.unshift(...held!.undo);
      if (idle) manager.redoStack.push(...held!.redo);
      held = null;
    }
    manager.stopCapturing();
    changed();
  };
  manager.on('stack-item-added', onStep);
  manager.on('stack-item-updated', onMore);
  follow(!!useEditorStore.getState().opsSession);
  const stop = useEditorStore.subscribe((s) => follow(!!s.opsSession));
  return () => {
    stop();
    manager.off('stack-item-added', onStep);
    manager.off('stack-item-updated', onMore);
  };
}

export function useUndoManager(doc: Y.Doc | null): UndoState {
  const [state, setState] = useState<UndoState>({
    manager: null,
    canUndo: false,
    canRedo: false,
    undo: noop,
    redo: noop,
  });
  useEffect(() => {
    if (!doc) {
      setState({ manager: null, canUndo: false, canRedo: false, undo: noop, redo: noop });
      return;
    }

    const manager = createUndoManager(doc);
    const d = doc;

    const updateState = () => {
      // Prune undo stack to configured depth (0 = unlimited, default 100).
      const limit = useEditorStore.getState().undoStackDepth;
      if (limit > 0 && manager.undoStack.length > limit) {
        manager.undoStack.splice(0, manager.undoStack.length - limit);
      }
      setState({
        manager,
        canUndo: manager.canUndo(),
        canRedo: manager.canRedo(),
        undo: () => void undoAndPick(d, manager, 'undo', updateState, undoPartLookup.current),
        redo: () => void undoAndPick(d, manager, 'redo', updateState, undoPartLookup.current),
      });
    };

    manager.on('stack-item-added', updateState);
    manager.on('stack-item-popped', updateState);
    updateState();
    const stopHolding = holdUndoInSession(d, manager, updateState);

    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isEditableTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undoAndPick(d, manager, 'undo', updateState, undoPartLookup.current);
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        undoAndPick(d, manager, 'redo', updateState, undoPartLookup.current);
      }
    }
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('keydown', onKey);
      stopHolding();
      manager.destroy();
    };
  }, [doc]);

  return state;
}

function noop(): void {
  // intentional
}
