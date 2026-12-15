// CS-9 / 5F « Exporter » — the file writers the exports need. PDF and ZIP are written to a FILE as they go (peak
// memory: one planche, never the whole tome), DOCX and CSV are small. PDF text uses the app's body face, embedded
// as a subset Type0 font (Unicode: « ō », kana and kanji print as written), through the same fontkit as the MR-7
// receipts and its subsetter patch.
import { open, type FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { crc32, deflateSync } from 'node:zlib';
import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';
import { padSubsetGlyphs } from '../payments/receipts';

const ascii = (s: string) => Buffer.from(s, 'latin1');
const num = (n: number) => String(Math.round(n * 100) / 100);

// ── PDF ─────────────────────────────────────────────────────────────────────────────────────────────────

/** 1 mm in PDF points. B5 (the French manga trim) is 176 × 250 mm. */
export const MM = 72 / 25.4;
export const B5 = { width: 176 * MM, height: 250 * MM };

export interface PdfText {
  x: number;
  y: number;
  size: number;
  text: string;
  bold?: boolean;
}
export interface PdfPage {
  /** MediaBox, in points. */
  width: number;
  height: number;
  /** Print bleed in points: TrimBox = MediaBox inset by it, BleedBox = MediaBox (« fonds perdus »). */
  bleed?: number;
  /** A baseline JPEG placed at (x, y, w, h) points; `channels` 1 = grey, 3 = RGB. */
  image?: { jpeg: Buffer; width: number; height: number; channels: number; x: number; y: number; w: number; h: number };
  texts?: PdfText[];
}

type FontkitGlyph = { id: number; advanceWidth: number; codePoints: number[] };
type FontkitFont = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  xHeight: number;
  italicAngle: number;
  postscriptName: string | null;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  layout(text: string): { glyphs: FontkitGlyph[] };
  hasGlyphForCodePoint(codePoint: number): boolean;
  createSubset(): { includeGlyph(g: FontkitGlyph): number; encodeStream(): NodeJS.EventEmitter };
};

// The spacing accent a face may have when it lacks a precomposed letter (Zen Kaku Gothic New has no « ō »).
const SPACING_ACCENT: Record<string, string> = { '\u0300': '`', '\u0301': '\u00b4', '\u0302': '^', '\u0303': '~', '\u0304': '\u00af', '\u0308': '\u00a8' };

/** A TrueType face embedded as a subset (only the glyphs shown), Identity-H, with a ToUnicode map. A letter the face
 *  lacks (« ō », « Ū ») is drawn as its base letter with the spacing accent centred over it, its text kept through
 *  /ActualText. */
export class PdfFont {
  private readonly font: FontkitFont;
  private readonly subset: ReturnType<FontkitFont['createSubset']>;
  private readonly used = new Map<number, { cid: number; width: number; unicode: number[] }>();

  constructor(bytes: Buffer) {
    padSubsetGlyphs(); // MR-7: fontkit 1.1.1 misplaces odd-length glyphs in a short-loca subset
    this.font = fontkit.create(new Uint8Array(bytes)) as unknown as FontkitFont;
    this.subset = this.font.createSubset();
  }

  private has(ch: string): boolean {
    return this.font.hasGlyphForCodePoint(ch.codePointAt(0)!);
  }

  /** [base, spacing accent] when `ch` is missing but can be composed from glyphs the face has. */
  private compose(ch: string): [string, string] | null {
    if (this.has(ch)) return null;
    const [base, mark, ...rest] = [...ch.normalize('NFD')];
    const accent = mark && rest.length === 0 ? SPACING_ACCENT[mark] : undefined;
    return base && accent && this.has(base) && this.has(accent) ? [base, accent] : null;
  }

  /** Advance width of `text` at `size` points (a composed letter is as wide as its base). */
  width(text: string, size: number): number {
    const measured = [...text].map((ch) => this.compose(ch)?.[0] ?? ch).join('');
    return (this.font.layout(measured).glyphs.reduce((w, g) => w + g.advanceWidth, 0) * size) / this.font.unitsPerEm;
  }

  private units(ch: string): number {
    return (this.font.layout(ch).glyphs[0]!.advanceWidth * 1000) / this.font.unitsPerEm;
  }

  /** The text-showing operators for `text` at `size` (inside BT … ET). */
  show(text: string, size: number): string {
    const ops: string[] = [];
    let run = '';
    const flush = () => {
      if (run) ops.push(`[<${this.hex(run)}>] TJ`);
      run = '';
    };
    for (const ch of text) {
      const parts = this.compose(ch);
      if (!parts) {
        run += ch;
        continue;
      }
      flush();
      const [base, accent] = parts;
      const [wb, wa] = [this.units(base), this.units(accent)];
      // The spacing accent sits at lowercase height: over a capital it rises by cap height minus x-height.
      const f = this.font;
      const rise = base !== base.toLowerCase() ? (((f.capHeight || f.ascent) - (f.xHeight || 0)) * size) / f.unitsPerEm : 0;
      ops.push(
        `/Span << /ActualText <${utf16Hex(ch)}> >> BDC [<${this.hex(base)}> ${num((wb + wa) / 2)}] TJ ${num(rise)} Ts [<${this.hex(accent)}> ${num(-(wb - wa) / 2)}] TJ 0 Ts EMC`,
      );
    }
    flush();
    return ops.join(' ');
  }

  /** The glyph codes of `text` (adds the glyphs to the subset). */
  private hex(text: string): string {
    return this.font
      .layout(text)
      .glyphs.map((g) => {
        let u = this.used.get(g.id);
        if (!u) {
          u = { cid: this.subset.includeGlyph(g), width: Math.round((g.advanceWidth * 1000) / this.font.unitsPerEm), unicode: g.codePoints };
          this.used.set(g.id, u);
        }
        return u.cid.toString(16).padStart(4, '0');
      })
      .join('');
  }

  /** Writes the font program, descriptor, CID font and ToUnicode map; the Type0 dictionary goes in `type0`. */
  async write(put: (n: number, ...parts: Buffer[]) => Promise<void>, alloc: () => number, type0: number): Promise<void> {
    const ttf = await new Promise<Buffer>((resolve, reject) => {
      const parts: Uint8Array[] = [];
      this.subset
        .encodeStream()
        .on('data', (b: Uint8Array) => parts.push(b))
        .on('end', () => resolve(Buffer.concat(parts)))
        .on('error', reject);
    });
    const f = this.font;
    const s = 1000 / f.unitsPerEm;
    const name = `EPFONT+${(f.postscriptName ?? 'Font').replace(/[^A-Za-z0-9-]/g, '')}`;
    const packed = deflateSync(ttf);
    const file = alloc();
    await put(file, ascii(`<< /Length ${packed.length} /Length1 ${ttf.length} /Filter /FlateDecode >>\nstream\n`), packed, ascii('\nendstream'));
    const desc = alloc();
    const bbox = [f.bbox.minX, f.bbox.minY, f.bbox.maxX, f.bbox.maxY].map((v) => num(v * s)).join(' ');
    await put(
      desc,
      ascii(
        `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${bbox}] /ItalicAngle ${f.italicAngle} /Ascent ${num(f.ascent * s)} /Descent ${num(f.descent * s)} /CapHeight ${num((f.capHeight || f.ascent) * s)} /StemV 80 /FontFile2 ${file} 0 R >>`,
      ),
    );
    const glyphs = [...this.used.values()].sort((a, b) => a.cid - b.cid);
    const cid = alloc();
    await put(
      cid,
      ascii(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /CIDToGIDMap /Identity /W [${glyphs.map((g) => `${g.cid} [${g.width}]`).join(' ')}] >>`,
      ),
    );
    const utf16 = (cps: number[]) =>
      [...String.fromCodePoint(...cps)].flatMap((ch) => [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase())).join('');
    const mapped = glyphs.filter((g) => g.unicode.length > 0);
    const blocks: string[] = [];
    for (let i = 0; i < mapped.length; i += 100) {
      const chunk = mapped.slice(i, i + 100);
      blocks.push(`${chunk.length} beginbfchar\n${chunk.map((g) => `<${g.cid.toString(16).padStart(4, '0').toUpperCase()}> <${utf16(g.unicode)}>`).join('\n')}\nendbfchar`);
    }
    const cmap = ascii(
      `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`,
    );
    const toUnicode = alloc();
    await put(toUnicode, ascii(`<< /Length ${cmap.length} >>\nstream\n`), cmap, ascii('\nendstream'));
    await put(type0, ascii(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`));
  }
}

/**
 * A PDF 1.4 written to `path` as pages come (each planche's JPEG goes to disk at once). Object numbers are handed
 * out as objects are written; the page tree, the font and the catalog are written at `close`, then the xref.
 */
export class PdfFile {
  private pos = 0;
  private count = 0;
  private closed = false;
  private readonly offsets: number[] = [];
  private readonly kids: number[] = [];
  private readonly catalog: number;
  private readonly pages: number;
  private readonly fontRef: number;

  private constructor(
    private readonly fh: FileHandle,
    private readonly title: string,
    private readonly font: PdfFont | null,
  ) {
    this.catalog = this.alloc();
    this.pages = this.alloc();
    this.fontRef = font ? this.alloc() : 0;
  }

  static async create(path: string, title: string, font?: PdfFont): Promise<PdfFile> {
    const pdf = new PdfFile(await open(path, 'w'), title, font ?? null);
    await pdf.raw(Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1'));
    return pdf;
  }

  private alloc(): number {
    return ++this.count;
  }

  private async raw(buf: Buffer): Promise<void> {
    await this.fh.write(buf, 0, buf.length, this.pos);
    this.pos += buf.length;
  }

  private readonly put = async (n: number, ...parts: Buffer[]): Promise<void> => {
    this.offsets[n] = this.pos;
    await this.raw(ascii(`${n} 0 obj\n`));
    for (const p of parts) await this.raw(p);
    await this.raw(ascii('\nendobj\n'));
  };

  async addPage(p: PdfPage): Promise<void> {
    const ops: Buffer[] = [];
    let image = 0;
    if (p.image) {
      const im = p.image;
      image = this.alloc();
      const space = im.channels === 1 ? 'DeviceGray' : 'DeviceRGB';
      await this.put(
        image,
        ascii(`<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /${space} /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>\nstream\n`),
        im.jpeg,
        ascii('\nendstream'),
      );
      ops.push(ascii(`q ${num(im.w)} 0 0 ${num(im.h)} ${num(im.x)} ${num(im.y)} cm /Im0 Do Q\n`));
    }
    for (const t of p.texts ?? []) {
      if (!this.font) throw new Error('PdfFile: text needs a font');
      // Bold is the regular face filled AND stroked (the only face shipped). The mode is part of the graphics
      // state and outlives ET, so every text sets it.
      const mode = t.bold ? `2 Tr ${num(t.size * 0.045)} w` : '0 Tr';
      ops.push(Buffer.from(`BT ${mode} /F1 ${num(t.size)} Tf ${num(t.x)} ${num(t.y)} Td ${this.font.show(t.text, t.size)} ET\n`, 'latin1'));
    }
    const content = Buffer.concat(ops);
    const contents = this.alloc();
    await this.put(contents, ascii(`<< /Length ${content.length} >>\nstream\n`), content, ascii('\nendstream'));
    const box = `[0 0 ${num(p.width)} ${num(p.height)}]`;
    const b = p.bleed ?? 0;
    const boxes = b > 0 ? ` /BleedBox ${box} /TrimBox [${num(b)} ${num(b)} ${num(p.width - b)} ${num(p.height - b)}]` : '';
    const fonts = this.font ? `/Font << /F1 ${this.fontRef} 0 R >>` : '';
    const xobj = image ? ` /XObject << /Im0 ${image} 0 R >>` : '';
    const page = this.alloc();
    await this.put(page, ascii(`<< /Type /Page /Parent ${this.pages} 0 R /MediaBox ${box}${boxes} /Resources << ${fonts}${xobj} >> /Contents ${contents} 0 R >>`));
    this.kids.push(page);
  }

  /** Closes the file as it is (no trailer): the caller failed and drops it. Safe to call twice. */
  async abort(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.fh.close();
  }

  /** Writes the trailer objects and the xref, closes the file; returns its size in bytes. */
  async close(): Promise<number> {
    if (this.closed) throw new Error('PdfFile: already closed');
    try {
      if (this.font) await this.font.write(this.put, () => this.alloc(), this.fontRef);
      await this.put(this.pages, ascii(`<< /Type /Pages /Kids [${this.kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${this.kids.length} >>`));
      await this.put(this.catalog, ascii(`<< /Type /Catalog /Pages ${this.pages} 0 R >>`));
      const info = this.alloc();
      await this.put(info, ascii('<< /Producer (Encre & Plume) /Title <'), ascii(utf16Hex(this.title)), ascii('> >>'));
      const xref = this.pos;
      const rows = Array.from({ length: this.count }, (_, i) => `${String(this.offsets[i + 1]).padStart(10, '0')} 00000 n \n`).join('');
      await this.raw(ascii(`xref\n0 ${this.count + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${this.count + 1} /Root ${this.catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
      return this.pos;
    } finally {
      this.closed = true;
      await this.fh.close();
    }
  }

  /** Adds `pages` (produced one at a time) and closes; on any failure the file handle is closed, then the error
   *  goes up. */
  async fill(pages: AsyncIterable<PdfPage> | Iterable<PdfPage | Promise<PdfPage>>): Promise<number> {
    try {
      for await (const page of pages) await this.addPage(page);
    } catch (e) {
      await this.abort();
      throw e;
    }
    return this.close();
  }
}

/** A PDF text string in UTF-16BE with its BOM, as hex (document info: any script). */
const utf16Hex = (s: string) => `FEFF${[...s].flatMap((ch) => [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i).toString(16).padStart(4, '0'))).join('')}`.toUpperCase();

/** Greedy wrap to `width` points as measured in `font`; a run with no spaces (Japanese) breaks between characters. */
export function wrapText(text: string, size: number, width: number, font: Pick<PdfFont, 'width'>): string[] {
  const fits = (s: string) => font.width(s, size) <= width;
  const lines: string[] = [];
  for (const para of text.split(/\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const ch of word) {
        if (line && !fits(line + ch)) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

// ── DOCX ────────────────────────────────────────────────────────────────────────────────────────────────

export interface DocxParagraph {
  text: string;
  /** `title` / `heading` are bold at 16 / 13 pt; plain text is the Word default. */
  style?: 'title' | 'heading';
}

// XML 1.0 forbids the C0 controls except tab, line feed and carriage return: U+0000–U+0008, U+000B–U+000C and
// U+000E–U+001F, dropped. The class is built from the code points (a control character written in a regex literal is
// what no-control-regex refuses, escaped or not); the five markup characters are escaped.
const XML_FORBIDDEN = new RegExp(
  `[${[[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f]].map(([from, to]) => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`).join('')}]`,
  'g',
);
const xml = (s: string) =>
  s.replace(XML_FORBIDDEN, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The smallest valid WordprocessingML package: content types, the package relationship, one document. */
export async function buildDocx(paragraphs: DocxParagraph[]): Promise<Buffer> {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const run = (p: DocxParagraph) => {
    const props = p.style ? `<w:rPr><w:b/><w:sz w:val="${p.style === 'title' ? 32 : 26}"/></w:rPr>` : '';
    const lines = p.text.split('\n').map((l) => `<w:t xml:space="preserve">${xml(l)}</w:t>`);
    return `<w:p><w:r>${props}${lines.join('<w:br/>')}</w:r></w:p>`;
  };
  const zip = new JSZip();
  // No folder entries: Office packages list parts only.
  const opts = { createFolders: false };
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    opts,
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    opts,
  );
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${paragraphs.map(run).join('')}<w:sectPr/></w:body></w:document>`, opts);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ── CSV ─────────────────────────────────────────────────────────────────────────────────────────────────

/** French-spreadsheet CSV: UTF-8 BOM, `;` separator, every field quoted, formula-looking cells defused. */
export function buildCsv(rows: (string | number)[][]): Buffer {
  const cell = (v: string | number) => {
    const s = String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  // The UTF-8 byte order mark (U+FEFF, escaped: a literal one is invisible) tells Excel the file is UTF-8.
  return Buffer.from(`\uFEFF${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`, 'utf8');
}

// ── ZIP (stored, staged on disk) ────────────────────────────────────────────────────────────────────────

export interface ZipEntry {
  name: string;
  /** Opened one at a time, as the archive reaches it. */
  open: () => Promise<Readable | Buffer>;
}

/** Max size of a classic (non-ZIP64) archive. */
export const ZIP_MAX_BYTES = 0xffffffff;

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A STORED (uncompressed: art is already compressed) zip written to `path`: each entry's bytes are streamed to disk
 * and its CRC and size patched into its local header afterwards, so nothing has to be known in advance and memory
 * holds one chunk (one planche for generated entries). Standard headers, no data descriptors, no ZIP64.
 * ponytail: classic zip caps the archive at 4 GiB and 65 535 entries (RangeError); add ZIP64 records past that.
 * @returns the archive's size in bytes.
 */
export async function writeZip(path: string, entries: ZipEntry[], maxBytes = ZIP_MAX_BYTES): Promise<number> {
  if (entries.length > 0xffff) throw new RangeError('zip: more than 65 535 entries');
  const fh = await open(path, 'w');
  const { time, date } = dosTime(new Date());
  let pos = 0;
  const write = async (buf: Buffer) => {
    if (pos + buf.length > maxBytes) throw new RangeError('zip: archive over the classic 4 GiB limit');
    await fh.write(buf, 0, buf.length, pos);
    pos += buf.length;
  };
  try {
    const central: Buffer[] = [];
    for (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const start = pos;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // UTF-8 names
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt16LE(name.length, 26);
      await write(Buffer.concat([local, name]));
      const src = await e.open();
      let crc = 0;
      let size = 0;
      for await (const chunk of Buffer.isBuffer(src) ? [src] : (src as AsyncIterable<Buffer>)) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        await write(chunk);
      }
      const sums = Buffer.alloc(12);
      sums.writeUInt32LE(crc >>> 0, 0);
      sums.writeUInt32LE(size, 4);
      sums.writeUInt32LE(size, 8);
      await fh.write(sums, 0, 12, start + 14);
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(20, 6);
      head.writeUInt16LE(0x0800, 8);
      head.writeUInt16LE(time, 12);
      head.writeUInt16LE(date, 14);
      sums.copy(head, 16);
      head.writeUInt16LE(name.length, 28);
      head.writeUInt32LE(start, 42);
      central.push(head, name);
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(pos, 16);
    await write(cd);
    await write(end);
    return pos;
  } finally {
    await fh.close();
  }
}
