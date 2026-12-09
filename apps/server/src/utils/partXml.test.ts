import { describe, expect, it } from 'vitest';
import { rootTagEnd, stripImportSource, withNotListed } from './partXml.js';

const part = (inner: string) => `<?xml version="1.0"?>\n<part>\n<Description><en>Yard</en></Description>${inner}\n<ConnexionList/>\n</part>`;

describe('stripImportSource', () => {
  it('removes the block that holds the importer\'s local path', () => {
    const xml = part(
      '\n<ImportSource><SourcePath>C:\\Users\\sam\\Models\\yard.io</SourcePath><QuarterTurns>1</QuarterTurns><DroppedConnection x="1" y="2"/></ImportSource>',
    );
    const out = stripImportSource(Buffer.from(xml)).toString('utf8');
    expect(out).not.toContain('ImportSource');
    expect(out).not.toContain('sam');
    expect(out).toContain('<Description><en>Yard</en></Description>');
    expect(out).toContain('<ConnexionList/>');
  });

  it('removes several blocks and an empty one, and keeps ImportedFrom (just a file name)', () => {
    const xml = part('<ImportSource/><ImportedFrom file="yard.io" format="studio"/><ImportSource ><SourcePath>/home/sam/yard.io</SourcePath></ImportSource>');
    const out = stripImportSource(Buffer.from(xml)).toString('utf8');
    expect(out).not.toContain('ImportSource');
    expect(out).not.toContain('/home/sam');
    expect(out).toContain('<ImportedFrom file="yard.io" format="studio"/>');
  });

  it('leaves a part without one untouched (the same buffer)', () => {
    const buf = Buffer.from(part(''));
    expect(stripImportSource(buf)).toBe(buf);
  });

  it('leaves a lookalike element alone', () => {
    const xml = part('<ImportSourceNote>keep</ImportSourceNote>');
    expect(stripImportSource(Buffer.from(xml)).toString('utf8')).toContain('<ImportSourceNote>keep</ImportSourceNote>');
  });
});

describe('withNotListed', () => {
  // The expression this replaced, to check the output is unchanged.
  const reference = (xml: string, notListed: boolean) => {
    const without = xml.replace(/\s*<NotListedInLibrary\s*\/>|\s*<NotListedInLibrary>[^<]*<\/NotListedInLibrary>/g, '');
    if (!notListed) return without;
    const root = /<(part|group)(\s[^>]*)?>/.exec(without);
    if (!root) return without;
    const at = root.index + root[0].length;
    return `${without.slice(0, at)}\n\t<NotListedInLibrary>true</NotListedInLibrary>${without.slice(at)}`;
  };

  it('gives the same text as before', () => {
    const samples = [
      part(''),
      part('\n\t<NotListedInLibrary>true</NotListedInLibrary>'),
      part('  \n <NotListedInLibrary/>  \t<NotListedInLibrary  />\n<NotListedInLibrary>false</NotListedInLibrary>'),
      part('<NotListedInLibrary><b/></NotListedInLibrary>'),
      '<group>\n  <NotListedInLibrary>true</NotListedInLibrary>\n</group>',
      '   <NotListedInLibrary/>',
      'no root',
    ];
    for (const s of samples) for (const flag of [true, false]) expect(withNotListed(s, flag), s).toBe(reference(s, flag));
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pieces = [' ', '\n', '\t', '<NotListedInLibrary/>', '<NotListedInLibrary>true</NotListedInLibrary>', '<NotListedInLibrary ', '<part>', '</part>', 'x', '<'];
    for (let i = 0; i < 500; i++) {
      let s = '';
      for (let j = 0, n = Math.floor(rnd() * 14); j < n; j++) s += pieces[Math.floor(rnd() * pieces.length)];
      for (const flag of [true, false]) expect(withNotListed(s, flag), JSON.stringify(s)).toBe(reference(s, flag));
    }
  });

  it('finishes quickly on 4 MB of whitespace, with and without the tag', () => {
    const t = Date.now();
    const ws = ' '.repeat(4 * 1024 * 1024);
    expect(withNotListed(`<part>${ws}</part>`, false)).toBe(`<part>${ws}</part>`);
    expect(withNotListed(`<part>${ws}<NotListedInLibrary/></part>`, false)).toBe('<part></part>');
    expect(withNotListed(`<part>${ws}<NotListedInLibrary `, true)).toContain('<NotListedInLibrary>true');
    expect(Date.now() - t).toBeLessThan(10_000);
  });
});

describe('rootTagEnd', () => {
  const OLD = /<(part|group)(\s[^>]*)?>/;
  const old = (xml: string) => {
    const m = OLD.exec(xml);
    return m ? m.index + m[0].length : -1;
  };

  it('finds the same root tag as the old pattern', () => {
    const pieces = ['<part', '<group', '<parts', '<grouping', ' ', '\t', '\n', '>', 'x', '"', '<', '/>', 'a="1"', '<part>', '<group id="2">'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 3000; i++) {
      let xml = '';
      const n = Math.floor(next() * 14);
      for (let j = 0; j < n; j++) xml += pieces[Math.floor(next() * pieces.length)];
      expect(rootTagEnd(xml), JSON.stringify(xml)).toBe(old(xml));
    }
  });

  it('stays quick on many unfinished start tags', () => {
    const xml = '<part '.repeat(200_000);
    const t = performance.now();
    expect(rootTagEnd(xml)).toBe(-1);
    expect(withNotListed(xml, true)).toBe(xml);
    expect(performance.now() - t).toBeLessThan(10_000);
  });
});
