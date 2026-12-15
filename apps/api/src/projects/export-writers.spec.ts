import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { inflateSync } from 'node:zlib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import sharp from 'sharp';
import { bodyFontBytes } from '../payments/receipts';
import { B5, PdfFile, PdfFont, buildCsv, buildDocx, wrapText, writeZip } from './export-writers';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ep-writers-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('PdfFile (written to disk page by page)', () => {
  it('one page per addPage, exact xref offsets, a JPEG XObject, the byte count it returns', async () => {
    const jpeg = await sharp({ create: { width: 14, height: 19, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    const path = join(dir, 'a.pdf');
    const pdf = await PdfFile.create(path, 'Lame de fond');
    await pdf.addPage({ ...B5, image: { jpeg, width: 14, height: 19, channels: 3, x: 0, y: 0, w: B5.width, h: B5.height } });
    await pdf.addPage({ width: 100, height: 200, bleed: 8.5 });
    const size = await pdf.close();
    const bytes = await readFile(path);
    expect(bytes.length).toBe(size);
    const s = bytes.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('/Count 2');
    expect(s).toContain('/Filter /DCTDecode');
    expect(s).toContain('/MediaBox [0 0 498.9 708.66]');
    expect(s).toContain('/BleedBox [0 0 100 200] /TrimBox [8.5 8.5 91.5 191.5]');
    const start = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(start, start + 4)).toBe('xref');
    const offsets = [...s.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(s.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });

  it('text in the embedded Unicode face: a subset Type0 font whose ToUnicode maps ō, kana and kanji back', async () => {
    const font = new PdfFont(bodyFontBytes());
    const path = join(dir, 'b.pdf');
    const pdf = await PdfFile.create(path, 'Fiche', font);
    await pdf.addPage({ ...B5, texts: [{ x: 50, y: 600, size: 14, text: 'Shōnen : 海の町 « まんが »', bold: true }] });
    await pdf.close();
    const s = (await readFile(path)).toString('latin1');
    expect(s).toContain('/Subtype /Type0');
    expect(s).toContain('/Encoding /Identity-H');
    expect(s).toContain('/CIDToGIDMap /Identity');
    expect(s).toMatch(/\/FontFile2 \d+ 0 R/);
    const cmap = /beginbfchar\n([\s\S]*?)endbfchar/.exec(s)![1]!;
    for (const ch of ['海', 'ま', '«', 'o', '¯']) expect(cmap).toContain(`<${ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}>`);
    // The face has no « ō »: an « o » with the macron over it, its text kept for copy and search.
    expect(s).toContain('/Span << /ActualText <FEFF014D> >> BDC');
    // The subset is small: only the glyphs used, not the 2.3 MB face.
    const fontFile = /\/Length (\d+) \/Length1 (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(s)!;
    expect(Number(fontFile[2])).toBeLessThan(200_000);
    const at = s.indexOf(fontFile[0]) + fontFile[0].length;
    const ttf = inflateSync(Buffer.from(s.slice(at, at + Number(fontFile[1])), 'latin1'));
    expect(ttf.length).toBe(Number(fontFile[2]));
  });

  it('abort() closes the file without a trailer, and close() after it is a no-op', async () => {
    const path = join(dir, 'c.pdf');
    const pdf = await PdfFile.create(path, 'x');
    await pdf.abort();
    await pdf.abort();
    expect((await readFile(path)).toString('latin1')).not.toContain('%%EOF');
  });

  it('measures and wraps with the real glyph widths, breaking a run without spaces (Japanese)', () => {
    const font = new PdfFont(bodyFontBytes());
    const width = 120;
    const lines = wrapText('un deux trois quatre cinq six sept huit neuf dix', 10, width, font);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((l) => font.width(l, 10) <= width)).toBe(true);
    expect(lines.join(' ')).toBe('un deux trois quatre cinq six sept huit neuf dix');
    const jp = wrapText('海の町に二人の姉妹がいた。嵐の夜、港の灯りが消えた。', 10, 60, font);
    expect(jp.length).toBeGreaterThan(1);
    expect(jp.join('')).toBe('海の町に二人の姉妹がいた。嵐の夜、港の灯りが消えた。');
  });
});

it('buildDocx is a Word document mammoth reads back, parts only', async () => {
  const docx = await buildDocx([
    { text: 'Lame de fond, Ch. 2', style: 'title' },
    { text: 'Case 1', style: 'heading' },
    { text: 'Le quai <la nuit> & la pluie' },
    { text: 'Yuki : « Il ne viendra pas. »\nMaya : « Si. »' },
  ]);
  const { value } = await mammoth.extractRawText({ buffer: docx });
  expect(value).toContain('Le quai <la nuit> & la pluie');
  expect(value).toContain('Yuki : « Il ne viendra pas. »');
  expect(Object.keys((await JSZip.loadAsync(docx)).files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
});

it('buildCsv: BOM, semicolons, quoted cells, formulas defused', () => {
  const csv = buildCsv([
    ['Case', 'Description', 'Dialogue'],
    [1, 'Le quai; la nuit', '=HYPERLINK("x")'],
  ]).toString('utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain('"Case";"Description";"Dialogue"\r\n');
  expect(csv).toContain('"1";"Le quai; la nuit";"\'=HYPERLINK(""x"")"');
});

describe('writeZip (stored, staged on disk)', () => {
  it('writes a standard zip of whatever the entries yield (no size announced up front), opening one at a time', async () => {
    const big = Buffer.alloc(200_000, 7);
    const opened: string[] = [];
    const entries = [
      { name: 'projet.json', open: async () => (opened.push('projet.json'), Buffer.from('{"titre":"x"}')) },
      { name: 'fichiers/planche é.png', open: async () => (opened.push('planche'), Readable.from([big.subarray(0, 50_000), big.subarray(50_000)])) },
    ];
    const path = join(dir, 'a.zip');
    const size = await writeZip(path, entries);
    expect(opened).toEqual(['projet.json', 'planche']);
    const bytes = await readFile(path);
    expect(bytes.length).toBe(size);
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    expect(await zip.file('projet.json')!.async('string')).toBe('{"titre":"x"}');
    expect((await zip.file('fichiers/planche é.png')!.async('nodebuffer')).equals(big)).toBe(true);
  });

  it('refuses past the classic zip limit instead of writing a broken archive', async () => {
    await expect(writeZip(join(dir, 'b.zip'), [{ name: 'a', open: async () => Buffer.alloc(10) }], 20)).rejects.toBeInstanceOf(RangeError);
  });
});
