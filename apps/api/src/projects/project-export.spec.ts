import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import sharp from 'sharp';
import * as writers from './export-writers';
import { ExportRefused, MAX_EXPORT_PLANCHES, buildProjectExport as build, rasterizePlanche, type ExportDeps, type ExportJob } from './project-export';

const png = (w: number, h: number, color = '#808080') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
/** A generated file is a Buffer (small) or a path in the job's temp folder (PDF, ZIP: written to disk). */
const collect = async (body: unknown) => (Buffer.isBuffer(body) ? body : readFile((body as { path: string }).path));
let dir: string;
const buildProjectExport = (d: ExportDeps, job: ExportJob) => build(d, job, dir);
/** The lines the fiche lays out (its text is glyph codes in the PDF). */
const ficheLines = jest.spyOn(writers, 'wrapText');

const PROJECT = {
  id: 'proj-1',
  slug: 'lame-de-fond',
  title: 'Lame de fond',
  workId: 'work-1',
  work: {
    format: 'Manga',
    genre: 'Drame',
    synopsis: 'Une ville portuaire, deux sœurs, une tempête.',
    audienceRating: '16+',
    creators: [
      { role: 'scenariste', retiredAt: null, account: { displayName: 'Maya Chen', deletedAt: null } },
      { role: 'dessinateur', retiredAt: null, account: { displayName: 'Théo Martin', deletedAt: null } },
      { role: 'lettreur', retiredAt: null, account: { displayName: 'Compte supprimé', deletedAt: new Date() } },
    ],
  },
};
const CHAPTERS = [
  { id: 'c1', number: 1, title: 'Le port' },
  { id: 'c2', number: 2, title: 'La rencontre' },
];
const link = (mediaId: string, filename = `${mediaId}.png`, kind = 'encrage') => ({ asset: { kind, type: 'dessin', filename, mediaId } });
let PAGES: Record<string, unknown>[];
let images: Record<string, Buffer>;

function deps(over: Record<string, unknown> = {}): { deps: ExportDeps; prisma: Record<string, Record<string, jest.Mock>>; s3: Record<string, jest.Mock> } {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue(PROJECT) },
    chapter: { findMany: jest.fn().mockResolvedValue(CHAPTERS) },
    page: { findMany: jest.fn(({ where }: { where: { chapterId: { in: string[] } } }) => Promise.resolve(PAGES.filter((p) => where.chapterId.in.includes(p['chapterId'] as string)))) },
    media: {
      // `size` is deliberately stale (an upload's pre-strip size): the archive never trusts it.
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, bucketKey: `asset/u/${id}.png`, contentType: 'image/png', size: 999_999, variants: { orig: `asset/u/${id}.png` } }))),
      ),
      findUnique: jest.fn(),
    },
    asset: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
    ...over,
  } as unknown as Record<string, Record<string, jest.Mock>>;
  const s3 = {
    getObjectBuffer: jest.fn((key: string) => Promise.resolve(images[key]!)),
    getObjectStream: jest.fn((key: string) => Promise.resolve(Readable.from([images[key]!]))),
  };
  return { deps: { prisma: prisma as never, s3: s3 as never }, prisma, s3 };
}

beforeAll(async () => {
  images = {
    'asset/u/m1.png': await png(14, 19),
    'asset/u/m2.png': await png(28, 19), // a double planche
    'asset/u/m3.png': await png(14, 19),
  };
});

afterEach(() => rm(dir, { recursive: true, force: true }));
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ep-export-spec-'));
  ficheLines.mockClear();
  PAGES = [
    { chapterId: 'c2', title: 'Le quai', stage: 'valide', fileTags: [], assetLinks: [link('m1')] },
    { chapterId: 'c2', title: 'Il ne viendra pas', stage: 'encrage', fileTags: ['double'], assetLinks: [link('m2')] },
    { chapterId: 'c2', title: 'Sans dessin', stage: 'scenario', fileTags: [], assetLinks: [] },
    { chapterId: 'c1', title: 'Arrivée', stage: 'valide', fileTags: [], assetLinks: [link('m3')] },
  ];
});

describe('rasterizePlanche', () => {
  it('watermarks a non-validated planche (« Les planches non validées sortent filigranées »)', async () => {
    const plain = await rasterizePlanche(images['asset/u/m1.png']!, { watermark: false, format: 'png' });
    const marked = await rasterizePlanche(images['asset/u/m1.png']!, { watermark: true, format: 'png' });
    expect([plain.width, plain.height]).toEqual([14, 19]);
    expect([marked.width, marked.height]).toEqual([14, 19]);
    const [a, b] = await Promise.all([sharp(plain.data).raw().toBuffer(), sharp(marked.data).raw().toBuffer()]);
    expect(a.equals(b)).toBe(false);
  });
});

describe('buildProjectExport', () => {
  it('backstop: refuses a PDF or PNG export past MAX_EXPORT_PLANCHES planches, before reading any', async () => {
    PAGES = Array.from({ length: MAX_EXPORT_PLANCHES + 1 }, (_, i) => ({ chapterId: 'c2', title: `P${i}`, stage: 'valide', fileTags: [], assetLinks: [link('m1')] }));
    const { deps: d, s3 } = deps();
    await expect(buildProjectExport(d, { format: 'chapter-png', projectId: 'proj-1', chapterId: 'c2' })).rejects.toThrow(ExportRefused);
    expect(s3.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('chapter-pdf: one B5 page per planche with art, a double planche on a double-width page', async () => {
    const { deps: d } = deps();
    const file = await buildProjectExport(d, { format: 'chapter-pdf', projectId: 'proj-1', chapterId: 'c2' });
    expect(file).toMatchObject({ contentType: 'application/pdf', ext: 'pdf', downloadName: 'lame-de-fond-ch2-planches.pdf' });
    const s = (await collect(file.body)).toString('latin1');
    expect(s).toContain('/Count 2');
    expect(s).toContain('/MediaBox [0 0 498.9 708.66]');
    expect(s).toContain('/MediaBox [0 0 997.8 708.66]');
  });

  it.each(['chapter-pdf', 'tome-dossier'] as const)('%s: a planche failing mid-way closes the PDF file before the error goes up', async (format) => {
    const abort = jest.spyOn(writers.PdfFile.prototype, 'abort');
    const { deps: d, s3 } = deps();
    s3.getObjectBuffer.mockImplementation((key: string) => (key.includes('m2') ? Promise.reject(new Error('S3 down')) : Promise.resolve(images[key]!)));
    await expect(buildProjectExport(d, { format, projectId: 'proj-1', chapterId: 'c2' })).rejects.toThrow('S3 down');
    expect(abort).toHaveBeenCalledTimes(1);
    abort.mockRestore();
  });

  it('chapter-png: a zip of numbered PNGs, a double planche spans two numbers', async () => {
    const { deps: d } = deps();
    const file = await buildProjectExport(d, { format: 'chapter-png', projectId: 'proj-1', chapterId: 'c2' });
    expect(file.downloadName).toBe('lame-de-fond-ch2-planches.zip');
    const zip = await JSZip.loadAsync(await collect(file.body));
    expect(Object.keys(zip.files).sort()).toEqual(['P01.png', 'P02-03.png']);
  });

  it('refuses a chapter export without any art', async () => {
    PAGES = [{ chapterId: 'c2', title: 'Vide', stage: 'scenario', fileTags: [], assetLinks: [] }];
    const { deps: d } = deps();
    await expect(buildProjectExport(d, { format: 'chapter-pdf', projectId: 'proj-1', chapterId: 'c2' })).rejects.toThrow(ExportRefused);
  });

  it('tome-print: refused while a planche is not validated', async () => {
    const { deps: d } = deps();
    await expect(buildProjectExport(d, { format: 'tome-print', projectId: 'proj-1', chapterId: null })).rejects.toThrow(
      'L’export prêt-presse demande toutes les planches validées.',
    );
  });

  it('tome-print: every chapter in order, with a 3 mm bleed around the B5 trim', async () => {
    PAGES = PAGES.filter((p) => p['stage'] === 'valide');
    const { deps: d, s3 } = deps();
    const file = await buildProjectExport(d, { format: 'tome-print', projectId: 'proj-1', chapterId: null });
    expect(file.downloadName).toBe('lame-de-fond-pret-presse.pdf');
    const s = (await collect(file.body)).toString('latin1');
    expect(s).toContain('/Count 2');
    expect(s).toContain('/TrimBox [8.5 8.5 507.4 717.17]');
    expect(s3.getObjectBuffer.mock.calls.map((c) => c[0])).toEqual(['asset/u/m3.png', 'asset/u/m1.png']); // Ch. 1 before Ch. 2
  });

  it('tome-dossier: a fiche page (title, synopsis, credits without erased accounts, chapters) then the planches', async () => {
    const { deps: d } = deps();
    const file = await buildProjectExport(d, { format: 'tome-dossier', projectId: 'proj-1', chapterId: null });
    expect(file.downloadName).toBe('lame-de-fond-dossier-editeur.pdf');
    expect((file.body as { path: string }).path.startsWith(dir)).toBe(true); // written to the job's temp folder
    const s = (await collect(file.body)).toString('latin1');
    expect(s).toContain('/Count 4'); // fiche + 3 planches with art
    expect(s).toContain('/Subtype /Type0'); // the fiche's text, in the embedded Unicode face
    const shown = ficheLines.mock.calls.flatMap((c) => c[0] as string);
    expect(shown).toEqual(expect.arrayContaining(['Lame de fond', 'Une ville portuaire, deux sœurs, une tempête.', 'Maya Chen : Scénario', 'Ch. 2 : La rencontre, 3 planches']));
    expect(shown.join('\n')).not.toContain('Compte supprimé');
  });

  const DOC = {
    type: 'doc',
    content: [
      {
        type: 'caseBlock',
        attrs: { no: 1 },
        content: [
          { type: 'caseDescription', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Le quai, la nuit.' }] }] },
          { type: 'caseDialogue', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Yuki : Il ne viendra pas.' }] }] },
        ],
      },
      {
        type: 'caseBlock',
        attrs: { no: 2 },
        content: [{ type: 'caseDescription', content: [{ type: 'paragraph', content: [{ type: 'text', text: '=Gros plan' }] }] }],
      },
    ],
  };

  it('chapter-docx: the chapter scenario, case by case', async () => {
    const { deps: d } = deps({ asset: { findFirst: jest.fn().mockResolvedValue({ mediaId: 'ms', scenarioDoc: { contentJson: DOC } }), findMany: jest.fn() } });
    const file = await buildProjectExport(d, { format: 'chapter-docx', projectId: 'proj-1', chapterId: 'c2' });
    expect(file.downloadName).toBe('lame-de-fond-ch2-scenario.docx');
    const { value } = await mammoth.extractRawText({ buffer: await collect(file.body) });
    expect(value).toContain('Lame de fond, Ch. 2 : La rencontre');
    expect(value).toContain('Case 1');
    expect(value).toContain('Le quai, la nuit.');
    expect(value).toContain('Yuki : Il ne viendra pas.');
  });

  it('chapter-docx: an imported .docx scenario never opened in the editor is handed back as is', async () => {
    images['asset/u/ms.docx'] = Buffer.from('PK\x03\x04docx');
    const { deps: d } = deps({
      asset: { findFirst: jest.fn().mockResolvedValue({ mediaId: 'ms', scenarioDoc: null }), findMany: jest.fn() },
      media: {
        findMany: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({ id: 'ms', bucketKey: 'asset/u/ms.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
      },
    });
    const file = await buildProjectExport(d, { format: 'chapter-docx', projectId: 'proj-1', chapterId: 'c2' });
    expect((await collect(file.body)).toString('latin1')).toBe('PK\x03\x04docx');
  });

  it('chapter-docx / -csv: refused when the chapter has no scenario', async () => {
    const { deps: d } = deps();
    await expect(buildProjectExport(d, { format: 'chapter-csv', projectId: 'proj-1', chapterId: 'c2' })).rejects.toThrow('Ce chapitre n’a pas encore de scénario.');
  });

  it('chapter-csv: one row per case, formula-looking cells defused', async () => {
    const { deps: d } = deps({ asset: { findFirst: jest.fn().mockResolvedValue({ mediaId: 'ms', scenarioDoc: { contentJson: DOC } }), findMany: jest.fn() } });
    const file = await buildProjectExport(d, { format: 'chapter-csv', projectId: 'proj-1', chapterId: 'c2' });
    expect(file.downloadName).toBe('lame-de-fond-ch2-cases.csv');
    const csv = (await collect(file.body)).toString('utf8');
    expect(csv).toContain('"Case";"Description";"Dialogue"');
    expect(csv).toContain('"1";"Le quai, la nuit.";"Yuki : Il ne viendra pas."');
    expect(csv).toContain('"2";"\'=Gros plan";""');
  });

  it('project-archive: projet.json and every current file, written to disk at the size the bytes really are', async () => {
    const assets = [
      { filename: 'P01_encrage.png', kind: 'encrage', type: 'dessin', currentVersion: 3, mediaId: 'm1', chapter: { number: 2 }, pageLinks: [{ page: { title: 'Le quai' } }] },
      { filename: '../../decor.png', kind: 'ressource', type: 'dessin', currentVersion: 1, mediaId: 'm3', chapter: null, pageLinks: [] },
    ];
    const { deps: d } = deps({ asset: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue(assets) } });
    const file = await buildProjectExport(d, { format: 'project-archive', projectId: 'proj-1', chapterId: null });
    expect(file).toMatchObject({ contentType: 'application/zip', downloadName: 'lame-de-fond-sources.zip' });
    const zip = await JSZip.loadAsync(await collect(file.body), { checkCRC32: true });
    expect(Object.keys(zip.files).sort()).toEqual(['fichiers/.._.._decor.png', 'fichiers/P01_encrage.png', 'projet.json']);
    const manifest = JSON.parse(await zip.file('projet.json')!.async('string'));
    expect(manifest).toMatchObject({
      titre: 'Lame de fond',
      chapitres: [{ numero: 1, titre: 'Le port' }, { numero: 2, titre: 'La rencontre' }],
      fichiers: expect.arrayContaining([expect.objectContaining({ chemin: 'fichiers/P01_encrage.png', version: 3, chapitre: 2, planches: ['Le quai'] })]),
    });
  });
});
