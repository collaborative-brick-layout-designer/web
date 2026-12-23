// A layout remembers which files it was made from: a module's `sourceFile`,
// and the background picture's `path` when a desktop set it. Others get
// their names only, never where they are on somebody's computer (the
// desktop's rule, core/OriginalFiles.cpp nameOf).

/** The file's own name in `path`: both kinds of slash, no drive letter. A web address stays as it is. */
export function nameOf(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const name = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return name.slice(name.lastIndexOf('/') + 1).replace(/^\p{L}:/u, '');
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** `o` with the name only in `key`; `o` itself when there is nothing to cut. */
export function cutToName<T extends Obj>(o: T, key: string): T {
  const v = o[key];
  if (typeof v !== 'string') return o;
  const name = nameOf(v);
  return name === v ? o : { ...o, [key]: name };
}

/** A sidecar with names only; the same object when there is nothing to cut. */
export function sidecarWithNames<T extends object>(sidecar: T): T {
  let out = sidecar as Obj;
  if (Array.isArray(out.modules)) {
    const had = out.modules as unknown[];
    const modules = had.map((m) => (isObj(m) ? cutToName(m, 'sourceFile') : m));
    if (modules.some((m, i) => m !== had[i])) out = { ...out, modules };
  }
  if (isObj(out.backgroundImage)) {
    const backgroundImage = cutToName(out.backgroundImage, 'path');
    if (backgroundImage !== out.backgroundImage) out = { ...out, backgroundImage };
  }
  return out as T;
}
