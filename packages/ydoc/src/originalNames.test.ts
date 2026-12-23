import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { nameOf, readSidecarCache, repairSidecarCache, sidecarWithNames, writeSidecarCache } from './index.js';

describe('names of original files', () => {
  it('takes the name out of a path, as the desktop does', () => {
    for (const [path, name] of [
      ['yard.bbm', 'yard.bbm'],
      ['/home/ann/Layouts/yard.bbm', 'yard.bbm'],
      ['C:\\Users\\Ann\\yard 2.bbm', 'yard 2.bbm'],
      ['C:/mixed\\kinds/yard.bbm', 'yard.bbm'],
      ['\\\\server\\share\\yard.bbm', 'yard.bbm'],
      ['/home/ann/yard/', 'yard'],
      ['C:yard.bbm', 'yard.bbm'],
      ['C:\\', ''],
      ['', ''],
      ['12:30.bbm', '12:30.bbm'],
      ['https://club.example/modules/abc', 'https://club.example/modules/abc'],
      ['HTTP://club.example/a/', 'HTTP://club.example/a/'],
    ] as const)
      expect(nameOf(path), path).toBe(name);
  });

  it('leaves the rest of a sidecar, and one with nothing to cut, as they are', () => {
    const plain = { modules: [{ id: 'm', sourceFile: 'a.bbm' }, 'odd'], backgroundImage: { path: 'b.png', opacity: 1 }, views: [] };
    expect(sidecarWithNames(plain)).toBe(plain);
    const had = { modules: [{ id: 'm', sourceFile: '/x/a.bbm', name: 'M' }], backgroundImage: { path: '/x/b.png', opacity: 1 }, views: [] };
    expect(sidecarWithNames(had)).toEqual({ modules: [{ id: 'm', sourceFile: 'a.bbm', name: 'M' }], backgroundImage: { path: 'b.png', opacity: 1 }, views: [] });
    expect(had.modules[0]!.sourceFile).toBe('/x/a.bbm');
  });

  it('two browsers that each still hold a place of their own settle, without answering each other', () => {
    const module = (id: string, sourceFile: string) => ({ id, name: id, members: [], sourceFile });
    const make = (id: number, a: string, b: string) => {
      const d = new Y.Doc();
      d.clientID = id;
      writeSidecarCache(d, { modules: [module('m1', a), module('m2', b)] });
      return d;
    };
    const a = make(100, '/ann/a.bbm', 'b.bbm');
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    // What the server passes on has names; each browser keeps what it wrote itself.
    const set = (d: Y.Doc, key: string, sourceFile: string) => {
      const item = (d.getMap('sidecarItems') as unknown as { _map: Map<string, { content: { arr: unknown[] } }> })._map.get(key)!;
      item.content.arr[0] = { ...(item.content.arr[0] as object), sourceFile };
    };
    set(b, 'm:m1', 'a.bbm');
    set(b, 'm:m2', '/bea/b.bbm');
    let writes = 0;
    const link = (from: Y.Doc, to: Y.Doc) => from.on('update', (u: Uint8Array, origin: unknown) => origin !== 'net' && (writes++, Y.applyUpdate(to, u, 'net')));
    link(a, b);
    link(b, a);
    for (let i = 0; i < 6; i++) {
      repairSidecarCache(a, 'repair');
      repairSidecarCache(b, 'repair');
    }
    expect(writes).toBeLessThanOrEqual(2);
    expect(b.getMap('meta').get('cache')).toEqual(a.getMap('meta').get('cache'));
    expect((a.getMap('meta').get('cache') as { modules: { sourceFile: string }[] }).modules.map((m) => m.sourceFile)).toEqual(['a.bbm', 'b.bbm']);
    expect(readSidecarCache(a)).toBeTruthy();
  });
});
