// Clean-ups applied to a part's XML before the server stores or serves it.

/**
 * Drops the desktop's `<ImportSource>` block from a part's XML. It holds
 * the full path of the model on the importer's computer (and other notes
 * only useful there), which must never be stored on or served by the
 * server. Desktops since #139 strip it before upload; this covers older
 * ones and parts copied from older rows. Plain string search (no regex),
 * so a hostile document can't make it slow.
 */
export function stripImportSource(xmlBlob: Buffer): Buffer {
  const xml = xmlBlob.toString('utf8');
  let out = '';
  let from = 0;
  for (;;) {
    const start = xml.indexOf('<ImportSource', from);
    if (start < 0) break;
    const after = xml.charAt(start + '<ImportSource'.length);
    if (after !== '>' && after !== '/' && !/\s/.test(after)) {
      out += xml.slice(from, start + 1);
      from = start + 1;
      continue;
    }
    const tagEnd = xml.indexOf('>', start);
    if (tagEnd < 0) break;
    let end: number;
    if (xml.charAt(tagEnd - 1) === '/') {
      end = tagEnd + 1;
    } else {
      const close = xml.indexOf('</ImportSource>', tagEnd);
      if (close < 0) break;
      end = close + '</ImportSource>'.length;
    }
    out += xml.slice(from, start);
    from = end;
  }
  if (from === 0) return xmlBlob;
  return Buffer.from(out + xml.slice(from), 'utf8');
}

/**
 * `xml` with BlueBrick's `<NotListedInLibrary>` set: `true` (the part is
 * only placed inside its sets, never listed or placed by itself) or taken
 * out (listed as usual). Everything else stays as it was.
 */
export function withNotListed(xml: string, notListed: boolean): string {
  const without = removeNotListed(xml);
  if (!notListed) return without;
  const at = rootTagEnd(without);
  if (at < 0) return without;
  return `${without.slice(0, at)}\n\t<NotListedInLibrary>true</NotListedInLibrary>${without.slice(at)}`;
}

const ROOT_START = /<(?:part|group)/g;

/**
 * Where the first `<part …>` or `<group …>` start tag ends (the index just past
 * its `>`), or -1. The same match as /<(part|group)(\s[^>]*)?>/, found in
 * linear time: once a candidate is followed by whitespace, the first `>` after
 * it closes the tag, and if there is no `>` left nothing later can match.
 */
export function rootTagEnd(xml: string): number {
  ROOT_START.lastIndex = 0;
  for (let m = ROOT_START.exec(xml); m; m = ROOT_START.exec(xml)) {
    const after = m.index + m[0].length;
    const next = xml.charAt(after);
    if (next === '>') return after + 1;
    if (next !== '' && WHITESPACE.test(next)) {
      const close = xml.indexOf('>', after);
      return close < 0 ? -1 : close + 1;
    }
  }
  return -1;
}

const NOT_LISTED = /<NotListedInLibrary\s*\/>|<NotListedInLibrary>[^<]*<\/NotListedInLibrary>/g;
const WHITESPACE = /\s/;

/**
 * Every `<NotListedInLibrary>` element, with the whitespace in front of
 * it, taken out. The tag is found first and the whitespace before it is
 * then walked back over (never past the previous removal), so the time
 * is linear in the text's length however long a run of whitespace is.
 */
function removeNotListed(xml: string): string {
  let out = '';
  let kept = 0; // xml[kept..] is not yet copied
  NOT_LISTED.lastIndex = 0;
  for (let m = NOT_LISTED.exec(xml); m; m = NOT_LISTED.exec(xml)) {
    let start = m.index;
    while (start > kept && WHITESPACE.test(xml.charAt(start - 1))) start--;
    out += xml.slice(kept, start);
    kept = m.index + m[0].length;
  }
  return kept === 0 ? xml : out + xml.slice(kept);
}
