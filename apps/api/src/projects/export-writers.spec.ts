import { Readable } from 'node:stream';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import sharp from 'sharp';
import { B5, buildCsv, buildDocx, buildPdf, wrapText, zipLength, zipStream } from './export-writers';

const collect = async (r: Readable) => {
  const chunks: Buffer[] = [];
  for await (const c of r) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
};

describe('export writers', () => {
  describe('buildPdf', () => {
    it('writes one page per entry with exact xref offsets, a JPEG XObject and WinAnsi text', async () => {
      const jpeg = await sharp({ create: { width: 14, height: 19, channels: 3, background: '#808080' } }).jpeg().toBuffer();
      const pdf = buildPdf(
        [
          { ...B5, image: { jpeg, width: 14, height: 19, channels: 3, x: 0, y: 0, w: B5.width, h: B5.height } },
          { ...B5, texts: [{ x: 50, y: 600, size: 12, text: 'Œuvre « Lame de fond » (été)', bold: true }] },
        ],
        'Lame de fond',
      );
      const s = pdf.toString('latin1');
      expect(s.startsWith('%PDF-1.4')).toBe(true);
      expect(s).toContain('/Count 2');
      expect(s).toContain('/Filter /DCTDecode');
      expect(s).toContain('/MediaBox [0 0 498.9 708.66]');
      // « Œ » is 0x8C in WinAnsi, parentheses are escaped.
      expect(pdf.includes(Buffer.from([0x28, 0x8c]))).toBe(true);
      expect(s).toContain('\\(été\\)');
      // Every xref entry points at its « n 0 obj ».
      const start = Number(/startxref\n(\d+)/.exec(s)![1]);
      expect(s.slice(start, start + 4)).toBe('xref');
      const offsets = [...s.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
      offsets.forEach((o, i) => expect(s.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    });

    it('declares the bleed: TrimBox inside the MediaBox', () => {
      const s = buildPdf([{ width: 100, height: 200, bleed: 8.5 }]).toString('latin1');
      expect(s).toContain('/BleedBox [0 0 100 200] /TrimBox [8.5 8.5 91.5 191.5]');
    });
  });

  it('wrapText keeps lines within the width and words whole', () => {
    const lines = wrapText('un deux trois quatre cinq six sept huit neuf dix', 10, 100); // 20 chars
    expect(lines.every((l) => l.length <= 20)).toBe(true);
    expect(lines.join(' ')).toBe('un deux trois quatre cinq six sept huit neuf dix');
  });

  it('buildDocx is a Word document mammoth reads back', async () => {
    const docx = await buildDocx([
      { text: 'Lame de fond, Ch. 2', style: 'title' },
      { text: 'Case 1', style: 'heading' },
      { text: 'Le quai <la nuit> & la pluie' },
      { text: 'Yuki : « Il ne viendra pas. »\nMaya : « Si. »' },
    ]);
    const { value } = await mammoth.extractRawText({ buffer: docx });
    expect(value).toContain('Lame de fond, Ch. 2');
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

  describe('zipStream', () => {
    it('streams a standard stored zip of exactly zipLength bytes (buffers and streams alike)', async () => {
      const big = Buffer.alloc(200_000, 7);
      const entries = [
        { name: 'projet.json', size: 13, open: async () => Buffer.from('{"titre":"x"}') },
        { name: 'fichiers/planche é.png', size: big.length, open: async () => Readable.from([big.subarray(0, 50_000), big.subarray(50_000)]) },
      ];
      const out = await collect(zipStream(entries));
      expect(out.length).toBe(zipLength(entries));
      const zip = await JSZip.loadAsync(out, { checkCRC32: true });
      expect(await zip.file('projet.json')!.async('string')).toBe('{"titre":"x"}');
      expect((await zip.file('fichiers/planche é.png')!.async('nodebuffer')).equals(big)).toBe(true);
    });

    it('fails when an entry is not the size it announced (the PUT length would lie)', async () => {
      const entries = [{ name: 'a.txt', size: 5, open: async () => Buffer.from('abc') }];
      await expect(collect(zipStream(entries))).rejects.toThrow(/3 bytes read, 5 expected/);
    });
  });
});
