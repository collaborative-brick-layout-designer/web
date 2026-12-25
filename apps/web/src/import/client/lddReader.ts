// LEGO Digital Designer models: the desktop's readLDD (src/import/ldd/
// LDDReader.cpp). An .lxf is a ZIP holding the LXFML document (named
// LXFML, else any .lxfml); an .lxfml is the document itself. Each brick
// becomes a reference "<designID>.<material>.dat" in LDD's own axes (+Y
// up), 25 LDU to an LDD unit, its first bone's transform (stored column-
// major, made row-major here). An assembly (a minifigure's parts) places
// each part on its own.
//
// LXFML versions 2 to 5 are read (the format's version, not LDD's own).
// Version 5 is as above. Version 2 to 4 (LDD up to 4.1) has its parts in
// <Scene>/<Model>/<Group>, and version 2.1 has <Models> with groups in
// groups; both place a part in its group.

import { completeBaseName } from './prepare';
import { axisAngle, mul, type Mat3 } from './lddMapping';
import { emptyRead, type LDrawPartRef, type LDrawReadResult } from './ldrawReader';
import { scanXml, xmlDouble, xmlInt } from './xmlScan';
import { SafeZip } from './zip';

const LDD_TO_LDU = 25;
const DAMAGED = "This isn't an LDD model, or the file is damaged.";
const unreadableVersion = (version: number) =>
  `This model is in version ${version} of LEGO Digital Designer's format, which can't be read here (versions 2 to 5 can). ` +
  'If LEGO Digital Designer 4.3 opens it, save it again there and import that file.';
/** Deeper groups than anyone builds: a damaged file. */
const MAX_GROUP_DEPTH = 1000;
const MAX_MODEL_BYTES = 64 * 1024 * 1024;

interface LddTransform {
  m: Mat3;
  t: [number, number, number];
  ok: boolean;
}

type Attrs = Map<string, string>;

/** A number, or 0 when it isn't one (or is too big for one). */
function number(v: string | undefined): number {
  const n = xmlDouble(v);
  return Number.isFinite(n) ? n : 0;
}

function parseTransform(s: string | undefined): LddTransform {
  const parts = (s ?? '').split(',');
  if (parts.length < 12) return { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], ok: false };
  const col = parts.slice(0, 9).map(number);
  return {
    m: [col[0]!, col[3]!, col[6]!, col[1]!, col[4]!, col[7]!, col[2]!, col[5]!, col[8]!],
    t: [number(parts[9]), number(parts[10]), number(parts[11])],
    ok: true,
  };
}

/** A 32-bit whole number, or 0 when it isn't one. */
function int(a: Attrs, name: string): number {
  const n = xmlInt(a.get(name)) ?? 0;
  return n === (n | 0) ? n : 0;
}

/** `inner`, given in the frame `outer` puts it in. */
function within(outer: LddTransform, inner: LddTransform): LddTransform {
  const m = outer.m;
  const [x, y, z] = inner.t;
  return {
    m: mul(m, inner.m),
    t: [m[0]! * x + m[1]! * y + m[2]! * z + outer.t[0], m[3]! * x + m[4]! * y + m[5]! * z + outer.t[1], m[6]! * x + m[7]! * y + m[8]! * z + outer.t[2]],
    ok: outer.ok && inner.ok,
  };
}

/** `angle` degrees about (ax, ay, az), then a move. */
function turned(ax: number, ay: number, az: number, angle: number, x: number, y: number, z: number): LddTransform {
  return { m: axisAngle(ax, ay, az, (angle * Math.PI) / 180), t: [x, y, z], ok: true };
}

/** angle ax ay az tx ty tz: a Group or Part in a <Scene>, and some Bones. About +Y when no axis is given. */
function readTurn(a: Attrs): LddTransform {
  const n = (name: string) => number(a.get(name));
  return turned(n('ax'), a.has('ay') ? n('ay') : 1, n('az'), n('angle'), n('tx'), n('ty'), n('tz'));
}

/**
 * angle ax ay az x y z: a Model, Group or Brick in <Models>. It turns about
 * its pivot point (rotPivX rotPivY rotPivZ), which stays where it was.
 */
function readPivotTurn(a: Attrs): LddTransform {
  const n = (name: string) => number(a.get(name));
  const p = [n('rotPivX'), n('rotPivY'), n('rotPivZ')] as const;
  return within(turned(n('ax'), n('ay'), n('az'), n('angle'), n('x') + p[0], n('y') + p[1], n('z') + p[2]), turned(0, 1, 0, 0, -p[0], -p[1], -p[2]));
}

function readBone(a: Attrs): LddTransform | null {
  if (a.has('transformation')) return parseTransform(a.get('transformation'));
  return a.has('angle') || a.has('tx') ? readTurn(a) : null;
}

const OWN = 0;
const HANDS = -1;
/**
 * Version 3 knew some parts by other numbers, or drew them another way
 * around, than LDD's bricks do now. Each such part is replaced by all of its
 * rows: today's part, turned by `angle` about the axis and moved, in the old
 * part's own frame.
 * [was, in an assembly, now, material, ax, ay, az, angle, x, y, z]
 */
const VERSION3_PARTS: [string, boolean, string, number, number, number, number, number, number, number, number][] = [
  ['2377', false, '60032', OWN, 0, 1, 0, 0, 0, 0, 0],
  ['2920', false, '2920', OWN, 0, 1, -1, 180, 0, 0, 0],
  ['70358', false, '70358', 26, 0, 1, 0, 90, 0, 0, 0],
  // 9V train track. A curve was two of today's, and a point had the curve
  // and the straight after it.
  ['2865', false, '74746', OWN, 0, 1, 0, 0, 0, 0, 0],
  ['2867', false, '74747', OWN, 0, 1, 0, 0, 0, 0, 0],
  ['2867', false, '74747', OWN, 0, 1, 0, -22.5, 2.8021, 0, -13.2869],
  ['75541', false, '75541', OWN, 0, 1, 0, 0, 0, 0, 0],
  ['75541', false, '74747', OWN, 0, 1, 0, 180, 18.4, 0, -37.6],
  ['75541', false, '74746', OWN, 0, 1, 0, 0, 0, 0, -25.6],
  ['75542', false, '75542', OWN, 0, 1, 0, 0, 0, 0, 0],
  ['75542', false, '74747', OWN, 0, 1, 0, 22.5, -10.3041, 0, -25.0522],
  ['75542', false, '74746', OWN, 0, 1, 0, 0, 0, 0, -25.6],
  // Assemblies: one part stood for the whole of it.
  ['3828', true, '3829', 21, 0, 1, 0, 0, 0, 0, 0], // steering wheel
  ['3828', true, '3828', 26, 1, 0, 0, 55, 0.4, 1.216, -0.23],
  ['3819', true, '3814', OWN, 0, 1, 0, 0, 0, 0, 0], // minifigure: torso, arms, hands
  ['3819', true, '3818', OWN, 0, 0, 1, -10.5, -0.22, 0.91, 0],
  ['3819', true, '3819', OWN, 0, 0, 1, 10.5, 1.02, 0.91, 0],
  ['3819', true, '3820', HANDS, 0, 0, 1, -10, -0.478, 0.67, 0.683],
  ['3819', true, '3820', HANDS, 0, 0, 1, 10, 1.278, 0.67, 0.683],
  ['3816', true, '3816', OWN, 0, 1, 0, 0, 0, 0, 0], // legs and hips
  ['3816', true, '3815', OWN, 0, 1, 0, 0, 0, 1.6, 0],
  ['3816', true, '3817', OWN, 0, 1, 0, 0, 0.8, 0, 0],
  ['4106', true, '73092', 26, 0, 1, 0, 0, 0, 0, 0],
  ['57878', true, '74784', 26, 0, 1, 0, 0, 0, 0, 0],
  ['4593', true, '4592', 26, 0, 1, 0, 0, 0, 0, 0], // lever
  ['4593', true, '4593', 26, 0, 1, 0, 0, 0, 0.42, 0],
];

/**
 * Version 4 with a brick set before this one: these parts' own zero was a
 * stud further along X than it is now.
 */
const VERSION4_SHIFTS = new Map<string, [number, number]>([
  ['30363', [38, 0]],
  ['30499', [38, 0]],
  ['2460', [38, 3]],
  ['3788', [39, 0]],
]);
/**
 * Version 5 with a brick set up to and including `lastSet`: these parts' own
 * zero moved since, along Y (up) and Z, and two of them lean about X now.
 */
const VERSION5_SHIFTS = new Map([
  ['32059', { lastSet: 68, angle: 0, y: 0, z: -0.4 }],
  ['30249', { lastSet: 68, angle: 0, y: 0, z: -0.4 }],
  ['3896', { lastSet: 279, angle: 0, y: 0.96, z: 0 }],
  ['6088', { lastSet: 279, angle: 0, y: 0.105, z: 0 }],
  ['6131', { lastSet: 279, angle: 15, y: 0.367, z: 0.097 }],
  ['30105', { lastSet: 279, angle: 0, y: -0.11, z: 0 }],
  ['30114', { lastSet: 279, angle: 0, y: 0.174, z: 0 }],
  ['30124', { lastSet: 279, angle: 0, y: 0.1285, z: 0 }],
  ['30138', { lastSet: 279, angle: 0, y: 0.204, z: 0 }],
  ['30167', { lastSet: 279, angle: 0, y: 0.239, z: 0 }],
  ['30172', { lastSet: 279, angle: 9, y: 0.193, z: 0.05 }],
  ['30273', { lastSet: 279, angle: 0, y: 0.96, z: 0 }],
  ['30325', { lastSet: 279, angle: 0, y: 0.263, z: 0 }],
  ['30408', { lastSet: 279, angle: 0, y: 0.27, z: 0 }],
  ['40238', { lastSet: 279, angle: 0, y: 0.17, z: 0 }],
  ['71966', { lastSet: 279, angle: 0, y: 0.128, z: 0 }],
  ['85945', { lastSet: 279, angle: 0, y: 0.14, z: 0.002 }],
  ['87556', { lastSet: 279, angle: 0, y: -0.054, z: 0 }],
]);
/**
 * Parts that got a new number, whatever version the file is in: LDD's bricks
 * have no shape under the old one.
 */
const RENUMBERED = new Map([
  ['46212', '2454'],
  ['82610', '4034'],
  ['30007', '4215'],
  ['60700', '6015'],
  ['32239', '6588'],
  ['71842', '22667'],
  ['41070', '32008'],
  ['64871', '32278'],
  ['45173', '42060'],
  ['88513', '53451'],
  ['61988', '53788'],
  ['60677', '55676'],
  ['59577', '57558'],
  ['86209', '60601'],
  ['86210', '60603'],
  ['63153', '61804'],
  ['63021', '62699'],
  ['57722', '71986'],
  ['89500', '85961'],
  ['88701', '87777'],
  ['52035', '89536'],
  ['47577', '93565'],
]);

async function lxfmlOf(name: string, bytes: Uint8Array): Promise<{ xml: string | null; error: string }> {
  if (name.toLowerCase().endsWith('.lxfml')) return { xml: new TextDecoder().decode(bytes), error: '' };
  const zip = new SafeZip(bytes);
  if (!zip.valid) return { xml: null, error: DAMAGED };
  const entry = zip.find('LXFML', true) ?? zip.entries.find((e) => !e.isDir && e.name.toLowerCase().endsWith('.lxfml'));
  if (!entry) return { xml: null, error: 'This LDD file has no model in it.' };
  try {
    return { xml: new TextDecoder().decode(await zip.read(entry, MAX_MODEL_BYTES)), error: '' };
  } catch {
    return { xml: null, error: DAMAGED };
  }
}

export async function readLDD(name: string, bytes: Uint8Array): Promise<LDrawReadResult> {
  const out = emptyRead();
  out.lddAxes = true;
  const lower = name.toLowerCase();
  if (!lower.endsWith('.lxf') && !lower.endsWith('.lxfml')) {
    out.error = DAMAGED;
    return out;
  }
  const { xml, error } = await lxfmlOf(name, bytes);
  if (xml === null) {
    out.error = error;
    return out;
  }
  const scan = scanXml(xml);
  const tags = scan.tags;
  const place = (number: string, matId: number, at: LddTransform | null) => {
    if (!at?.ok || !number) return;
    const designID = RENUMBERED.get(number) ?? number;
    const ref: LDrawPartRef = {
      colorCode: matId > 0 ? matId : 1,
      x: at.t[0] * LDD_TO_LDU,
      y: at.t[1] * LDD_TO_LDU,
      z: at.t[2] * LDD_TO_LDU,
      m: [...at.m],
      filename: matId > 0 ? `${designID}.${matId}.dat` : `${designID}.dat`,
    };
    out.parts.push(ref);
  };
  let version = 0; // 0 when the file has none
  let known = true;
  let brickSet: [number, number] = [0, 0];
  let unreadable = false; // parts in a version we don't know
  let inScene = false;
  let inModels = false;
  let groups: LddTransform[] = []; // the open Models and Groups, multiplied

  // Version 3: the other parts of assemblies, and the parts that came with
  // the one that stood for the whole ("assembly/designID").
  let assemblyParts: { key: string; designID: string; material: number; at: LddTransform }[] = [];
  const brought = new Set<string>();

  const placeScenePart = (a: Attrs) => {
    // A flexible part is listed once for each point along it.
    if (int(a, 'controlPoint') > 0) return;
    const designID = a.get('designID') ?? '';
    const material = int(a, 'materialID');
    let at = within(groups[groups.length - 1]!, readTurn(a));
    if (version === 3) {
      const inAssembly = int(a, 'assemblyID') !== 0;
      const rows = VERSION3_PARTS.filter((p) => p[0] === designID && p[1] === inAssembly);
      const assembly = `${a.get('assemblyRefID') ?? ''}/${a.get('assemblyID') ?? ''}/`;
      for (const [, , now, mat, ...turn] of rows) {
        place(now, mat === OWN ? material : mat === HANDS ? (material === 1 ? 199 : 24) : mat, within(at, turned(...turn)));
        if (inAssembly) brought.add(assembly + now);
      }
      if (rows.length) return;
      if (inAssembly) {
        assemblyParts.push({ key: assembly + designID, designID, material, at });
        return;
      }
    }
    if (version === 4 && brickSet[0] > 0) {
      const before = VERSION4_SHIFTS.get(designID);
      if (before && (brickSet[0] < before[0] || (brickSet[0] === before[0] && brickSet[1] < before[1]))) at = within(at, turned(0, 1, 0, 0, -0.8, 0, 0));
    }
    place(designID, material, at);
  };

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i]!;
    const isGroup = tag.name === 'Model' || tag.name === 'Group';
    if (tag.kind === 'end') {
      if (tag.name === 'Scene') {
        inScene = false;
        // Kept where the file has them, but for those that came with the
        // part that stood for the whole.
        for (const p of assemblyParts) if (!brought.has(p.key)) place(p.designID, p.material, p.at);
        assemblyParts = [];
      }
      else if (tag.name === 'Models') inModels = false;
      else if (isGroup && (inScene || inModels) && groups.length > 1) groups.pop();
      continue;
    }
    if (tag.name === 'LXFML') {
      out.title = tag.attrs.get('name') ?? '';
      if (!out.title) out.title = completeBaseName(name);
      version = int(tag.attrs, tag.attrs.get('versionMajor') ? 'versionMajor' : 'majorVersion');
      known = version === 0 || (version >= 2 && version <= 5);
      continue;
    }
    if (tag.name === 'BrickSet') {
      const [major, minor] = (tag.attrs.get('version') ?? '').split('.');
      brickSet = [xmlInt(major) ?? 0, xmlInt(minor) ?? 0];
      continue;
    }
    if (tag.name === 'Scene' || tag.name === 'Models') {
      inScene = known && tag.kind === 'start' && tag.name === 'Scene';
      inModels = known && tag.kind === 'start' && tag.name === 'Models';
      groups = [turned(0, 1, 0, 0, 0, 0, 0)];
      continue;
    }
    if ((inScene || inModels) && isGroup) {
      if (tag.kind === 'empty') continue;
      if (groups.length > MAX_GROUP_DEPTH) {
        out.error = DAMAGED;
        return out;
      }
      groups.push(within(groups[groups.length - 1]!, inScene ? readTurn(tag.attrs) : readPivotTurn(tag.attrs)));
      continue;
    }
    if (inScene) {
      if (tag.name === 'Part') placeScenePart(tag.attrs);
      continue;
    }
    if (inModels) {
      if (tag.name !== 'Brick') continue;
      let material = int(tag.attrs, 'materialID');
      if (tag.kind === 'start')
        for (i++; i < tags.length; i++) {
          const t = tags[i]!;
          if (t.kind === 'end' && t.name === 'Brick') break;
          if (t.kind !== 'end' && t.name === 'SubBrick' && material === 0 && int(t.attrs, 'surfaceID') === 0) material = int(t.attrs, 'materialID');
        }
      place(tag.attrs.get('brickID') ?? '', material, within(groups[groups.length - 1]!, readPivotTurn(tag.attrs)));
      continue;
    }
    if (!known && (tag.name === 'Part' || tag.name === 'Brick')) unreadable = true;
    if (tag.name !== 'Brick') continue;
    const designID = tag.attrs.get('designID') ?? '';
    const parts: { designID: string; matId: number; xform: LddTransform | null }[] = [];
    if (tag.kind === 'start') {
      for (i++; i < tags.length; i++) {
        const t = tags[i]!;
        if (t.kind === 'end' && t.name === 'Brick') break;
        if (t.kind === 'end') continue;
        if (t.name === 'Part') parts.push({ designID: t.attrs.get('designID') ?? '', matId: xmlInt((t.attrs.get('materials') ?? '').split(',')[0]) ?? 0, xform: null });
        if (t.name === 'Bone') {
          if (parts.length === 0) parts.push({ designID: '', matId: 0, xform: null });
          const last = parts[parts.length - 1]!;
          if (!last.xform?.ok) last.xform = readBone(t.attrs);
        }
      }
    }
    for (const p of parts) {
      const number = p.designID || designID;
      const s = VERSION5_SHIFTS.get(RENUMBERED.get(number) ?? number);
      if (p.xform && s && brickSet[0] > 0 && (brickSet[0] < s.lastSet || (brickSet[0] === s.lastSet && brickSet[1] === 0))) p.xform = within(p.xform, turned(1, 0, 0, s.angle, 0, s.y, s.z));
    }
    let placed = parts;
    const assembly = parts.length > 1 && parts.every((p) => p.designID !== '');
    if (!assembly && parts.length > 0) {
      const single = { ...parts[0]!, designID };
      const withTransform = parts.find((p) => p.xform?.ok);
      if (withTransform) single.xform = withTransform.xform;
      placed = [single];
    }
    for (const p of placed) place(p.designID, p.matId, p.xform);
  }
  out.ok = !scan.error;
  if (scan.error) out.error = DAMAGED;
  else if (unreadable && out.parts.length === 0) {
    out.ok = false;
    out.error = unreadableVersion(version);
  }
  return out;
}
