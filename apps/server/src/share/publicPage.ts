// The layout document the public page (/p/:token) draws, built fresh from
// what that page shows: the sheets, their parts, text, rulers and painted
// areas, the venue's plan, module outlines and names, labels and saved
// views (apps/web layouts/PublicLayoutPage.tsx LayoutViewer).
//
// Everything here is named field by field. A field the page starts to draw
// is added here too; one that isn't here isn't in the page's document.

import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import type { AnchoredLabel, SavedView, Sidecar, SidecarModule, Venue } from '@cld/bbm';
import type { BbmMap, Brick, ColorSpec, FontSpec, Layer, RectangleF, RulerItem, TextCell } from '@cld/model';
import { sharedPlaced } from '@cld/modules';
import { decodeDoc, encodeDoc, exportBbmFromDoc, exportSidecarFromDoc, importSidecarIntoDoc, seedFromBbm } from '@cld/ydoc';
import { publicVenue } from '../routes/catalogDocs.js';

const point = (p: { x: number; y: number }) => ({ x: p.x, y: p.y });
const rect = (r: RectangleF): RectangleF => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const color = (c: ColorSpec): ColorSpec => (c.kind === 'known' ? { kind: 'known', name: c.name } : { kind: 'argb', argb: c.argb });
const font = (f: FontSpec): FontSpec => ({ family: f.family, size: f.size, style: f.style });

function brick(b: Brick): Brick {
  return {
    id: b.id,
    displayArea: rect(b.displayArea),
    myGroup: '',
    partNumber: b.partNumber,
    orientation: b.orientation,
    activeConnectionPointIndex: b.activeConnectionPointIndex,
    altitude: b.altitude,
    connexions: b.connexions.map((c) => ({ id: c.id, linkedTo: c.linkedTo })),
  };
}

function textCell(t: TextCell): TextCell {
  return {
    ...(t.id !== undefined ? { id: t.id } : {}),
    displayArea: rect(t.displayArea),
    myGroup: '',
    text: t.text,
    orientation: t.orientation,
    fontColor: color(t.fontColor),
    font: font(t.font),
    textAlignment: t.textAlignment,
  };
}

function ruler(r: RulerItem): RulerItem {
  const common = {
    id: r.id,
    displayArea: rect(r.displayArea),
    myGroup: '',
    color: color(r.color),
    lineThickness: r.lineThickness,
    displayDistance: r.displayDistance,
    displayUnit: r.displayUnit,
    guidelineColor: color(r.guidelineColor),
    guidelineThickness: r.guidelineThickness,
    guidelineDashPattern: [...r.guidelineDashPattern],
    unit: r.unit,
    measureFont: font(r.measureFont),
    measureFontColor: color(r.measureFontColor),
  };
  return r.kind === 'linear'
    ? {
        ...common,
        kind: 'linear',
        point1: point(r.point1),
        point2: point(r.point2),
        attachedBrick1Id: r.attachedBrick1Id,
        attachedBrick2Id: r.attachedBrick2Id,
        offsetDistance: r.offsetDistance,
        allowOffset: r.allowOffset,
      }
    : { ...common, kind: 'circular', center: point(r.center), radius: r.radius, attachedBrickId: r.attachedBrickId };
}

/** A sheet as the page draws it (`parts`: which of a parts sheet's parts it needs). */
function sheet(l: Layer, parts: (b: Brick) => boolean): Layer {
  const common = {
    id: l.id,
    name: '',
    visible: l.visible,
    transparency: l.transparency,
    hullProperties: { isVisible: l.hullProperties.isVisible, hullColor: color(l.hullProperties.hullColor), hullThickness: l.hullProperties.hullThickness },
  };
  switch (l.type) {
    case 'grid':
      return {
        ...common,
        type: 'grid',
        gridColor: color(l.gridColor),
        gridThickness: l.gridThickness,
        subGridColor: color(l.subGridColor),
        subGridThickness: l.subGridThickness,
        gridSizeInStud: l.gridSizeInStud,
        subDivisionNumber: l.subDivisionNumber,
        displayGrid: l.displayGrid,
        displaySubGrid: l.displaySubGrid,
        displayCellIndex: l.displayCellIndex,
        cellIndexFont: font(l.cellIndexFont),
        cellIndexColor: color(l.cellIndexColor),
        cellIndexColumnType: l.cellIndexColumnType,
        cellIndexRowType: l.cellIndexRowType,
        cellIndexCorner: point(l.cellIndexCorner),
      };
    case 'brick':
      return { ...common, type: 'brick', displayBrickElevation: l.displayBrickElevation, bricks: l.bricks.filter(parts).map(brick), groups: [] };
    case 'text':
      return { ...common, type: 'text', textCells: l.textCells.map(textCell), groups: [] };
    case 'area':
      return { ...common, type: 'area', areaCellSize: l.areaCellSize, areas: l.areas.map((a) => ({ x: a.x, y: a.y, color: a.color })) };
    case 'ruler':
      return { ...common, type: 'ruler', rulerItems: l.rulerItems.map(ruler), groups: [] };
  }
}

const label = (l: AnchoredLabel): AnchoredLabel => ({
  id: l.id,
  text: l.text,
  font: { family: l.font.family, size: l.font.size, style: l.font.style },
  color: { known: l.color.known, argb: l.color.argb, name: l.color.name },
  kind: l.kind,
  targetId: l.targetId,
  offset: point(l.offset),
  rot: l.rot,
  minZoom: l.minZoom,
});

/** A shared module reads as one only with a library id (@cld/modules sharedPlaced); the page doesn't use which. */
const SOME_MODULE = '00000000-0000-0000-0000-000000000000';

function placedModule(m: SidecarModule): SidecarModule {
  // (A shared module's outline has its own dashes, and a badge saying whose it is.)
  const shared = sharedPlaced(m);
  return {
    id: m.id,
    name: m.name,
    members: [...m.members],
    transform: [...(m.transform ?? [])],
    ...(m.showName !== undefined ? { showName: m.showName } : {}),
    ...(m.outlineColor !== undefined ? { outlineColor: m.outlineColor } : {}),
    ...(m.nameColor !== undefined ? { nameColor: m.nameColor } : {}),
    ...(m.sameColor !== undefined ? { sameColor: m.sameColor } : {}),
    ...(shared ? { libraryModuleId: SOME_MODULE, shared: shared.by ? { by: shared.by } : {} } : {}),
  };
}

/** The venue as the map draws it: its plan, and the notes written on it. */
function venue(v: Venue): Venue {
  const plan = publicVenue(v);
  const notes = (Array.isArray(v.notes) ? v.notes : []).filter((n) => typeof n?.text === 'string' && n.text !== '');
  return {
    ...plan,
    name: '',
    edges: plan.edges.map((e) => ({ ...e, poly: (e.poly ?? []).map(point) })),
    obstacles: plan.obstacles.map((o) => ({ ...o, poly: (o.poly ?? []).map(point) })),
    ...(notes.length ? { notes: notes.map((n) => ({ ...point(n), text: n.text, ...(n.estimated ? { estimated: true } : {}) })) } : {}),
  };
}

const view = (v: SavedView): SavedView => ({
  id: v.id,
  name: v.name,
  fit: v.fit,
  rect: v.rect ? { x: v.rect.x, y: v.rect.y, w: v.rect.w, h: v.rect.h } : null,
  sheets: v.sheets ? [...v.sheets] : null,
  grid: v.grid,
  labels: v.labels,
});

/** The map and sidecar the page draws. */
export function publicPageParts(map: BbmMap, sidecar: Sidecar | null): { map: BbmMap; sidecar: Sidecar } {
  const labels = sidecar?.anchoredLabels ?? [];
  const modules = sidecar?.modules ?? [];
  const views = sidecar?.views ?? [];
  // A sheet shows when it is on, or when a saved view turns it on.
  const inViews = new Set(views.flatMap((v) => v.sheets ?? []));
  const shows = (l: Layer) => l.visible || inViews.has(l.id);
  // Parts on the other sheets still place a label or a ruler's end, and count in their module's outline.
  const needed = new Set([...labels.filter((l) => l.kind === 1).map((l) => l.targetId), ...modules.flatMap((m) => m.members)]);
  for (const l of map.layers)
    if (l.type === 'ruler' && shows(l))
      for (const r of l.rulerItems) for (const id of r.kind === 'linear' ? [r.attachedBrick1Id, r.attachedBrick2Id] : [r.attachedBrickId]) if (id) needed.add(id);
  const layers = map.layers.filter((l) => shows(l) || l.type === 'brick').map((l) => sheet(l, shows(l) ? () => true : (b) => needed.has(b.id)));
  return {
    map: {
      version: map.version,
      nbItems: map.nbItems,
      backgroundColor: color(map.backgroundColor),
      author: '',
      lug: '',
      event: '',
      date: { day: 1, month: 1, year: 2000 },
      comment: '',
      exportInfo: { exportPath: '', exportFileType: 0, exportArea: { x: 0, y: 0, width: 0, height: 0 }, exportScale: 0, exportWatermark: false, exportElectricCircuit: false, exportConnectionPoints: false },
      selectedLayerIndex: 0,
      layers,
    },
    sidecar: {
      schemaVersion: 1,
      bbmHashSha256: '',
      ...(labels.length ? { anchoredLabels: labels.map(label) } : {}),
      ...(modules.length ? { modules: modules.map(placedModule) } : {}),
      ...(sidecar?.venue?.enabled ? { venue: venue(sidecar.venue) } : {}),
      ...(views.length ? { views: views.map(view) } : {}),
    },
  };
}

/** The page's document, encoded; null when `docBytes` holds no layout that can be drawn. */
export function publicPageDoc(docBytes: Uint8Array): Uint8Array | null {
  let src: Y.Doc | null = null;
  let out: Y.Doc | null = null;
  try {
    src = decodeDoc(docBytes);
    const map = exportBbmFromDoc(src);
    if (!map) return null;
    const shown = publicPageParts(map, exportSidecarFromDoc(src));
    out = seedFromBbm(shown.map);
    importSidecarIntoDoc(out, shown.sidecar);
    return encodeDoc(out);
  } catch {
    return null;
  } finally {
    src?.destroy();
    out?.destroy();
  }
}

// ---- kept while the layout stays the same ------------------------------------
// Making the page's document of a big layout takes a while (7,520 parts: about
// 0.4 s on a slow machine), and a link shown at an event is opened by many at
// once. The last ones made are kept, each for exactly the bytes it was made from.

const KEPT_LAYOUTS = 16;
const KEPT_BYTES = 32 * 1024 * 1024;
const kept = new Map<string, { of: string; page: Uint8Array | null }>();

/** publicPageDoc for a layout, made again only when its document has changed. */
export function publicPageFor(layoutId: string, docBytes: Uint8Array): Uint8Array | null {
  const of = createHash('sha256').update(docBytes).digest('hex');
  const had = kept.get(layoutId);
  kept.delete(layoutId);
  const now = had?.of === of ? had : { of, page: publicPageDoc(docBytes) };
  // (The most recently opened last: the first goes when there are too many.)
  kept.set(layoutId, now);
  let bytes = 0;
  for (const k of kept.values()) bytes += k.page?.length ?? 0;
  for (const [id, k] of kept) {
    if (kept.size <= KEPT_LAYOUTS && bytes <= KEPT_BYTES) break;
    kept.delete(id);
    bytes -= k.page?.length ?? 0;
  }
  return now.page;
}
