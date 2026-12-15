// CS-9 / 5F « Exporter » — the three file writers the exports need, dependency-free (no PDF/DOCX/ZIP library:
// each format is a few dozen lines at the level these exports use it). Pure: bytes in, bytes out.
import { createReadStream, createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import JSZip from 'jszip';

// ── PDF ─────────────────────────────────────────────────────────────────────────────────────────────────

/** 1 mm in PDF points. B5 (JIS-free ISO B5, the French manga trim) is 176 × 250 mm. */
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

// The WinAnsi code points outside Latin-1 that French copy uses (the standard 14 fonts' encoding).
const WIN_ANSI: Record<string, number> = { '€': 0x80, '…': 0x85, 'Œ': 0x8c, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97, 'œ': 0x9c, 'Ÿ': 0x9f };

function pdfString(text: string): Buffer {
  const out: number[] = [0x28];
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
    const c = ch.codePointAt(0)!;
    const b = c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : (WIN_ANSI[ch] ?? 0x3f);
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c);
    out.push(b);
  }
  out.push(0x29);
  return Buffer.from(out);
}

const ascii = (s: string) => Buffer.from(s, 'latin1');
const num = (n: number) => String(Math.round(n * 100) / 100);

/** A PDF 1.4 of image and text pages (Helvetica, WinAnsi). The xref offsets are exact; no compression. */
export function buildPdf(pages: PdfPage[], title = ''): Buffer {
  const bodies: Buffer[] = [];
  const alloc = () => bodies.push(Buffer.alloc(0));
  const set = (n: number, b: Buffer) => {
    bodies[n - 1] = b;
  };
  const stream = (dict: string, data: Buffer) => Buffer.concat([ascii(`${dict}\nstream\n`), data, ascii('\nendstream')]);

  const catalog = alloc();
  const pagesObj = alloc();
  const f1 = alloc();
  const f2 = alloc();
  const info = alloc();
  set(f1, ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  set(f2, ascii('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
  set(info, Buffer.concat([ascii('<< /Producer (Encre & Plume) /Title '), pdfString(title), ascii(' >>')]));

  const kids: number[] = [];
  for (const p of pages) {
    const pageObj = alloc();
    const contentObj = alloc();
    const imageObj = p.image ? alloc() : 0;
    const ops: Buffer[] = [];
    if (p.image) {
      const im = p.image;
      ops.push(ascii(`q ${num(im.w)} 0 0 ${num(im.h)} ${num(im.x)} ${num(im.y)} cm /Im0 Do Q\n`));
      const space = im.channels === 1 ? 'DeviceGray' : 'DeviceRGB';
      set(imageObj, stream(`<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /${space} /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>`, im.jpeg));
    }
    for (const t of p.texts ?? []) {
      ops.push(Buffer.concat([ascii(`BT /${t.bold ? 'F2' : 'F1'} ${num(t.size)} Tf ${num(t.x)} ${num(t.y)} Td `), pdfString(t.text), ascii(' Tj ET\n')]));
    }
    const content = Buffer.concat(ops);
    set(contentObj, stream(`<< /Length ${content.length} >>`, content));
    const box = `[0 0 ${num(p.width)} ${num(p.height)}]`;
    const b = p.bleed ?? 0;
    const boxes = b > 0 ? ` /BleedBox ${box} /TrimBox [${num(b)} ${num(b)} ${num(p.width - b)} ${num(p.height - b)}]` : '';
    const xobj = imageObj ? ` /XObject << /Im0 ${imageObj} 0 R >>` : '';
    set(pageObj, ascii(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox ${box}${boxes} /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xobj} >> /Contents ${contentObj} 0 R >>`));
    kids.push(pageObj);
  }
  set(pagesObj, ascii(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`));
  set(catalog, ascii(`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`));

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0]!.length;
  const offsets: number[] = [];
  bodies.forEach((body, i) => {
    offsets.push(offset);
    const chunk = Buffer.concat([ascii(`${i + 1} 0 obj\n`), body, ascii('\nendobj\n')]);
    parts.push(chunk);
    offset += chunk.length;
  });
  const xref = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(ascii(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** Greedy word wrap for Helvetica at `size` points in `width` points (average glyph ≈ 0.5 em). */
export function wrapText(text: string, size: number, width: number): string[] {
  const max = Math.max(10, Math.floor(width / (size * 0.5)));
  const lines: string[] = [];
  for (const para of text.split(/\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > max) {
        lines.push(line);
        line = '';
      }
      line = line ? `${line} ${word}` : word;
      while (line.length > max) {
        lines.push(line.slice(0, max));
        line = line.slice(max);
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

// XML 1.0 forbids most C0 controls; escape the five markup characters.
const xml = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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
  return Buffer.from(`﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`, 'utf8');
}

// ── ZIP (stored, streamed) ──────────────────────────────────────────────────────────────────────────────

export interface ZipEntry {
  name: string;
  /** Exact byte size (known up front so the archive length is too: S3 needs it for a streamed PUT). */
  size: number;
  open: () => Promise<Readable | Buffer>;
}

/** Max size of a classic (non-ZIP64) archive. */
export const ZIP_MAX_BYTES = 0xffffffff;

/** The exact byte length `zipStream(entries)` will produce. */
export function zipLength(entries: Pick<ZipEntry, 'name' | 'size'>[]): number {
  return entries.reduce((n, e) => n + 30 + 46 + 2 * Buffer.byteLength(e.name) + e.size, 22);
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A STORED (uncompressed: art files are already compressed) zip, written as it is read: memory holds one
 * chunk, disk holds one entry at a time (its CRC must be known before its local header, so a streamed entry
 * is staged in a temp file first). Standard headers, no data descriptors, no ZIP64.
 * ponytail: classic zip caps the archive at 4 GiB and 65 535 entries (callers check `zipLength`); add ZIP64
 * records when a project's sources outgrow that.
 */
export function zipStream(entries: ZipEntry[]): Readable {
  const { time, date } = dosTime(new Date());
  async function* generate(): AsyncGenerator<Buffer> {
    const central: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const src = await e.open();
      let crc = 0;
      let size = 0;
      let tmp: string | null = null;
      try {
        if (Buffer.isBuffer(src)) {
          crc = crc32(src);
          size = src.length;
        } else {
          tmp = join(tmpdir(), `ep-zip-${randomUUID()}`);
          const out = createWriteStream(tmp);
          for await (const chunk of src as AsyncIterable<Buffer>) {
            crc = crc32(chunk, crc);
            size += chunk.length;
            if (!out.write(chunk)) await once(out, 'drain');
          }
          out.end();
          await once(out, 'finish');
        }
        if (size !== e.size) throw new Error(`zip entry ${e.name}: ${size} bytes read, ${e.size} expected`);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6); // UTF-8 names
        local.writeUInt16LE(0, 8); // stored
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(crc >>> 0, 14);
        local.writeUInt32LE(size, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        yield Buffer.concat([local, name]);
        if (Buffer.isBuffer(src)) yield src;
        else for await (const chunk of createReadStream(tmp!)) yield chunk as Buffer;

        const head = Buffer.alloc(46);
        head.writeUInt32LE(0x02014b50, 0);
        head.writeUInt16LE(20, 4);
        head.writeUInt16LE(20, 6);
        head.writeUInt16LE(0x0800, 8);
        head.writeUInt16LE(0, 10);
        head.writeUInt16LE(time, 12);
        head.writeUInt16LE(date, 14);
        head.writeUInt32LE(crc >>> 0, 16);
        head.writeUInt32LE(size, 20);
        head.writeUInt32LE(size, 24);
        head.writeUInt16LE(name.length, 28);
        head.writeUInt32LE(offset, 42);
        central.push(head, name);
        offset += 30 + name.length + size;
      } finally {
        if (tmp) await unlink(tmp).catch(() => undefined);
      }
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    yield cd;
    yield end;
  }
  return Readable.from(generate());
}
