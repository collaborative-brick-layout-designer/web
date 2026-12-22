// A button that changes something on the server says when it didn't work.
// Many didn't: Delete was confirmed, the server refused or didn't answer,
// and nothing at all happened. Each mutation has an onError (toastFailed)
// or its component shows its error.

import { describe, expect, it } from 'vitest';

const files = import.meta.glob(['../**/*.tsx', '../**/*.ts', '!../**/test/**', '!../**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** The mutations in `src` that fail without a word. */
function silent(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/const (\w+) = useMutation\(/g)) {
    const name = m[1]!;
    let depth = 1;
    let i = m.index + m[0].length;
    for (; depth > 0 && i < src.length; i++) depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0;
    const body = src.slice(m.index, i);
    // (mutateAsync throws to its caller; `...opts` is ClubReview's, with an onError.)
    if (/onError|\.\.\.opts/.test(body) || new RegExp(`\\b${name}\\.(error|isError|mutateAsync)`).test(src)) continue;
    out.push(name);
  }
  return out;
}

describe('changes that fail', () => {
  it('finds a silent one', () => {
    expect(silent('const remove = useMutation({ mutationFn: (id) => api.remove(id) });')).toEqual(['remove']);
    expect(silent("const remove = useMutation({ mutationFn: api.remove, onError: toastFailed('delete it') });")).toEqual([]);
  });

  it('no mutation in the app is silent', () => {
    const found = Object.entries(files).flatMap(([file, src]) => silent(src).map((n) => `${file}: ${n}`));
    expect(Object.keys(files).length).toBeGreaterThan(200);
    expect(found).toEqual([]);
  });
});
