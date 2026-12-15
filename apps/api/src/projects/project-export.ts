// CS-9 / 5F « Exporter » — what each export of the menu contains, built by the `project-jobs` worker (never on
// the request path). Reads the project with Prisma and the bytes with S3; returns one file. Dependency-light
// like chapter-release.ts: the worker calls it, the request path only validates and queues.
import { join } from 'node:path';
import sharp from 'sharp';
import { DOCX_CONTENT_TYPE, chapterPageNumbers, plancheArt, type PageFileTag, type ProjectExportFormat } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { S3StorageService } from '../media/s3-storage.service';
import { bodyFontBytes } from '../payments/receipts';
import { B5, MM, PdfFile, PdfFont, buildCsv, buildDocx, wrapText, writeZip, type DocxParagraph, type PdfPage, type PdfText } from './export-writers';
import { deriveCases, plainText } from './scenario-documents.service';

/** A refusal the person can act on: the job fails with this French message, without retrying. */
export class ExportRefused extends Error {}

export interface ExportDeps {
  prisma: PrismaService;
  s3: Pick<S3StorageService, 'getObjectBuffer' | 'getObjectStream'>;
}
export interface ExportFile {
  /** Small files in memory; PDF and ZIP are written to a file in the job's temp folder (the worker removes it). */
  body: Buffer | { path: string };
  contentType: string;
  ext: string;
  downloadName: string;
}
export interface ExportJob {
  format: ProjectExportFormat;
  projectId: string;
  chapterId: string | null;
}

const BLEED = 3 * MM; // « fonds perdus »
/** Backstop: a PDF / PNG export reads at most this many planches (a tome is a few hundred). */
export const MAX_EXPORT_PLANCHES = 500;
const tooMany = (n: number) => {
  if (n > MAX_EXPORT_PLANCHES) throw new ExportRefused(`Au plus ${MAX_EXPORT_PLANCHES} planches par export : exportez chapitre par chapitre.`);
};
const CRAFT: Record<string, string> = { scenariste: 'Scénario', dessinateur: 'Dessin', lettreur: 'Lettrage' };
const chapterLabel = (n: number) => (n === 0 ? 'Prologue' : `Ch. ${n}`);
const chapterSlug = (n: number) => (n === 0 ? 'prologue' : `ch${n}`);

// ── Planches ────────────────────────────────────────────────────────────────────────────────────────────

type PlancheRow = { chapterNumber: number; label: string; title: string; validated: boolean; key: string | null };

/** The planches of `chapters` in reading order (chapter number, then slot), each with its art's original key. */
async function loadPlanches(prisma: PrismaService, chapters: { id: string; number: number }[]): Promise<PlancheRow[]> {
  const pages = (await prisma.page.findMany({
    where: { chapterId: { in: chapters.map((c) => c.id) } },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { chapterId: true, title: true, stage: true, fileTags: true, assetLinks: { select: { asset: { select: { kind: true, type: true, filename: true, mediaId: true } } } } },
  })) as unknown as { chapterId: string; title: string; stage: string; fileTags: string[]; assetLinks: { asset: { kind: string | null; type: string; filename: string; mediaId: string } }[] }[];
  const art = pages.map((p) => plancheArt(p.assetLinks.map((l) => l.asset)));
  const ids = art.filter((a) => a !== null).map((a) => a!.mediaId);
  const media = ids.length
    ? ((await prisma.media.findMany({ where: { id: { in: ids } }, select: { id: true, bucketKey: true, variants: true } })) as unknown as { id: string; bucketKey: string; variants: Record<string, string> | null }[])
    : [];
  const keyOf = new Map(media.map((m) => [m.id, m.variants?.['orig'] ?? m.bucketKey]));
  const rows: PlancheRow[] = [];
  for (const c of [...chapters].sort((a, b) => a.number - b.number)) {
    const mine = pages.map((p, i) => ({ p, a: art[i] })).filter(({ p }) => p.chapterId === c.id);
    const numbers = chapterPageNumbers(mine.map(({ p }) => ({ fileTags: p.fileTags as PageFileTag[] })));
    mine.forEach(({ p, a }, i) =>
      rows.push({ chapterNumber: c.number, label: numbers[i]!.label, title: p.title, validated: p.stage === 'valide', key: a ? (keyOf.get(a.mediaId) ?? null) : null }),
    );
  }
  return rows;
}

/** One planche as a flat sRGB image; a non-validated one gets the « Non validée » watermark (a red band
 *  with the words, so it shows even where the worker has no fonts). */
export async function rasterizePlanche(
  input: Buffer,
  opts: { watermark: boolean; format: 'jpeg' | 'png' },
): Promise<{ data: Buffer; width: number; height: number; channels: number }> {
  const base = await sharp(input).rotate().flatten({ background: '#ffffff' }).toColourspace('srgb').png().toBuffer({ resolveWithObject: true });
  const { width, height } = base.info;
  let img = sharp(base.data);
  if (opts.watermark) {
    const size = Math.max(8, Math.round(Math.min(width, height) / 9));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g transform="rotate(-35 ${width / 2} ${height / 2})" opacity="0.3"><rect x="${-width}" y="${height / 2 - size}" width="${width * 3}" height="${size * 2}" fill="#e8261c"/><text x="${width / 2}" y="${height / 2 + size * 0.35}" font-family="sans-serif" font-weight="bold" font-size="${size}" fill="#ffffff" text-anchor="middle">NON VALIDÉE</text></g></svg>`;
    img = img.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]);
  }
  const out = await (opts.format === 'jpeg' ? img.jpeg({ quality: 88 }) : img.png()).toBuffer({ resolveWithObject: true });
  return { data: out.data, width: out.info.width, height: out.info.height, channels: out.info.channels };
}

/** A planche page: B5 (double width for a spread) with the art contained, or bled to the edges for print. */
async function planchePage(deps: ExportDeps, row: PlancheRow, print: boolean): Promise<PdfPage> {
  const img = await rasterizePlanche(await deps.s3.getObjectBuffer(row.key!), { watermark: !row.validated, format: 'jpeg' });
  const trimW = img.width > img.height ? B5.width * 2 : B5.width;
  const bleed = print ? BLEED : 0;
  const W = trimW + 2 * bleed;
  const H = B5.height + 2 * bleed;
  const scale = print ? Math.max(W / img.width, H / img.height) : Math.min(W / img.width, H / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  return {
    width: W,
    height: H,
    ...(print ? { bleed } : {}),
    image: { jpeg: img.data, width: img.width, height: img.height, channels: img.channels, x: (W - w) / 2, y: (H - h) / 2, w, h },
  };
}

// ── The export ──────────────────────────────────────────────────────────────────────────────────────────

/** @param dir the job's temp folder: PDF and ZIP exports are written there, never held whole in memory. */
export async function buildProjectExport(deps: ExportDeps, job: ExportJob, dir: string): Promise<ExportFile> {
  const { prisma } = deps;
  const project = (await prisma.project.findUnique({
    where: { id: job.projectId },
    select: {
      slug: true,
      title: true,
      workId: true,
      work: {
        select: {
          format: true,
          genre: true,
          synopsis: true,
          audienceRating: true,
          // Credits are permanent (retired members included); an erased account's name is not served.
          creators: { orderBy: { order: 'asc' }, select: { role: true, retiredAt: true, account: { select: { displayName: true, deletedAt: true } } } },
        },
      },
    },
  })) as unknown as {
    slug: string | null;
    title: string;
    workId: string;
    work: { format: string; genre: string; synopsis: string | null; audienceRating: string; creators: { role: string; retiredAt: Date | null; account: { displayName: string; deletedAt: Date | null } }[] } | null;
  } | null;
  if (!project) throw new ExportRefused('Projet introuvable.');
  const base = project.slug ?? 'projet';
  const chapters = (await prisma.chapter.findMany({ where: { workId: project.workId }, orderBy: { number: 'asc' }, select: { id: true, number: true, title: true } })) as {
    id: string;
    number: number;
    title: string | null;
  }[];
  const chapter = job.chapterId ? chapters.find((c) => c.id === job.chapterId) : undefined;
  if (job.format.startsWith('chapter-') && !chapter) throw new ExportRefused('Ce chapitre n’existe plus.');
  const chapterName = chapter ? `${base}-${chapterSlug(chapter.number)}` : base;

  switch (job.format) {
    case 'chapter-pdf':
    case 'chapter-png': {
      const rows = (await loadPlanches(prisma, [chapter!])).filter((r) => r.key);
      if (rows.length === 0) throw new ExportRefused('Aucune planche de ce chapitre n’a encore de dessin.');
      tooMany(rows.length);
      if (job.format === 'chapter-pdf') {
        return planchesPdf(deps, dir, rows, `${project.title}, ${chapterLabel(chapter!.number)}`, `${chapterName}-planches`, false);
      }
      const path = join(dir, 'planches.zip');
      await writeZip(
        path,
        rows.map((r) => ({
          name: `P${r.label.split('-').map((n) => n.padStart(2, '0')).join('-')}.png`,
          open: async () => (await rasterizePlanche(await deps.s3.getObjectBuffer(r.key!), { watermark: !r.validated, format: 'png' })).data,
        })),
      );
      return { body: { path }, contentType: 'application/zip', ext: 'zip', downloadName: `${chapterName}-planches.zip` };
    }

    case 'chapter-docx':
    case 'chapter-csv': {
      const scenario = (await prisma.asset.findFirst({
        where: { chapterId: chapter!.id, kind: 'scenario' }, // the chapter scenario = its oldest chapter-scoped scenario file
        orderBy: { createdAt: 'asc' },
        select: { mediaId: true, scenarioDoc: { select: { contentJson: true } } },
      })) as { mediaId: string; scenarioDoc: { contentJson: unknown } | null } | null;
      if (!scenario) throw new ExportRefused('Ce chapitre n’a pas encore de scénario.');
      // ponytail: reads the autosaved projection (`contentJson`), which can trail the live Yjs state by one
      // editing session after a crashed tab (see MaintenanceProcessor D-4); a server-side ydoc projection fixes that.
      const doc = scenario.scenarioDoc?.contentJson ?? null;
      const cases = deriveCases(doc as never);
      const heading = `${project.title}, ${chapterLabel(chapter!.number)}${chapter!.title ? ` : ${chapter!.title}` : ''}`;
      if (job.format === 'chapter-csv') {
        if (cases.length === 0) throw new ExportRefused(doc ? 'Ce scénario n’est pas découpé en cases.' : 'Ce chapitre n’a pas encore de scénario.');
        const rows = [['Case', 'Description', 'Dialogue'], ...cases.map((c) => [c.no, c.description, c.dialogue])];
        return { body: buildCsv(rows), contentType: 'text/csv; charset=utf-8', ext: 'csv', downloadName: `${chapterName}-cases.csv` };
      }
      const docxName = `${chapterName}-scenario.docx`;
      if (!doc) {
        // An imported scenario never opened in the editor: a .docx is handed back as is, a .txt as paragraphs.
        const media = (await prisma.media.findUnique({ where: { id: scenario.mediaId }, select: { bucketKey: true, contentType: true } })) as {
          bucketKey: string;
          contentType: string;
        } | null;
        if (media?.contentType === DOCX_CONTENT_TYPE) {
          return { body: await deps.s3.getObjectBuffer(media.bucketKey), contentType: DOCX_CONTENT_TYPE, ext: 'docx', downloadName: docxName };
        }
        if (media?.contentType !== 'text/plain') throw new ExportRefused('Ce chapitre n’a pas encore de scénario.');
        const text = (await deps.s3.getObjectBuffer(media.bucketKey)).toString('utf8');
        const paras = text.split(/\n{2,}/).map((t) => ({ text: t.trim() })).filter((p) => p.text);
        return { body: await buildDocx([{ text: heading, style: 'title' }, ...paras]), contentType: DOCX_CONTENT_TYPE, ext: 'docx', downloadName: docxName };
      }
      const body: DocxParagraph[] = cases.length
        ? cases.flatMap((c) => [
            { text: `Case ${c.no}`, style: 'heading' as const },
            ...(c.description ? [{ text: c.description }] : []),
            ...(c.dialogue ? [{ text: c.dialogue }] : []),
          ])
        : (((doc as { content?: unknown[] }).content ?? []).map((n) => ({ text: plainText(n), ...((n as { type?: string }).type === 'heading' ? { style: 'heading' as const } : {}) })));
      return { body: await buildDocx([{ text: heading, style: 'title' }, ...body]), contentType: DOCX_CONTENT_TYPE, ext: 'docx', downloadName: docxName };
    }

    case 'tome-print': {
      const rows = await loadPlanches(prisma, chapters);
      if (rows.length === 0 || rows.some((r) => !r.validated || !r.key)) throw new ExportRefused('L’export prêt-presse demande toutes les planches validées.');
      tooMany(rows.length);
      return planchesPdf(deps, dir, rows, project.title, `${base}-pret-presse`, true);
    }

    case 'tome-dossier': {
      const rows = await loadPlanches(prisma, chapters);
      tooMany(rows.filter((r) => r.key).length);
      const counts = new Map<number, number>();
      for (const r of rows) counts.set(r.chapterNumber, (counts.get(r.chapterNumber) ?? 0) + 1);
      const w = project.work;
      const credits = (w?.creators ?? []).filter((c) => !c.account.deletedAt).map((c) => `${c.account.displayName} : ${CRAFT[c.role] ?? c.role}`);
      const font = new PdfFont(bodyFontBytes()); // Unicode: « Shōnen », kana and kanji print as written
      const fiche = fichePages(font, [
        { text: 'Dossier éditeur', size: 9, bold: true, gap: 10 },
        { text: project.title, size: 22, bold: true, gap: 6 },
        { text: [w?.format, w?.genre, w?.audienceRating].filter(Boolean).join(', '), size: 11, gap: 18 },
        { text: 'Synopsis', size: 11, bold: true, gap: 4 },
        { text: w?.synopsis?.trim() || 'Pas encore de synopsis.', size: 10.5, gap: 16 },
        { text: 'Crédits', size: 11, bold: true, gap: 4 },
        ...credits.map((text) => ({ text, size: 10.5, gap: 2 })),
        { text: 'Chapitres', size: 11, bold: true, gap: 4, before: 14 },
        ...chapters.map((c) => {
          const n = counts.get(c.number) ?? 0;
          return { text: `${chapterLabel(c.number)}${c.title ? ` : ${c.title}` : ''}, ${n} planche${n > 1 ? 's' : ''}`, size: 10.5, gap: 2 };
        }),
      ]);
      const path = join(dir, 'dossier.pdf');
      const pdf = await PdfFile.create(path, `${project.title}, dossier éditeur`, font);
      const withArt = rows.filter((x) => x.key);
      await pdf.fill(
        (async function* () {
          yield* fiche;
          for (const r of withArt) yield await planchePage(deps, r, false);
        })(),
      );
      return pdfFile(path, `${base}-dossier-editeur`);
    }

    case 'project-archive':
      return projectArchive(deps, dir, job.projectId, project.title, base, chapters);
  }
}

const pdfFile = (path: string, name: string): ExportFile => ({ body: { path }, contentType: 'application/pdf', ext: 'pdf', downloadName: `${name}.pdf` });

/** Planche pages written to disk one at a time (peak memory: one planche). */
async function planchesPdf(deps: ExportDeps, dir: string, rows: PlancheRow[], title: string, name: string, print: boolean): Promise<ExportFile> {
  const path = join(dir, 'planches.pdf');
  const pdf = await PdfFile.create(path, title);
  await pdf.fill(
    (async function* () {
      for (const r of rows) yield await planchePage(deps, r, print);
    })(),
  );
  return pdfFile(path, name);
}

/** The dossier's fiche: lines flowed top-down on B5 pages (wrapped as measured in the font), a new page when full. */
function fichePages(font: PdfFont, blocks: { text: string; size: number; bold?: boolean; gap: number; before?: number }[]): PdfPage[] {
  const margin = 50;
  const width = B5.width - 2 * margin;
  const pages: PdfText[][] = [[]];
  let y = B5.height - margin;
  for (const b of blocks) {
    y -= b.before ?? 0;
    for (const line of wrapText(b.text, b.size, width, font)) {
      y -= b.size * 1.35;
      if (y < margin) {
        pages.push([]);
        y = B5.height - margin - b.size * 1.35;
      }
      pages[pages.length - 1]!.push({ x: margin, y, size: b.size, text: line, bold: b.bold });
    }
    y -= b.gap;
  }
  return pages.map((texts) => ({ ...B5, texts }));
}

/** « Sources complètes » / « Exporter le projet »: projet.json + every file's current version, each streamed from
 *  storage into the archive file at whatever size its bytes really are (a recorded size is never trusted). */
async function projectArchive(deps: ExportDeps, dir: string, projectId: string, title: string, base: string, chapters: { number: number; title: string | null }[]): Promise<ExportFile> {
  const { prisma } = deps;
  // ponytail: one unpaged read of the project's files (a background job; a project holds hundreds, not millions).
  const assets = (await prisma.asset.findMany({
    where: { projectId },
    orderBy: { createdAt: 'asc' },
    select: { filename: true, kind: true, type: true, currentVersion: true, mediaId: true, chapter: { select: { number: true } }, pageLinks: { select: { page: { select: { title: true } } } } },
  })) as unknown as { filename: string; kind: string | null; type: string; currentVersion: number; mediaId: string; chapter: { number: number } | null; pageLinks: { page: { title: string } }[] }[];
  const media = assets.length
    ? ((await prisma.media.findMany({ where: { id: { in: assets.map((a) => a.mediaId) } }, select: { id: true, bucketKey: true } })) as unknown as { id: string; bucketKey: string }[])
    : [];
  const byId = new Map(media.map((m) => [m.id, m]));
  const files = assets
    .filter((a) => byId.has(a.mediaId))
    .map((a) => ({ ...a, path: `fichiers/${a.filename.replace(/[\\/]+/g, '_').replace(/^\.+$/, '_')}`, media: byId.get(a.mediaId)! }));
  const manifest = Buffer.from(
    JSON.stringify(
      {
        format: 'encre-et-plume/projet',
        version: 1,
        exporteLe: new Date().toISOString(),
        titre: title,
        chapitres: chapters.map((c) => ({ numero: c.number, titre: c.title })),
        fichiers: files.map((f) => ({
          chemin: f.path,
          type: f.kind ?? f.type,
          version: f.currentVersion,
          chapitre: f.chapter?.number ?? null,
          planches: f.pageLinks.map((l) => l.page.title),
        })),
      },
      null,
      2,
    ),
  );
  const entries = [
    { name: 'projet.json', open: async () => manifest },
    ...files.map((f) => ({ name: f.path, open: () => deps.s3.getObjectStream(f.media.bucketKey) })),
  ];
  const path = join(dir, 'sources.zip');
  try {
    await writeZip(path, entries);
  } catch (e) {
    if (e instanceof RangeError) throw new ExportRefused('Les sources dépassent 4 Go : téléchargez les fichiers depuis l’onglet Fichiers.');
    throw e;
  }
  return { body: { path }, contentType: 'application/zip', ext: 'zip', downloadName: `${base}-sources.zip` };
}
