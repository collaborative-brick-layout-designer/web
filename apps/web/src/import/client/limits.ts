// How much of a model this importer takes on. A damaged file can nest and
// repeat its parts without end, or pile a million bricks on one spot; it is
// found by counting, before anything is drawn. Two sets of limits:
//   - the desktop's (LDrawMeshLoader.cpp, LDrawMeshBuilder.cpp,
//     MeshRasterize.h): past them the model is refused, here and there;
//   - this browser's: a tab has far less memory than the desktop app and
//     paints more slowly. Past these the server's converter may still
//     manage (TooBigHere), and without one the model is refused.

/** How deep a part's files may nest. */
export const MAX_SUBFILE_DEPTH = 64;
/** What each file of a part counts for besides its faces and lines, even an empty one. */
export const SUBFILE_COST = 20;

export interface ImportLimits {
  /** Files (SUBFILE_COST each), faces and lines in the model's different parts, each counted once a color. */
  partFaces: number;
  /** Faces and lines in the whole model, every brick counted. */
  modelFaces: number;
  /** Samples painted, each face over the others (rasterize.ts). */
  painted: number;
}

export const DESKTOP_LIMITS: ImportLimits = { partFaces: 40_000_000, modelFaces: 80_000_000, painted: 15e9 };

/**
 * About twice (painting: five times) what the largest of 38 real models needs
 * (Ninjago City Markets, a 384 × 192 stud track layout): 3.5 million, 7
 * million and 1.1 billion. A face takes 84 bytes in the model's mesh and 76
 * in its part's, so the memory stays near 2 GB at the very worst; five
 * billion samples take some fifteen seconds.
 */
export const BROWSER_LIMITS: ImportLimits = { partFaces: 8_000_000, modelFaces: 15_000_000, painted: 5e9 };

export const TOO_BIG = 'This model is too big to draw, or its file is damaged.';
export const LESS_DETAIL = 'There is so much in this model that its picture is less detailed.';

/** More than this browser draws, not more than the desktop does: the server's converter may manage. */
export class TooBigHere extends Error {
  constructor() {
    super(TOO_BIG);
  }
}

/** Too much for this browser only, or for the desktop's importer too. */
export type TooBig = 'here' | 'anywhere';

export function tooBig(what: keyof ImportLimits, count: number): TooBig | null {
  return count > DESKTOP_LIMITS[what] ? 'anywhere' : count > BROWSER_LIMITS[what] ? 'here' : null;
}
