// HD pictures: which parts get one, that only the drawing changes, and the
// switches in Settings.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type Konva from 'konva';
import type { PartWire } from '../../api';
import { hdPacksOnlyFrom } from '../../admin/tabs/HdPacksAdmin';
import { measuredPicture } from '@cld/parts-catalog/browser';
import { HdPacksSettings } from '../../settings/HdPacksSettings';
import { SettingsContent } from '../../settings/SettingsPage';
import { PrefsContext, type PrefsContextValue } from '../../theme/PrefsProvider';
import { DEFAULT_PREFERENCES, sanitizePreferences, type Preferences } from '../../theme/theme';
import { _resetHdPicturesForTests, hdLevelsOf, hdPicturesFor, hdSceneFunc, hdUrlOf, levelFor, setHdPictures, type HdPack } from '../hdPictures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRACK: HdPack = { id: 'hd-track', name: 'Track HD', parent: 'Track', version: '1.0', hash: 'aa', pictures: { '2865.8': '2865.8' } };
const TOWN: HdPack = { id: 'hd-town', name: 'Town HD', parent: 'Town', version: '1.0', hash: 'bb', pictures: { '10184-1.car': '10184-1.car', 'a b.1': 'A b.1' } };
const part = (over: Partial<PartWire> = {}): PartWire =>
  ({ key: '2865.8', partNumber: '2865', source: 'bundled', customPartId: null, spritePath: 'Track/2865.8.gif', pxPerStud: 8, spriteSize: { w: 136, h: 64 }, hullPts: [], ...over }) as PartWire;

let images: { onload: (() => void) | null; src: string }[] = [];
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
    await Promise.resolve();
    await Promise.resolve();
    const hd = hdLevelsOf(p)!;
    expect([hd.at8, hd.at16].map((c) => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height])).toEqual([[136, 64], [272, 128]]);
    expect(levelFor(hd, 0.1)).toBe(hd.at8);
    expect(levelFor(hd, 1)).toBe(hd.at8);
    expect(levelFor(hd, 1.5)).toBe(hd.at16);
    expect(levelFor(hd, 4)).toBe(hd.full);
    // Over exactly the place its own picture has, at any turn and zoom (a print, a shared picture).
    const calls: unknown[][] = [];
    const at = (a: number, b: number) => ({ _context: { getTransform: () => ({ a, b }), drawImage: (...x: unknown[]) => calls.push(x) } }) as unknown as Konva.Context;
    const shape = { width: () => 136, height: () => 64 } as Konva.Shape;
    hdSceneFunc(hd)(at(0.3, 0), shape);
    hdSceneFunc(hd)(at(0, 3), shape);
    expect(calls).toEqual([[hd.at8, 0, 0, 136, 64], [hd.full, 0, 0, 136, 64]]);
    // Nothing the layout is made with has changed.
    expect(p).toEqual(part());
    expect(measuredPicture(p)).toEqual(size);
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
