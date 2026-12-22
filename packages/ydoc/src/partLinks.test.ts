// The parts' links as an operating session's reach reads them
// (readPartLinksFromDoc): kept while nothing on the sheets changes, and
// never out of date after a change, however it is made.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createDefaultLayoutDoc, readPartLinksFromDoc } from './index.js';

const bricksOf = (d: Y.Doc) => (d.getMap('layerData').get('brick-1') as Y.Map<unknown>).get('bricks') as Y.Array<Y.Map<unknown>>;
const part = (id: string, linkedTo = '') => new Y.Map<unknown>([['id', id], ['connexions', [{ id: `${id}.0`, linkedTo }]]]);
const ids = (d: Y.Doc) => readPartLinksFromDoc(d).map((p) => p.id);

function layout() {
  const doc = createDefaultLayoutDoc();
  bricksOf(doc).push([part('a'), part('b')]);
  return doc;
}

describe('the parts’ links', () => {
  it('are the parts on the map’s sheets, the same list while no part changes', () => {
    const doc = layout();
    const first = readPartLinksFromDoc(doc);
    expect(first).toEqual([
      { id: 'a', connexions: [{ id: 'a.0', linkedTo: '' }] },
      { id: 'b', connexions: [{ id: 'b.0', linkedTo: '' }] },
    ]);
    doc.getMap('meta').set('trainScale', 20);
    expect(readPartLinksFromDoc(doc)).toBe(first);
  });

  it('are read again after any change to the sheets', () => {
    const doc = layout();
    ids(doc);
    bricksOf(doc).get(0).set('connexions', [{ id: 'a.0', linkedTo: 'b.0' }]);
    expect(readPartLinksFromDoc(doc)[0]!.connexions).toEqual([{ id: 'a.0', linkedTo: 'b.0' }]);
    bricksOf(doc).push([part('c')]);
    expect(ids(doc)).toEqual(['a', 'b', 'c']);
    bricksOf(doc).delete(0);
    expect(ids(doc)).toEqual(['b', 'c']);
    // Another person's change, come in as an update.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    bricksOf(other).get(0).set('id', 'z');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(ids(doc)).toEqual(['z', 'c']);
    // An undo.
    const undo = new Y.UndoManager(doc.getMap('layerData'));
    bricksOf(doc).delete(0);
    expect(ids(doc)).toEqual(['c']);
    undo.undo();
    expect(ids(doc)).toEqual(['z', 'c']);
    // A sheet's list put in place of its old one, a sheet that is new, and one that goes.
    (doc.getMap('layerData').get('brick-1') as Y.Map<unknown>).set('bricks', Y.Array.from([part('n')]));
    expect(ids(doc)).toEqual(['n']);
    doc.getMap('layerData').set('more', new Y.Map([['bricks', Y.Array.from([part('m')])]]));
    expect(ids(doc)).toEqual(['n']);
    doc.getArray('layers').push(['more']);
    expect(ids(doc)).toEqual(['n', 'm']);
    doc.getMap('layerData').delete('more');
    expect(ids(doc)).toEqual(['n']);
  });

  it('are up to date inside a transaction and for an observer', () => {
    const doc = layout();
    ids(doc);
    let seen: string[] = [];
    doc.getMap('layerData').observeDeep(() => void (seen = ids(doc)));
    doc.transact(() => {
      bricksOf(doc).push([part('c')]);
      expect(ids(doc)).toEqual(['a', 'b', 'c']);
      bricksOf(doc).push([part('d')]);
    });
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
  });
});
