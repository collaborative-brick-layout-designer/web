import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readBbm } from './Reader.js';
import { writeBbm } from './Writer.js';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../tests/fixtures');

const FIXTURE_FILES = ['tight-corner.bbm', 'fordyce-2026.bbm'];

describe('round-trip against vendored sample files', () => {
  for (const file of FIXTURE_FILES) {
    describe(file, () => {
      const original = readFileSync(resolve(FIXTURES, file), 'utf8');
      const parsed = readBbm(original);

      it('parses without warnings', () => {
        expect(parsed.warnings).toEqual([]);
      });

      it('preserves the format version', () => {
        expect(parsed.map.version).toBe(9);
      });

      // These files are the desktop's own byte-exact golden corpus
      // (brick-layout-designer/fixtures/bbm-corpus, enforced there by
      // RealFixtureTest::ByteExactRoundTrip), so desktop load + save
      // reproduces them exactly. The web writer must too.
      it('round-trips byte-for-byte (default options, nbItems recomputed)', () => {
        expect(writeBbm(parsed.map)).toBe(original);
      });

      it('round-trips byte-for-byte with nbItems preserved', () => {
        expect(writeBbm(parsed.map, { recomputeNbItems: false })).toBe(original);
      });

      it('round-trips: read → write → read produces equal models (semantic identity)', () => {
        const written = writeBbm(parsed.map);
        const reparsed = readBbm(written);
        // Ruler items get a fresh in-memory `id` on every read — desktop
        // does the same (`<LinearRuler>` / `<CircularRuler>` XML has no
        // id attribute upstream, so the guid is minted at parse time).
        // Strip the ids before comparing so equality is semantic.
        expect(stripRulerIds(reparsed.map)).toEqual(stripRulerIds(parsed.map));
      });

      it('output uses CRLF line endings', () => {
        const written = writeBbm(parsed.map);
        expect(written.split('\r\n').length).toBeGreaterThan(10);
        // No bare LF allowed
        expect(/(?<!\r)\n/.test(written)).toBe(false);
      });

      it('output starts with the canonical prolog', () => {
        const written = writeBbm(parsed.map);
        expect(written.startsWith('<?xml version="1.0" encoding="utf-8"?>\r\n')).toBe(true);
      });

      it('output has no trailing newline', () => {
        const written = writeBbm(parsed.map);
        expect(written.endsWith('</Map>')).toBe(true);
      });
    });
  }
});

function stripRulerIds(map: ReturnType<typeof readBbm>['map']): ReturnType<typeof readBbm>['map'] {
  return {
    ...map,
    layers: map.layers.map((layer) =>
      layer.type === 'ruler'
        ? {
            ...layer,
            rulerItems: layer.rulerItems.map(({ id: _id, ...rest }) => rest),
          }
        : layer,
    ),
  } as ReturnType<typeof readBbm>['map'];
}

// Files written by vanilla BlueBrick 1.9.2 itself (desktop
// fixtures/bluebrick-oracle), including its conversions of LDraw,
// TrackDesigner and 4DBrix maps. Vanilla writes exponents as "E-07".
describe('round-trip against vanilla BlueBrick output (oracle fixtures)', () => {
  const ORACLE = [
    'flex-a.bbm', 'flex-b.bbm', 'flex-c.bbm', 'flex-in.bbm', 'fourdbrix.bbm',
    'fourdbrix.from-ncp.bbm', 'tight-corner.from-ldr.bbm', 'tight-corner.from-mpd.bbm', 'tight-corner.from-tdl.bbm',
  ];
  for (const file of ORACLE) {
    it(`${file} round-trips byte-for-byte`, () => {
      const original = readFileSync(resolve(FIXTURES, 'oracle', file), 'utf8');
      const parsed = readBbm(original);
      expect(parsed.warnings).toEqual([]);
      // flex-in's stored nbItems is stale; vanilla recomputes on save.
      expect(writeBbm(parsed.map, { recomputeNbItems: false })).toBe(original);
    });
  }
});

describe('damaged numbers', () => {
  it('a non-numeric float reads as 0 and the map still saves (desktop XmlPrimitives.cpp:47-57)', () => {
    const original = readFileSync(resolve(FIXTURES, 'tight-corner.bbm'), 'utf8');
    for (const bad of ['abc', 'NaN', '-INF', '1e999']) {
      const damaged = original.replace(/<Orientation>[^<]*<\/Orientation>/, `<Orientation>${bad}</Orientation>`);
      const parsed = readBbm(damaged);
      const first = parsed.map.layers.flatMap((l) => (l.type === 'brick' ? l.bricks : []))[0]!;
      expect(first.orientation).toBe(0);
      expect(() => writeBbm(parsed.map)).not.toThrow();
    }
  });
});

// Audit 2026-10-20: a file from before BlueBrick 1.9 (v8 and older) didn't
// open at all ("missing required element: HullProperties"). The desktop
// reads them with defaults for what later versions added
// (LayerIO.cpp readCommonField, XmlPrimitives.cpp readFont).
describe('files from older BlueBrick versions', () => {
  const v9 = readFileSync(resolve(FIXTURES, 'tight-corner.bbm'), 'utf8');
  const v8 = v9
    .replace('<Version>9</Version>', '<Version>8</Version>')
    .replace(/\s*<HullProperties[^>]*>[\s\S]*?<\/HullProperties>/g, '')
    .replace(/\s*<DisplayBrickElevation>[^<]*<\/DisplayBrickElevation>/g, '');
  const v5 = v8.replace('<Version>8</Version>', '<Version>5</Version>').replace(/\s*<Style>[^<]*<\/Style>/g, '');
  const v4 = v5
    .replace('<Version>5</Version>', '<Version>4</Version>')
    .replace(/\s*<MyGroup>[^<]*<\/MyGroup>|\s*<MyGroup \/>/g, '')
    .replace(/\s*<Transparency>[^<]*<\/Transparency>/g, '');
  const v2 = v4.replace('<Version>4</Version>', '<Version>2</Version>').replace(/\s*<Altitude>[^<]*<\/Altitude>/g, '');
  const bricks = (m: ReturnType<typeof readBbm>['map']) => m.layers.flatMap((l) => (l.type === 'brick' ? l.bricks : []));
  const want = bricks(readBbm(v9).map).map((b) => [b.id, b.partNumber, b.displayArea.x, b.orientation]);

  for (const [name, xml] of [['v8', v8], ['v5', v5], ['v4', v4], ['v2', v2]] as const) {
    it(`${name} opens with the same parts and the desktop's defaults, and saves as v9`, () => {
      expect(xml).not.toBe(v9);
      const { map, warnings } = readBbm(xml);
      expect(warnings).toEqual([]);
      expect(bricks(map).map((b) => [b.id, b.partNumber, b.displayArea.x, b.orientation])).toEqual(want);
      for (const l of map.layers) {
        expect(l.hullProperties).toEqual({ isVisible: false, hullColor: { kind: 'known', name: 'Black' }, hullThickness: 1 });
        if (name === 'v4' || name === 'v2') expect(l.transparency).toBe(100);
        if (l.type === 'grid' && name !== 'v8') expect(l.cellIndexFont.style).toBe('Regular');
      }
      const out = writeBbm(map);
      expect(out).toContain('<Version>9</Version>');
      expect(out).toContain('<HullProperties isVisible="false">');
      expect(bricks(readBbm(out).map)).toEqual(bricks(map));
    });
  }
});

describe('writeBbm with a huge run of line breaks in a text field', () => {
  it('finishes quickly and still reads back the same', () => {
    const base = readBbm(readFileSync(resolve(FIXTURES, 'tight-corner.bbm'), 'utf8')).map;
    const comment = `a${'\n'.repeat(1_000_000)}b`;
    const t = Date.now();
    const text = writeBbm({ ...base, comment });
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(readBbm(text).map.comment.replace(/\r\n/g, '\n')).toBe(comment);
  });
});
