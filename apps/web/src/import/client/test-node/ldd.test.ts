// @vitest-environment node
//
// LEGO Digital Designer models in the browser (lddReader.ts, lddMapping.ts,
// lddGeom.ts, prepareModel.ts) on shapes and files made here: LDD's own
// database is proprietary, so CI never sees it (parity.test.ts compares it
// with the converter, opt-in).

import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MapLibrary } from '@cld/parts-catalog/browser';
import { convertPart } from '../convert';
import { bakeLdd, readLDDGeom, readMaterials } from '../lddGeom';
import { LddMapping } from '../lddMapping';
import { readLDD } from '../lddReader';
import type { LddSource } from '../lddSource';
import { NeedsServer, prepareModel } from '../prepareModel';
import { toRgba } from '../rasterize';
import { makeIo } from './makeIo';
import { FolderLibrary } from './nodeHelpers';

const MINI = resolve(__dirname, 'fixtures/minilib');
const parts = new MapLibrary(new Map());

/** A .g box w × h × d LDD units from the origin, normals out, like LDD's (no UVs). */
function box(w: number, h: number, d: number): Uint8Array {
  const v: number[][] = [];
  const n: number[][] = [];
  const idx: number[] = [];
  const quad = (p: number[][], normal: number[]) => {
    const base = v.length;
    for (const q of p) {
      v.push(q);
      n.push(normal);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad([[0, h, 0], [0, h, d], [w, h, d], [w, h, 0]], [0, 1, 0]); // top (counter-clockwise from above: normal up)
  quad([[0, 0, 0], [w, 0, 0], [w, 0, d], [0, 0, d]], [0, -1, 0]);
  quad([[0, 0, 0], [0, h, 0], [w, h, 0], [w, 0, 0]], [0, 0, -1]);
  quad([[0, 0, d], [w, 0, d], [w, h, d], [0, h, d]], [0, 0, 1]);
  quad([[0, 0, 0], [0, 0, d], [0, h, d], [0, h, 0]], [-1, 0, 0]);
  quad([[w, 0, 0], [w, h, 0], [w, h, d], [w, 0, d]], [1, 0, 0]);
  const buf = new ArrayBuffer(16 + v.length * 24 + idx.length * 4);
  const dv = new DataView(buf);
  [0x31, 0x30, 0x47, 0x42].forEach((b, i) => dv.setUint8(i, b));
  dv.setUint32(4, v.length, true);
  dv.setUint32(8, idx.length, true);
  dv.setUint32(12, 0, true);
  let o = 16;
  for (const c of [...v.flat(), ...n.flat()]) {
    dv.setFloat32(o, c, true);
    o += 4;
  }
  for (const i of idx) {
    dv.setUint32(o, i, true);
    o += 4;
  }
  return new Uint8Array(buf);
}

const MATERIALS = '<?xml version="1.0"?><Materials><Material MatID="21" Red="180" Green="0" Blue="0" /><Material MatID="40" Red="238" Green="238" Blue="238" Alpha="128" /></Materials>';

const LXFML = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<LXFML versionMajor="5" versionMinor="0" name="Test &amp; model">
  <Bricks cameraRef="0">
    <Brick refID="0" designID="3022"><Part refID="0" designID="3022" materials="21,0"><Bone refID="0" transformation="1,0,0,0,1,0,0,0,1,0,0,0"/></Part></Brick>
    <Brick refID="1" designID="3022"><Part refID="1" designID="3022" materials="40"><Bone refID="1" transformation="0,0,-1,0,1,0,1,0,0,1.6,0,0"/></Part></Brick>
    <Brick refID="2" designID="73200"><Part refID="2" designID="973" materials="21"><Bone refID="2" transformation="1,0,0,0,1,0,0,0,1,0,1,0"/></Part><Part refID="3" designID="981" materials="21"><Bone refID="3" transformation="1,0,0,0,1,0,0,0,1,0,2,0"/></Part></Brick>
    <Brick refID="4" designID="77777"><Part refID="4" designID="77777" materials="1"/></Brick>
  </Bricks>
</LXFML>`;

function source(shapes: Record<string, Uint8Array>, mapping: string | null = null, hasAssets = true): LddSource & { asked: string[] } {
  const asked: string[] = [];
  return {
    hasAssets,
    asked,
    async shapes(ids) {
      asked.push(...ids);
      return new Map(ids.map((id) => [id, shapes[id] ?? null]));
    },
    async materials() {
      return MATERIALS;
    },
    async mapping() {
      return mapping;
    },
  };
}

describe('LDD files', () => {
  it('reads LXFML: column-major transforms, 25 LDU a unit, the first material, assemblies part by part', async () => {
    const r = await readLDD('test.lxfml', new TextEncoder().encode(LXFML));
    expect(r.ok).toBe(true);
    expect(r.lddAxes).toBe(true);
    expect(r.title).toBe('Test & model');
    expect(r.parts.map((p) => p.filename)).toEqual(['3022.21.dat', '3022.40.dat', '973.21.dat', '981.21.dat']);
    // "0,0,-1,0,1,0,1,0,0" lists columns: row-major it's [0 0 1; 0 1 0; -1 0 0].
    expect(r.parts[1]!.m).toEqual([0, 0, 1, 0, 1, 0, -1, 0, 0]);
    expect(r.parts[1]!.x).toBeCloseTo(40);
    expect(r.parts[3]!.y).toBeCloseTo(50);
  });

  it('reads the LXFML inside an .lxf, and says what’s wrong with a broken one', async () => {
    const lxf = makeIo([{ name: 'IMAGE100.PNG', bytes: new Uint8Array([1]) }, { name: 'LXFML', text: LXFML }], { password: null });
    expect((await readLDD('a.lxf', lxf)).parts).toHaveLength(4);
    expect((await readLDD('a.lxf', new Uint8Array([1, 2]))).error).toBe("This isn't an LDD model, or the file is damaged.");
    expect((await readLDD('a.lxf', makeIo([{ name: 'x.txt', text: 'x' }], { password: null }))).error).toBe('This LDD file has no model in it.');
    const bad = await readLDD('a.lxfml', new TextEncoder().encode('<LXFML><Bricks></LXFML>'));
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe("This isn't an LDD model, or the file is damaged.");
  });

  // The old formats, written by hand. The desktop's LDDReaderTest reads the
  // same files and expects the same parts.
  const bytes = (xml: string) => new TextEncoder().encode(xml);
  const scene = (version: string, body: string, brickSet = '') =>
    `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<LXFML versionMajor="${version}" versionMinor="0" name="Old hut">
  <Meta><Application name="LEGO Digital Designer" versionMajor="3" versionMinor="0"/>${brickSet && `<BrickSet version="${brickSet}"/>`}</Meta>
  <Scene cameraRefID="0"><Model>${body}</Model></Scene>
</LXFML>`;
  const part = (designID: string, more = '') => `<Part refID="0" designID="${designID}" materialID="21" ${more}/>`;
  /** Each part's file and place in LDD units, rounded, and where its own +X points. */
  const placed = async (xml: string, name = 'old.lxfml') => {
    const r = await readLDD(name, bytes(xml));
    expect(r.error).toBe('');
    const n = (v: number) => Math.round(v * 1000) / 1000 + 0;
    return r.parts.map((p) => [p.filename, n(p.x / 25), n(p.y / 25), n(p.z / 25), [p.m[0]!, p.m[3]!, p.m[6]!].map(n).join(' ')]);
  };

  it('reads version 4: a part turned about its axis and moved, in its group', async () => {
    const xml = scene(
      '4',
      `<Group refID="0" angle="90" ax="0" ay="1" az="0" tx="10" ty="0" tz="0">
        <Part refID="0" designID="3001" materialID="23" angle="0" ax="0" ay="1" az="0" tx="1" ty="2" tz="3"><SubMaterial surfaceID="1" materialID="24"/><Decoration surfaceID="1" decorationID="55660"/></Part>
        <Part refID="1" designID="3022" materialID="21" angle="90" ax="0" ay="1" az="0" tx="0" ty="0" tz="0"/>
        <Joint type="hinge"><GroupRef groupRef="0"/></Joint>
      </Group>
      <Group refID="1"><Part refID="2" designID="3814" materialID="1" assemblyRefID="0" assemblyID="76382"/><Part refID="3" designID="3818" materialID="1" assemblyRefID="0" assemblyID="76382" angle="180" ax="0" ay="0" az="2" tx="-0.22"/></Group>`,
    );
    const want = [
      ['3001.23.dat', 13, 2, -1, '0 0 -1'],
      ['3022.21.dat', 10, 0, 0, '-1 0 0'],
      ['3814.1.dat', 0, 0, 0, '1 0 0'],
      ['3818.1.dat', -0.22, 0, 0, '-1 0 0'],
    ];
    expect(await placed(xml)).toEqual(want);
    const lxf = await readLDD('old.lxf', makeIo([{ name: 'LXFML', text: xml }], { password: null }));
    expect([lxf.title, lxf.parts.length]).toEqual(['Old hut', 4]);
    // The same model as version 5 has it.
    const five = await placed(`<LXFML versionMajor="5" versionMinor="0"><Bricks>
      <Brick designID="3001"><Part designID="3001" materials="23,24"><Bone transformation="0,0,-1,0,1,0,1,0,0,13,2,-1"/></Part></Brick>
      <Brick designID="3022"><Part designID="3022" materials="21"><Bone transformation="-1,0,0,0,1,0,0,0,-1,10,0,0"/></Part></Brick>
      <Brick designID="76382"><Part designID="3814" materials="1"><Bone transformation="1,0,0,0,1,0,0,0,1,0,0,0"/></Part><Part designID="3818" materials="1"><Bone transformation="-1,0,0,0,-1,0,0,0,1,-0.22,0,0"/></Part></Brick>
    </Bricks></LXFML>`);
    expect(five).toEqual(want);
  });

  it('version 4: a flexible part once, and parts whose zero moved with the brick set', async () => {
    const flex = [0, 1, 2].map((i) => part('76279', `flexRefID="5" controlPoint="${i}" tx="${i}"`)).join('');
    expect(await placed(scene('4', `<Group>${flex}</Group>`))).toEqual([['76279.21.dat', 0, 0, 0, '1 0 0']]);
    const moved = `<Group>${part('30499', 'angle="180" ax="0" ay="1" az="0" tx="4"')}${part('2460')}${part('3788')}</Group>`;
    const xs = async (set: string) => (await placed(scene('4', moved, set))).map((p) => p[1]);
    expect(await xs('37')).toEqual([4.8, -0.8, -0.8]);
    expect(await xs('38.2')).toEqual([4, -0.8, -0.8]);
    expect(await xs('38.11.2')).toEqual([4, 0, -0.8]);
    expect(await xs('39')).toEqual([4, 0, 0]);
    expect(await xs('')).toEqual([4, 0, 0]);
  });

  it('knows a renumbered part by its new number, in every version', async () => {
    expect(await placed(scene('4', `<Group>${part('88513')}${part('constructor')}</Group>`))).toEqual([
      ['53451.21.dat', 0, 0, 0, '1 0 0'],
      ['constructor.21.dat', 0, 0, 0, '1 0 0'],
    ]);
    expect(await placed(LXFML.replaceAll('"77777" materials="1"/>', '"46212" materials="1"><Bone transformation="1,0,0,0,1,0,0,0,1,1,0,0"/></Part>').replaceAll('77777', '46212'))).toContainEqual(['2454.1.dat', 1, 0, 0, '1 0 0']);
  });

  it('version 5: parts whose zero moved since their brick set, in their own frame', async () => {
    const IDENTITY = '1,0,0,0,1,0,0,0,1,0,0,0';
    const file = (set: string, ids: string[], at = IDENTITY) =>
      `<LXFML versionMajor="5" versionMinor="0"><Meta>${set && `<BrickSet version="${set}"/>`}</Meta><Bricks>${ids.map((id) => `<Brick designID="${id}"><Part designID="${id}" materials="1"><Bone transformation="${at}"/></Part></Brick>`).join('')}</Bricks></LXFML>`;
    const moved = [
      '32059 0 -0.4',
      '30249 0 -0.4',
      '3896 0.96 0',
      '6088 0.105 0',
      '6131 0.367 0.097',
      '30105 -0.11 0',
      '30114 0.174 0',
      '30124 0.129 0',
      '30138 0.204 0',
      '30167 0.239 0',
      '30172 0.193 0.05',
      '30273 0.96 0',
      '30325 0.263 0',
      '30408 0.27 0',
      '40238 0.17 0',
      '71966 0.128 0',
      '85945 0.14 0.002',
      '87556 -0.054 0',
    ];
    const ids = moved.map((m) => m.split(' ')[0]!);
    const yz = async (set: string) => (await placed(file(set, ids))).map((p) => `${String(p[0]).split('.')[0]} ${p[2]} ${p[3]}`);
    const still = ids.map((id) => `${id} 0 0`);
    expect(await yz('68')).toEqual(moved);
    for (const set of ['68.1', '69', '279', '279.0']) expect(await yz(set), set).toEqual([...still.slice(0, 2), ...moved.slice(2)]);
    for (const set of ['', '0', '279.1', '280', '2670']) expect(await yz(set), set).toEqual(still);
    // Turned half around: the move turns along. An assembly's part moves too.
    expect(await placed(file('60', ['32059'], '-1,0,0,0,1,0,0,0,-1,5,0,5'))).toEqual([['32059.1.dat', 5, 0, 5.4, '-1 0 0']]);
    const pair = '<Part designID="3001" materials="1"><Bone transformation="' + IDENTITY + '"/></Part><Part designID="30124" materials="1"><Bone transformation="' + IDENTITY + '"/></Part>';
    expect((await placed(`<LXFML versionMajor="5"><Meta><BrickSet version="228"/></Meta><Bricks><Brick designID="1">${pair}</Brick></Bricks></LXFML>`)).map((p) => p[2])).toEqual([0, 0.129]);
    // These two lean about their own X: +Y (up) goes towards +Z.
    const lean = await readLDD('lean.lxfml', bytes(file('279', ['6131', '30172'])));
    expect(lean.parts.map((p) => Math.round((Math.atan2(p.m[7]!, p.m[4]!) * 180) / Math.PI))).toEqual([15, 9]);
  });

  it('version 5: a bone given as an angle and an axis instead of a matrix', async () => {
    const at = (bone: string) => `<Brick designID="3001"><Part designID="3001" materials="21"><Bone refID="0" ${bone}/></Part></Brick>`;
    const xml = `<LXFML versionMajor="5" versionMinor="0"><Bricks>${at('angle="90" ax="0" ay="1" az="0" tx="1" ty="2" tz="3"')}${at('transformation="0,0,-1,0,1,0,1,0,0,1,2,3"')}${at('angle="90" ax="0" ay="0" az="0" tx="4" ty="0" tz="0"')}${at('')}</Bricks></LXFML>`;
    const got = await placed(xml);
    expect(got).toEqual([
      ['3001.21.dat', 1, 2, 3, '0 0 -1'],
      ['3001.21.dat', 1, 2, 3, '0 0 -1'], // the same place, as a matrix
      ['3001.21.dat', 4, 0, 0, '1 0 0'], // no axis: no turn
    ]);
  });

  it('reads version 3: today’s numbers, the track that came with a curve or a point, whole figures', async () => {
    const got = await placed(
      scene(
        '3',
        `<Group>${part('3001')}${part('2865', 'tx="100"')}${part('2867')}${part('75541', 'tz="100"')}${part('75542', 'tz="200"')}
        <Part refID="1" designID="3819" materialID="1" assemblyID="76382" assemblyRefID="0" tx="50"/><Part refID="2" designID="3814" materialID="1" assemblyID="76382" assemblyRefID="0"/></Group>`,
      ),
    );
    expect(got).toEqual([
      ['3001.21.dat', 0, 0, 0, '1 0 0'],
      ['74746.21.dat', 100, 0, 0, '1 0 0'],
      ['74747.21.dat', 0, 0, 0, '1 0 0'],
      ['74747.21.dat', 2.802, 0, -13.287, '0.924 0 0.383'],
      ['75541.21.dat', 0, 0, 100, '1 0 0'],
      ['74747.21.dat', 18.4, 0, 62.4, '-1 0 0'],
      ['74746.21.dat', 0, 0, 74.4, '1 0 0'],
      ['75542.21.dat', 0, 0, 200, '1 0 0'],
      ['74747.21.dat', -10.304, 0, 174.948, '0.924 0 -0.383'],
      ['74746.21.dat', 0, 0, 174.4, '1 0 0'],
      ['3814.1.dat', 50, 0, 0, '1 0 0'],
      ['3818.1.dat', 49.78, 0.91, 0, '0.983 -0.182 0'],
      ['3819.1.dat', 51.02, 0.91, 0, '0.983 0.182 0'],
      ['3820.199.dat', 49.522, 0.67, 0.683, '0.985 -0.174 0'],
      ['3820.199.dat', 51.278, 0.67, 0.683, '0.985 0.174 0'],
    ]);
  });

  it('version 3: the parts of an assembly LDD can’t convert stay where the file has them, and none goes missing unsaid', async () => {
    const inAssembly = (designID: string, ref: number, id: number, tx: number) => `<Part refID="1" designID="${designID}" materialID="21" assemblyID="${id}" assemblyRefID="${ref}" tx="${tx}"/>`;
    const xml = scene(
      '3',
      `<Group tx="1">${inAssembly('3022', 0, 73983, 2)}${inAssembly('99999', 0, 73983, 3)}
      ${inAssembly('3829', 1, 73081, 4)}${inAssembly('3828', 1, 73081, 5)}${inAssembly('3001', 1, 73081, 6)}${inAssembly('3829', 2, 73081, 7)}</Group>`,
    );
    expect(await placed(xml)).toEqual([
      ['3829.21.dat', 6, 0, 0, '1 0 0'], // 3828 stood for the whole steering wheel ...
      ['3828.26.dat', 6.4, 1.216, -0.23, '1 0 0'],
      ['3022.21.dat', 3, 0, 0, '1 0 0'],
      ['99999.21.dat', 4, 0, 0, '1 0 0'],
      ['3001.21.dat', 7, 0, 0, '1 0 0'], // ... but not for a part it doesn't have
      ['3829.21.dat', 8, 0, 0, '1 0 0'], // another assembly, without a 3828
    ]);
    // A shape nobody knows is named, like any other.
    const shapes = Object.fromEntries(['3022', '3828', '3829', '3001'].map((id) => [id, box(1.6, 0.32, 1.6)]));
    const made = await prepareModel('old.lxfml', bytes(xml), { source: null, ldd: source(shapes), parts });
    expect(made.warnings).toEqual(['LDD has no shape for 1 brick(s), so they’re left out: 99999.']);
    expect(made.stats).toEqual({ ldrawResolved: 0, lddRendered: 5, unresolved: 1 });
  });

  it('version 3: the two halves of an old curve meet, as two of today’s do', async () => {
    const l = new LddMapping().toLDraw(await readLDD('old.lxfml', bytes(scene('3', `<Group>${part('2867')}</Group>`))));
    expect(l.parts.map((p) => p.filename)).toEqual(['74747.dat', '74747.dat']);
    // Both lie on the 40-stud circle of the 9V curve, 22.5 degrees apart.
    const [a, b] = l.parts;
    expect(Math.hypot(a!.x - b!.x, a!.z - b!.z) / 20).toBeCloseTo(80 * Math.sin(Math.PI / 16), 1);
    expect(a!.y).toBeCloseTo(b!.y);
  });

  it('reads version 2, and version 2.1 with its groups in groups, turned about their pivots', async () => {
    expect(await placed(scene('2', `<Group tx="1">${part('2867', 'tz="2"')}</Group>`))).toEqual([['2867.21.dat', 1, 0, 2, '1 0 0']]);
    const xml = `<LXFML majorVersion="2" minorVersion="1"><Models><Model angle="0" ax="0" ay="0" az="1" x="100" y="0" z="0">
      <Brick brickID="3001" materialID="23" angle="180" ax="0" ay="1" az="0" x="1" y="2" z="3"><SubBrick surfaceID="0" materialID="24"/></Brick>
      <Group angle="90" ax="0" ay="1" az="0" x="10" y="0" z="0" rotPivW="1" rotPivX="1" rotPivY="0" rotPivZ="0">
        <Group angle="90" ax="0" ay="1" az="0" x="0" y="5" z="0"><Brick brickID="3022" angle="0" x="1" y="0" z="0"><SubBrick surfaceID="1" materialID="5"/><SubBrick surfaceID="0" materialID="26"/></Brick></Group>
        <Brick brickID="3022" materialID="1" x="1" y="0" z="0"/>
      </Group>
    </Model></Models></LXFML>`;
    expect(await placed(xml)).toEqual([
      ['3001.23.dat', 101, 2, 3, '-1 0 0'],
      ['3022.26.dat', 110, 5, 1, '-1 0 0'],
      ['3022.1.dat', 111, 0, 0, '0 0 -1'], // on the pivot: it only turns
    ]);
  });

  it('says which version it can’t read, and only then', async () => {
    const message = (v: number) =>
      `This model is in version ${v} of LEGO Digital Designer's format, which can't be read here (versions 2 to 5 can). ` +
      'If LEGO Digital Designer 4.3 opens it, save it again there and import that file.';
    const opts = { source: null, ldd: source({}), parts };
    const group = `<Group>${part('3001')}</Group>`;
    for (const v of [1, 6]) expect((await prepareModel('odd.lxfml', bytes(scene(String(v), group)), opts)).error).toBe(`Could not read odd.lxfml: ${message(v)}`);
    // Nothing in it: empty, whatever its version. Bricks as today's: read.
    for (const v of ['1', '4']) expect((await prepareModel('empty.lxfml', bytes(scene(v, '<Group/>')), opts)).error).toBe('The model is empty.');
    for (const v of ['1', '4', '6']) expect((await readLDD('bricks.lxfml', bytes(LXFML.replace('versionMajor="5"', `versionMajor="${v}"`)))).parts).toHaveLength(4);
  });

  it('damaged old files: an answer for every cut, every odd number and groups without end', async () => {
    const DAMAGED = "This isn't an LDD model, or the file is damaged.";
    const xml = scene('4', `<Group tx="1">${part('3001', 'angle="90" tx="2"')}</Group>`, '114');
    for (let n = 0; n < xml.length; n++) expect((await readLDD('cut.lxfml', bytes(xml.slice(0, n)))).error).toBe(DAMAGED);
    expect(await placed(scene('4', `<Group tx="nan">${part('3001', 'angle="1e999" ax="x" tx="inf" ty="-1e999" tz="2"')}</Group>`))).toEqual([['3001.21.dat', 0, 0, 2, '1 0 0']]);
    const deep = (n: number) => bytes(scene('4', '<Group tx="1">'.repeat(n) + part('3001') + '</Group>'.repeat(n)));
    expect((await readLDD('deep.lxfml', deep(100))).parts[0]!.x).toBeCloseTo(2500);
    expect((await readLDD('deep.lxfml', deep(100_000))).error).toBe(DAMAGED);
  });

  it('a broken attribute or character means a damaged file, as on the desktop, not a part left out', async () => {
    const DAMAGED = "This isn't an LDD model, or the file is damaged.";
    const file = (more: string) => bytes(scene('4', `<Group><!-- a & b < c -->${part('3001', more)}</Group>`));
    expect((await readLDD('fine.lxfml', file(`name='Bill &amp; "Ben" &#233; > é'`))).parts).toHaveLength(1);
    for (const more of ['tx="1" tx="2"', 'tx=1', 'tx', 'tx="1"ty="2"', 'name="a & b"', 'name="<"', 'name="\u0001"', '="1"']) expect((await readLDD('broken.lxfml', file(more))).error, more).toBe(DAMAGED);
    const cut = file('name="é"').filter((b) => b !== 0xc3); // half a letter: not UTF-8
    expect((await readLDD('broken.lxfml', cut)).error).toBe(DAMAGED);
  });

  it('reads a .g brick shape and keeps the outlines of its top', () => {
    const g = readLDDGeom(box(1.6, 0.32, 1.6));
    expect(g.ok).toBe(true);
    expect(g.tri.length / 9).toBe(12);
    // 25 LDU a unit: the box is 40 LDU (2 studs) across.
    expect(Math.max(...g.tri.filter((_, i) => i % 3 === 0))).toBeCloseTo(40);
    // The top's four sides; its diagonal is flat, so it's left out.
    expect(g.edge.length / 6).toBe(4);
    expect(readLDDGeom(new Uint8Array(8)).error).toMatch(/too small/);
    expect(readLDDGeom(new Uint8Array(20)).error).toMatch(/magic/);
  });

  it('bakes each brick from its shape, painted from Materials.xml, and counts what’s missing', async () => {
    const r = await readLDD('test.lxfml', new TextEncoder().encode(LXFML));
    const baked = bakeLdd(r, new Map([['3022', box(1.6, 0.32, 1.6)]]), readMaterials(MATERIALS));
    expect(baked.rendered).toBe(2);
    expect(baked.skipped).toBe(2);
    expect(baked.errors).toEqual(['missing .g for designID 973', 'missing .g for designID 981']);
    expect(baked.mesh.triColor[0]! & 0xff).toBe(255);
    expect(baked.mesh.triColor[12]! & 0xff).toBe(128);
  });

  it('maps LDD to LDraw with ldraw.xml, and finds the built-in train track without one', async () => {
    const m = new LddMapping();
    expect(m.load('<LDrawMapping><Material ldraw="4" lego="21"/><Brick ldraw="3022.dat" lego="3022"/><Brick ldraw="3022b.dat" lego="3022"/><Transformation ldraw="3022.dat" tx="0" ty="0" tz="0" ax="0" ay="1" az="0" angle="0"/></LDrawMapping>')).toBe(true);
    const r = await readLDD('test.lxfml', new TextEncoder().encode(LXFML));
    const l = m.toLDraw(r);
    expect(l.lddAxes).toBe(false);
    expect(l.parts[0]).toMatchObject({ filename: '3022b.dat', colorCode: 4, aliases: ['3022.dat'] });
    // LDraw is -Y up: y and z flip.
    expect(l.parts[3]!.y).toBeCloseTo(-50);
    expect(new LddMapping().partFor('53401')).toBe('53401.dat');
    expect(new LddMapping().transformFor('74746.dat').exists).toBe(true);
  });

  it('draws an LDD model from LDD’s shapes, its title kept, and makes it into a part', async () => {
    const src = source({ '3022': box(1.6, 0.32, 1.6), '973': box(1.6, 0.96, 0.8), '981': box(0.4, 0.4, 0.4) });
    const part = await prepareModel('test.lxfml', new TextEncoder().encode(LXFML), { source: null, ldd: src, parts });
    expect(part.error).toBe('');
    expect(part.kindLabel).toBe('LDD import');
    expect(part.title).toBe('Test & model');
    expect(part.stats).toEqual({ ldrawResolved: 0, lddRendered: 4, unresolved: 0 });
    expect(part.sprite!.width).toBe(part.widthStuds * 32);
    expect(new Set(src.asked)).toEqual(new Set(['3022', '973', '981']));
    // The red plate shows, lit from above.
    expect(toRgba(part.sprite!).some((v, i) => i % 4 === 0 && v > 150)).toBe(true);
    const made = convertPart(part, { quarterTurns: 0, align: '', nudge: [0, 0], drop: [], name: '', designer: '', designerUrl: '', author: 'A' }, { name: 'test.lxfml', lastModified: null, format: 'ldd' }, '2026-11-20');
    expect(made.xml).toContain('format="ldd"');
    expect(made.displayName).toBe('Test & model');
  });

  it('without LDD’s database, draws the LDraw model ldraw.xml makes of it, or hands it to the server', async () => {
    const mapping = '<LDrawMapping><Brick ldraw="box2.dat" lego="3022"/></LDrawMapping>';
    const part = await prepareModel('test.lxfml', new TextEncoder().encode(LXFML), { source: new FolderLibrary(MINI), ldd: source({}, mapping, false), parts });
    expect(part.error).toBe('');
    expect(part.kindLabel).toBe('LDD import');
    expect(part.stats.ldrawResolved).toBe(2);
    await expect(prepareModel('test.lxfml', new TextEncoder().encode(LXFML), { source: new FolderLibrary(MINI), ldd: source({}, null, false), parts })).rejects.toBeInstanceOf(NeedsServer);
    await expect(prepareModel('test.lxfml', new TextEncoder().encode(LXFML), { source: null, ldd: source({}, mapping, false), parts })).rejects.toBeInstanceOf(NeedsServer);
  });

  it('a model LDD has no shapes for says so', async () => {
    const part = await prepareModel('test.lxfml', new TextEncoder().encode(LXFML), { source: null, ldd: source({}), parts });
    expect(part.error).toBe('LDD’s brick database on this site has no geometry for this model.');
    expect(part.warnings[0]).toBe('LDD has no shape for 3 brick(s), so they’re left out: 3022 (2 times), 973, 981.');
  });
});
