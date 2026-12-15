// Test helper (MR-7 font round): reads back what a receipt or credit note PDF shows, the way a viewer does.
import { inflateSync } from 'node:zlib';

/**
 * The text a PDF shows, line by line, read back the way a viewer does: the content streams' glyph ids, through the
 * font's ToUnicode map. A glyph the map does not know (the font's .notdef included) reads as « ? ».
 */
export function textOf(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const streams: string[] = [];
  for (const m of raw.matchAll(/<<(.*?)>>\s*stream\r?\n/gs)) {
    const start = m.index! + m[0].length;
    const end = raw.indexOf('endstream', start);
    const bytes = pdf.subarray(start, end);
    streams.push(/FlateDecode/.test(m[1]) ? inflateSync(bytes).toString('latin1') : bytes.toString('latin1'));
  }
  const toUnicode = new Map<string, string>();
  const hexText = (h: string) => String.fromCodePoint(...(h.match(/.{4}/g) ?? []).map((u) => parseInt(u, 16)));
  for (const s of streams.filter((x) => x.includes('beginbfchar') || x.includes('beginbfrange'))) {
    for (const [, gid, uni] of s.matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]+)>/g)) toUnicode.set(gid.toUpperCase(), hexText(uni));
  }
  const lines: string[] = [];
  for (const s of streams.filter((x) => /\bTj\b/.test(x))) {
    for (const [, hex] of s.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
      lines.push((hex.match(/.{4}/g) ?? []).map((g) => toUnicode.get(g.toUpperCase()) ?? '?').join(''));
    }
  }
  return lines;
}

/** The embedded font program (FontFile2) and the glyph ids the page draws with it, with the character each shows. */
export function embedded(pdf: Buffer): { font: Buffer; gids: Map<number, string> } {
  const raw = pdf.toString('latin1');
  let font: Buffer | null = null;
  const drawn = new Set<string>();
  const toUnicode = new Map<string, string>();
  for (const m of raw.matchAll(/<<(.*?)>>\s*stream\r?\n/gs)) {
    const start = m.index! + m[0].length;
    const bytes = pdf.subarray(start, raw.indexOf('endstream', start));
    const data = /FlateDecode/.test(m[1]) ? inflateSync(bytes) : bytes;
    const text = data.toString('latin1');
    if (['74727565', '00010000'].includes(data.subarray(0, 4).toString('hex'))) font = data; // an sfnt: the font program
    for (const [, hex] of text.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) for (const g of hex.match(/.{4}/g) ?? []) drawn.add(g.toUpperCase());
    for (const [, g, u] of text.matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]+)>/g)) toUnicode.set(g.toUpperCase(), String.fromCodePoint(...(u.match(/.{4}/g) ?? []).map((x) => parseInt(x, 16))));
  }
  return { font: font!, gids: new Map([...drawn].map((g) => [parseInt(g, 16), toUnicode.get(g) ?? '?'])) };
}

/** The whole text of a PDF, its lines joined. */
export const pdfText = (pdf: Buffer) => textOf(pdf).join('\n');
