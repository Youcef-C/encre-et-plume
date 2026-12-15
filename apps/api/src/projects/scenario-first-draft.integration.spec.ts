/**
 * CS-19 Q3 fix round 1 against a REAL Postgres, through the real AssetsService: a member WITHOUT « Fusion » who
 * writes the first scenario of a blank planche in the editor gets it linked to the planche at once. It replaces
 * nothing, so it is not a proposal; otherwise the draft would vanish on the next open and every save would
 * materialize another file.
 *
 * Gated like the other integration suites: if the database is unreachable the suite skips. :5436 only.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ScenarioDocumentsService } from './scenario-documents.service';
import { AssetsService } from './assets.service';
import { dbUnreachable } from '../prisma/db-gate';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
let dbAvailable = false;
const created = { ownerId: '', writerId: '', workId: '', projectId: '', pageId: '' };
let service: ScenarioDocumentsService;

// Storage is not under test: an ingest registers a ready Media row, as the real one does after the upload.
const media = {
  ingestAsset: (ownerId: string, body: Buffer, contentType: string) =>
    prisma.media.create({ data: { ownerId, kind: 'asset', bucketKey: `cs19q3/${randomUUID()}.html`, contentType, size: body.length, status: 'ready', visibility: 'private' } }),
  deleteMediaById: async () => undefined,
};
const s3 = { getObjectBuffer: async () => Buffer.from(''), presignGet: async () => 'https://signed', publicUrl: (k: string) => k };

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('scenario-first-draft.integration');
    return;
  }
  const tag = randomUUID().slice(0, 8);
  const person = (k: string) =>
    prisma.account.create({ data: { displayName: `Q3 ${k} ${tag}`, email: `q3-${k}-${tag}@example.test`, passwordHash: 'x', profileSlug: `q3-${k}-${tag}` } });
  const [owner, writer] = [await person('owner'), await person('writer')];
  const work = await prisma.work.create({ data: { slug: `q3-${tag}`, title: 'Q3', genre: 'Seinen' } });
  const project = await prisma.project.create({ data: { ownerId: owner.id, title: 'Q3', slug: `q3-${tag}`, workId: work.id } });
  await prisma.workCreator.create({ data: { workId: work.id, accountId: owner.id, role: 'scenariste', order: 0, groupRole: 'leader', sharePct: 100 } });
  // The craft defaults: Écriture + Corrections, no « Fusion ».
  await prisma.workCreator.create({ data: { workId: work.id, accountId: writer.id, role: 'scenariste', order: 1, groupRole: 'member', sharePct: 0, permissions: ['ecriture', 'corrections'] } });
  const chapter = await prisma.chapter.create({ data: { workId: work.id, number: 1 } });
  const page = await prisma.page.create({
    data: { projectId: project.id, chapterId: chapter.id, title: 'Planche vierge', stage: 'scenario', position: 0, fileTags: [], linkedFileIds: [], createdById: owner.id },
  });
  Object.assign(created, { ownerId: owner.id, writerId: writer.id, workId: work.id, projectId: project.id, pageId: page.id });
  const notifications = { create: async () => null };
  const assets = new AssetsService(prisma as never, media as never, s3 as never, undefined, notifications as never);
  service = new ScenarioDocumentsService(prisma as never, media as never, assets, { emitMaterialized: () => undefined } as never, s3 as never);
});

afterAll(async () => {
  if (dbAvailable && created.projectId) {
    await prisma.page.deleteMany({ where: { projectId: created.projectId } }).catch(() => undefined);
    await prisma.asset.deleteMany({ where: { projectId: created.projectId } }).catch(() => undefined);
    await prisma.chapter.deleteMany({ where: { workId: created.workId } }).catch(() => undefined);
    await prisma.project.delete({ where: { id: created.projectId } }).catch(() => undefined);
    await prisma.workCreator.deleteMany({ where: { workId: created.workId } }).catch(() => undefined);
    await prisma.work.delete({ where: { id: created.workId } }).catch(() => undefined);
    await prisma.media.deleteMany({ where: { ownerId: { in: [created.ownerId, created.writerId] } } }).catch(() => undefined);
    await prisma.account.deleteMany({ where: { id: { in: [created.ownerId, created.writerId] } } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

const maybe = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!dbAvailable) return;
    await fn();
  });

const save = (html: string) =>
  service.autosave(created.writerId, created.pageId, {
    ydocState: Buffer.from([0, 0]).toString('base64'),
    contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: html }] }] } as never,
    html: `<p>${html}</p>`,
  });

describe('CS-19 Q3 · the editor first draft of a blank planche · real Postgres', () => {
  maybe('a member without « Fusion » links their first scenario directly; the next open finds it, no duplicate', async () => {
    const first = await save('Rin entre dans le sanctuaire.');
    expect(first.materialized).not.toBeNull();
    const assetId = first.materialized!.assetId;

    expect(await prisma.assetPageLink.findMany({ where: { pageId: created.pageId }, select: { assetId: true } })).toEqual([{ assetId }]);
    expect(await prisma.assetLinkProposal.count({ where: { pageId: created.pageId } })).toBe(0);
    expect((await prisma.page.findUniqueOrThrow({ where: { id: created.pageId } })).linkedFileIds).toEqual([assetId]);

    const reopened = await service.getDocument(created.writerId, created.pageId);
    expect(reopened.asset?.id).toBe(assetId);

    const second = await save('Rin entre dans le sanctuaire, enfin.');
    expect(second.materialized).toBeNull(); // saved into the same draft
    expect(await prisma.asset.count({ where: { projectId: created.projectId, type: 'scenario' } })).toBe(1);
  });
});
