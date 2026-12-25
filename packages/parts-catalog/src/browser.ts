// Browser-safe entrypoint — no `node:fs` imports. The web app uses this
// to access the in-memory catalog types, the XML parser, and the
// connectivity-recompute algorithm without pulling the directory scanner
// (which lives in scan.ts behind `node:fs/promises`).

export type { Catalog, ConnectionPoint, PartKind, PartMetadata, SnapMargin, SubPart } from './types.js';
export { parsePartXml, type ParseInput } from './parse.js';
export { createLinker, type Linker, type LinkerResult } from './linker.js';
export { connectionPoints, linkBricks, makeCatalogLookup, rebuildConnectivity, type BrickLinks, type ConnectionPointsOf, type RebuildConnectivityResult } from './connectivity.js';
export { footprint, hullStuds, imageOffset, measuredPicture, type Footprint, type FootprintPart } from './footprint.js';
export { imageSize, type ImageSize } from './imageSize.js';
export { MAX_PART_ZIP_BYTES, PART_ZIP_BODY_LIMIT } from './zipLimits.js';
export { effectivePxPerStud, isSizedByGif, spriteExtensionsFor, VANILLA_PX_PER_STUD, xmlForGifSprite } from './spriteScale.js';
export { connectionHingeAngle, FlexMove, type FlexSnapTarget, type FlexState } from './flexMove.js';
export type { FourDBrixRemap, FourDBrixType, LDrawRemap, TrackDesignerPort, TrackDesignerRemap } from './types.js';
export { MapLibrary, newBrickLayer, newGridLayer, newMap, type MapReadResult } from './mapformats/library.js';
export { readFourDBrixMap, writeFourDBrixMap } from './mapformats/fourDBrix.js';
export { readTrackDesignerMap, writeTrackDesignerMap } from './mapformats/trackDesigner.js';
export { readLDrawMap, writeLDrawMap } from './mapformats/ldraw.js';
export * from './track/index.js';
