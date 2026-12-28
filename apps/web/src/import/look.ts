// How an imported model's picture is drawn: the import dialog's "Stronger
// stud outlines" and "Shading for height" (docs/model-import.md). The last
// choice is kept in this browser.

export interface ImportLook {
  /** A clear ring around every stud. */
  studOutlines: boolean;
  /** Darker slopes, soft shadows, a little lighter when higher. */
  heightShading: boolean;
}

export const NO_LOOK: ImportLook = { studOutlines: false, heightShading: false };

const KEY = 'cld.import.look';

export function rememberedLook(): ImportLook {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ImportLook> | null;
    return { studOutlines: v?.studOutlines === true, heightShading: v?.heightShading === true };
  } catch {
    return NO_LOOK;
  }
}

export function rememberLook(look: ImportLook): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    // Private windows without storage: it's off again next time.
  }
}

/** Which preview shows it; null: the plain one. */
export function lookPicture(look: ImportLook): 'studs' | 'shading' | 'both' | null {
  return look.studOutlines ? (look.heightShading ? 'both' : 'studs') : look.heightShading ? 'shading' : null;
}
