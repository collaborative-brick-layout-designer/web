// HD pictures: which parts get one, that only the drawing changes, and the
// switches in Settings.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type Konva from 'konva';
import type { BbmMap } from '@cld/model';
import type { PartWire } from '../../api';
import { hdPacksOnlyFrom } from '../../admin/tabs/HdPacksAdmin';
import { measuredPicture } from '@cld/parts-catalog/browser';
import { ExportImageDialog, type ExportHandle } from '../../editor/ExportImageDialog';
import { makeRegionThumbnail } from '../../editor/moduleThumbnail';
import { forgetSprite, loadSprite } from '../../editor/render/spriteCache';
import { HdPacksSettings } from '../../settings/HdPacksSettings';
import { HdPicturesButton } from '../../settings/HdPicturesButton';
import { SettingsContent } from '../../settings/SettingsPage';
import { PrefsContext, type PrefsContextValue } from '../../theme/PrefsProvider';
import { DEFAULT_PREFERENCES, sanitizePreferences, type Preferences } from '../../theme/theme';
import { _resetHdPicturesForTests, hdLevelsOf, hdPicturesFor, hdPicturesReady, hdRetryDelay, hdSceneFunc, hdUrlOf, levelFor, setHdPictures, withOwnPictures, type HdPack } from '../hdPictures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRACK: HdPack = { id: 'hd-track', name: 'Track HD', parent: 'Track', version: '1.0', hash: 'aa', pictures: { '2865.8': '2865.8' } };
const TOWN: HdPack = { id: 'hd-town', name: 'Town HD', parent: 'Town', version: '1.0', hash: 'bb', pictures: { '10184-1.car': '10184-1.car', 'a b.1': 'A b.1' } };
const part = (over: Partial<PartWire> = {}): PartWire =>
  ({ key: '2865.8', partNumber: '2865', source: 'bundled', customPartId: null, spritePath: 'Track/2865.8.gif', pxPerStud: 8, spriteSize: { w: 136, h: 64 }, hullPts: [], ...over }) as PartWire;

let images: { onload: (() => void) | null; onerror: (() => void) | null; src: string }[] = [];
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const drawn: unknown[][] = [];
beforeEach(() => {
  images = [];
  drawn.length = 0;
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    crossOrigin = '';
    naturalWidth = 544;
    naturalHeight = 256;
    src = '';
    constructor() {
      images.push(this);
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: (...a: unknown[]) => drawn.push(a) } as never);
});
afterEach(() => {
  _resetHdPicturesForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('which parts get an HD picture', () => {
  it('those of the packs that are on; an id that isn’t installed does nothing', () => {
    expect([...hdPicturesFor([TRACK, TOWN], [])]).toEqual([]);
    expect([...hdPicturesFor([TRACK, TOWN], undefined)]).toEqual([]);
    expect([...hdPicturesFor([TRACK, TOWN], ['hd-gone', 'hd-town'])]).toEqual([
      ['10184-1.car', '/parts/hd/hd-town/bb/10184-1.car.png'],
      ['a b.1', '/parts/hd/hd-town/bb/A%20b.1.png'],
    ]);
  });

  it('never a part somebody made or uploaded, even with the same number', () => {
    setHdPictures(hdPicturesFor([TRACK], ['hd-track']));
    expect(hdUrlOf(part())).toBe('/parts/hd/hd-track/aa/2865.8.png');
    expect(hdUrlOf(part({ source: 'custom', customPartId: 'x' }))).toBeNull();
    expect(hdUrlOf(part({ source: 'custom', customPartId: 'x', key: 'custom:x' }))).toBeNull();
    expect(hdUrlOf(undefined)).toBeNull();
  });
});

describe('drawing', () => {
  it('uses the part’s own picture until the HD one is here, then one as sharp as the canvas needs', async () => {
    setHdPictures(hdPicturesFor([TRACK], ['hd-track']));
    const p = part();
    const size = measuredPicture(p);
    expect(hdLevelsOf(p)).toBeNull();
    expect(images.map((i) => i.src)).toEqual(['/parts/hd/hd-track/aa/2865.8.png']);
    expect(hdLevelsOf(p)).toBeNull();
    expect(images).toHaveLength(1);
    images[0]!.onload!();
    await settle();
    const hd = hdLevelsOf(p)!;
    expect(hd.small.map((c) => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height])).toEqual([
      [272, 128], [136, 64], [68, 32], [34, 16], [17, 8], [9, 4], [4, 2], [2, 1],
    ]);
    // Never more than twice the pixels drawn, however far out.
    for (const [scale, width] of [[2, 272], [1.5, 272], [1, 136], [0.6, 136], [0.5, 68], [0.1, 17], [0.02, 4], [0.0001, 2]] as const) {
      expect((levelFor(hd, scale) as HTMLCanvasElement).width, `${scale}`).toBe(width);
    }
    expect(levelFor(hd, 4)).toBe(hd.full);
    // Over exactly the place its own picture has, at any turn and zoom (a print, a shared picture).
    const calls: unknown[][] = [];
    const at = (a: number, b: number) => ({ _context: { getTransform: () => ({ a, b }), drawImage: (...x: unknown[]) => calls.push(x) } }) as unknown as Konva.Context;
    const shape = { width: () => 136, height: () => 64 } as Konva.Shape;
    hdSceneFunc(hd)(at(0.3, 0), shape);
    hdSceneFunc(hd)(at(0, 3), shape);
    expect(calls).toEqual([[hd.small[2], 0, 0, 136, 64], [hd.full, 0, 0, 136, 64]]);
    // Nothing the layout is made with has changed.
    expect(p).toEqual(part());
    expect(measuredPicture(p)).toEqual(size);
  });
});

describe('loading', () => {
  const on = (packs: HdPack[] = [TRACK]) => setHdPictures(hdPicturesFor(packs, packs.map((p) => p.id)));
  afterEach(() => vi.useRealTimers());

  it('waits before asking again for a picture that didn’t come, longer each time', async () => {
    vi.useFakeTimers();
    on();
    const redraw = () => {
      for (let i = 0; i < 100; i++) expect(hdLevelsOf(part())).toBeNull();
    };
    redraw();
    images[0]!.onerror!();
    await settle();
    redraw(); // panning a big layout comes by here again and again
    expect(images).toHaveLength(1);
    vi.advanceTimersByTime(hdRetryDelay(1) - 1);
    redraw();
    expect(images).toHaveLength(1);
    vi.advanceTimersByTime(1);
    redraw();
    expect(images).toHaveLength(2);
    images[1]!.onerror!();
    await settle();
    vi.advanceTimersByTime(hdRetryDelay(1));
    redraw();
    expect(images).toHaveLength(2);
    vi.advanceTimersByTime(hdRetryDelay(2));
    redraw();
    expect(images).toHaveLength(3);
    images[2]!.onload!();
    await settle();
    expect(hdLevelsOf(part())).not.toBeNull();
    expect(hdRetryDelay(20)).toBe(300_000);
  });

  it('lets go of the pictures of a pack switched off or updated, one still loading too', async () => {
    on();
    hdLevelsOf(part());
    images[0]!.onload!();
    await settle();
    const url = images[0]!.src;
    expect(hdLevelsOf(part())!.full).toBe(images[0]);
    on([]);
    // The cache would answer with the same image; a new one is asked for.
    expect(await Promise.race([loadSprite(url), Promise.resolve('gone')])).toBe('gone');
    forgetSprite(url);
    on([{ ...TRACK, hash: 'new' }]);
    expect(hdLevelsOf(part())).toBeNull();
    const late = images.at(-1)!;
    expect(late.src).toContain('/new/');
    on([]);
    late.onload!();
    await settle();
    const before = images.length;
    on([{ ...TRACK, hash: 'new' }]);
    expect(hdLevelsOf(part())).toBeNull();
    expect(images).toHaveLength(before + 1);
  });

  it('an export waits for the pictures, those off screen too, but not for ever', async () => {
    vi.useFakeTimers();
    const wait = (parts: PartWire[]) => {
      const w = { done: false };
      void hdPicturesReady(() => parts, 5000).then(() => (w.done = true));
      return w;
    };
    // The list of packs hasn't come: right after opening.
    setHdPictures(new Map(), { listPending: true });
    const a = wait([part()]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.done).toBe(false);
    on();
    await vi.advanceTimersByTimeAsync(100);
    expect(images).toHaveLength(1); // nobody had drawn the part yet
    expect(a.done).toBe(false);
    images[0]!.onload!();
    await vi.advanceTimersByTimeAsync(1);
    expect(a.done).toBe(true);
    expect(hdLevelsOf(part())).not.toBeNull();
    // One that fails is left to the part's own picture; one that never comes is too, at the limit.
    on([TRACK, TOWN]);
    const b = wait([part(), part({ key: '10184-1.car' }), part({ key: '10184-1.car' })]);
    await vi.advanceTimersByTimeAsync(1);
    images.at(-1)!.onerror!();
    await vi.advanceTimersByTimeAsync(1);
    expect(b.done).toBe(true);
    const c = wait([part({ key: 'a b.1' })]);
    await vi.advanceTimersByTimeAsync(4990);
    expect(c.done).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(c.done).toBe(true);
  });

  it('a picture kept for everyone is drawn with the parts’ own', async () => {
    on();
    hdLevelsOf(part());
    images[0]!.onload!();
    await settle();
    const hd = hdLevelsOf(part())!;
    const calls: unknown[] = [];
    const ctx = { _context: { getTransform: () => ({ a: 4, b: 0 }), drawImage: (i: unknown) => calls.push(i) } } as unknown as Konva.Context;
    const shape = { width: () => 136, height: () => 64, image: () => 'own' } as unknown as Konva.Shape;
    withOwnPictures(() => hdSceneFunc(hd)(ctx, shape));
    hdSceneFunc(hd)(ctx, shape);
    expect(calls).toEqual(['own', hd.full]);
  });
});

describe('Export and print', () => {
  it('draw only when the pictures are ready', async () => {
    const box = document.body.appendChild(document.createElement('div'));
    const root = createRoot(box);
    const order: string[] = [];
    let ready = () => {};
    const handle = {
      render: () => (order.push('drawn'), null),
      sceneSize: () => ({ width: 800, height: 400 }),
      region: () => ({ x: 0, y: 0, width: 100, height: 50 }),
      picturesReady: () => new Promise<void>((r) => (ready = () => (order.push('ready'), r()))),
    } as unknown as ExportHandle;
    await act(async () => root.render(h(ExportImageDialog, { layoutTitle: 'L', exportImageRef: { current: handle }, onClose: () => {} })));
    const press = (name: string) => act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === name)!.click());
    for (const [mode, go] of [['Export Image', /^(Export|Save|Download)/], ['PDF (A3)', /PDF$|^(Export|Save|Download)/]] as const) {
      await press(mode);
      order.length = 0;
      const button = [...box.querySelectorAll('button')].filter((b) => go.test(b.textContent ?? '') && b.textContent !== 'Export Image').at(-1)!;
      await act(async () => button.click());
      expect(order, mode).toEqual([]);
      await act(async () => ready());
      expect(order, mode).toEqual(['ready', 'drawn']);
    }
    await act(async () => root.unmount());
    box.remove();
  });

  it('a module’s or a card’s picture asks for the parts’ own', async () => {
    const renderPicture = vi.fn(async () => null);
    await makeRegionThumbnail({ renderPicture } as unknown as ExportHandle, { x: 0, y: 0, width: 10, height: 10 });
    expect(renderPicture).toHaveBeenCalledWith(expect.anything(), expect.anything(), { ownPictures: true });
  });
});

describe('Settings', () => {
  let root: Root;
  let box: HTMLElement;
  let prefs: Preferences;
  beforeEach(() => {
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
    prefs = { ...DEFAULT_PREFERENCES };
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    box.remove();
  });
  async function show(el: ReturnType<typeof h>, packs: HdPack[] = [TRACK, TOWN]) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(['hd-packs'], { packs });
    qc.setQueryData(['hd-pack', 'hd-track'], {
      ...TRACK,
      pictures: 2,
      credits: [
        { author: 'Ann Author', license: 'CC BY 4.0', source: 'https://example.com/ann', changes: 'Drawn from above', parts: ['2865.8'] },
        { author: 'LDraw', license: 'CC BY 2.0', parts: ['2865.8', '2866.8'] },
      ],
    });
    const value = () =>
      ({ prefs, mode: 'light', setPrefs: (c: Partial<Preferences>) => { prefs = { ...prefs, ...c }; draw(); }, syncedToAccount: false, updatedAt: null, ready: true }) as PrefsContextValue;
    const draw = () => root.render(h(QueryClientProvider, { client: qc }, h(MemoryRouter, null, h(PrefsContext.Provider, { value: value() }, el))));
    await act(async () => draw());
  }
  const sw = (label: string) => box.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!;
  const click = (el: HTMLElement) => act(async () => el.click());

  it('has no trace of it while the server has no packs', async () => {
    await show(h(SettingsContent, {}), []);
    expect(box.textContent).toContain('Settings');
    expect(box.innerHTML).not.toMatch(/HD pictures|hd-pictures/);
  });

  it('shows the section when it has some, off to begin with', async () => {
    await show(h(SettingsContent, {}));
    expect(box.querySelector('#hd-pictures')).not.toBeNull();
    expect(sw('Show Track HD').getAttribute('aria-checked')).toBe('false');
  });

  it('switches one or all, and keeps the choice of a pack that is away', async () => {
    prefs.hdPacks = ['hd-away'];
    await show(h(HdPacksSettings, { packs: [TRACK, TOWN] }));
    await click(sw('Show Track HD'));
    expect(prefs.hdPacks).toEqual(['hd-away', 'hd-track']);
    await click(sw('Show all HD pictures'));
    expect([...prefs.hdPacks!].sort()).toEqual(['hd-away', 'hd-town', 'hd-track']);
    expect(sw('Show Town HD').getAttribute('aria-checked')).toBe('true');
    await click(sw('Show all HD pictures'));
    expect(prefs.hdPacks).toEqual(['hd-away']);
  });

  it('names who made the pictures, their licenses and what was changed', async () => {
    await show(h(HdPacksSettings, { packs: [TRACK] }));
    await click(box.querySelector<HTMLButtonElement>('[aria-label="Who made Track HD"]')!);
    const text = box.querySelector('[role="dialog"]')!.textContent!;
    for (const s of ['Ann Author', 'License: CC BY 4.0', 'Changes: Drawn from above', 'For: 2865.8', 'LDraw', 'For all the pictures']) expect(text).toContain(s);
    expect(box.querySelector('a[href="https://example.com/ann"]')).not.toBeNull();
  });

  it('a page that only shows a layout has them behind a button, when they fit its parts', async () => {
    const map = { layers: [{ type: 'grid' }, { type: 'brick', bricks: [{ partNumber: '2865.8' }, { partNumber: 'X.1' }] }] } as unknown as BbmMap;
    await show(h(HdPicturesButton, { key: 'town only', map, className: '' }), [TOWN]);
    expect(box.innerHTML).toBe('');
    await show(h(HdPicturesButton, { map, className: '' }));
    await click(box.querySelector('button')!);
    expect(sw('Show Town HD')).toBeNull();
    await click(sw('Show Track HD'));
    expect(prefs.hdPacks).toEqual(['hd-track']);
    // Escape closes the credits first, then this.
    await click(box.querySelector<HTMLButtonElement>('[aria-label="Who made Track HD"]')!);
    const escape = () => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })));
    expect(box.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    await escape();
    expect(box.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await escape();
    expect(box.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it('is kept with the preferences, in this browser too', () => {
    expect(sanitizePreferences({ hdPacks: ['hd-track', 3] }).hdPacks).toEqual(['hd-track']);
    expect(sanitizePreferences({}).hdPacks).toBeUndefined();
  });
});

it('Admin says which packs go with a library', () => {
  const pack = (name: string, libraries: string[]) => ({ id: name, name, parent: 'P', version: '1.0', pictures: 1, used: 1, libraries, tooNew: false });
  const data = { installed: [pack('A', ['x']), pack('B', ['x', 'y']), pack('C', [])], offers: [], listFailed: false };
  expect(hdPacksOnlyFrom('x', data)).toEqual(['A']);
  expect(hdPacksOnlyFrom('z', data)).toEqual([]);
});
