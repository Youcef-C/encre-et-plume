/**
 * Studio 1B « Découper » against a REAL Postgres: the chapter row lock (SELECT … FOR UPDATE) and the
 * idempotency key are only provable on a database that actually runs two transactions at once.
 *
 * Gated like scenario-compaction.integration.spec.ts: if the database is unreachable the suite skips.
 * Creates its own account / work / project / chapters and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ScenarioDocumentsService } from './scenario-documents.service';
import { dbUnreachable } from '../prisma/db-gate';

// Direct connection (transaction-scoped locks, rows created and destroyed). :5436 is the E&P database.
process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
let dbAvailable = false;
const created = { accountId: '', workId: '', projectId: '' };
let service: ScenarioDocumentsService;

const block = (no: number, text: string) => ({
  type: 'caseBlock',
  attrs: { no },
  content: [{ type: 'caseDescription', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }],
});

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('decoupage.integration');
    return;
  }
  const tag = randomUUID().slice(0, 8);
  const account = await prisma.account.create({ data: { displayName: `Découpage ${tag}`, email: `decoupage-${tag}@example.test`, passwordHash: 'x', profileSlug: `decoupage-${tag}` } });
  const work = await prisma.work.create({ data: { slug: `decoupage-${tag}`, title: 'Découpage', genre: 'Seinen' } });
  const project = await prisma.project.create({ data: { ownerId: account.id, title: 'Découpage', slug: `decoupage-${tag}`, workId: work.id } });
  Object.assign(created, { accountId: account.id, workId: work.id, projectId: project.id });
  // Only Prisma is exercised: the cut never uploads, links or broadcasts.
  service = new ScenarioDocumentsService(prisma as never, {} as never, {} as never, {} as never, {} as never);
});

afterAll(async () => {
  if (dbAvailable && created.projectId) {
    await prisma.page.deleteMany({ where: { projectId: created.projectId } }).catch(() => undefined);
    await prisma.asset.deleteMany({ where: { projectId: created.projectId } }).catch(() => undefined);
    await prisma.chapter.deleteMany({ where: { workId: created.workId } }).catch(() => undefined);
    await prisma.project.delete({ where: { id: created.projectId } }).catch(() => undefined);
    await prisma.work.delete({ where: { id: created.workId } }).catch(() => undefined);
    await prisma.account.delete({ where: { id: created.accountId } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

/** A fresh chapter whose scenario holds two written blocks (no editor opened: the projection is read). */
async function chapterWithScenario(number: number): Promise<string> {
  const chapter = await prisma.chapter.create({ data: { workId: created.workId, number } });
  const asset = await prisma.asset.create({
    data: { projectId: created.projectId, chapterId: chapter.id, kind: 'scenario', type: 'scenario', filename: `chapitre-${number}-${randomUUID().slice(0, 6)}.html`, size: 1, mediaId: randomUUID() },
  });
  await prisma.scenarioDocument.create({
    data: { assetId: asset.id, ydocState: Buffer.alloc(0), template: 'prose', contentJson: { type: 'doc', content: [block(1, 'Le quai, au matin.'), block(2, 'Kenji arrive.')] } },
  });
  return chapter.id;
}

const planches = (chapterId: string) =>
  prisma.page.findMany({ where: { chapterId }, orderBy: { position: 'asc' }, select: { title: true, position: true } });

const maybe = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!dbAvailable) return;
    await fn();
  });

describe('Studio 1B découpage · real Postgres', () => {
  maybe('two concurrent cuts of one proposal (two dialogs): one appends, the other is refused, never a double', async () => {
    const chapterId = await chapterWithScenario(1);
    const { revision } = await service.proposeDecoupage(created.accountId, chapterId);

    const results = await Promise.allSettled([
      service.applyDecoupage(created.accountId, chapterId, { revision, key: randomUUID() }),
      service.applyDecoupage(created.accountId, chapterId, { revision, key: randomUUID() }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<{ created: number }>).value)).toEqual([{ created: 2 }]);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409 });
    expect(await planches(chapterId)).toEqual([
      { title: 'Le quai, au matin.', position: 0 },
      { title: 'Kenji arrive.', position: 1 },
    ]);
  });

  maybe('the same key sent twice at once (a double click, a retried request) cuts once and answers both alike', async () => {
    const chapterId = await chapterWithScenario(2);
    const { revision } = await service.proposeDecoupage(created.accountId, chapterId);
    const key = randomUUID();

    const [a, b] = await Promise.all([
      service.applyDecoupage(created.accountId, chapterId, { revision, key }),
      service.applyDecoupage(created.accountId, chapterId, { revision, key }),
    ]);

    expect(a).toEqual({ created: 2 });
    expect(b).toEqual({ created: 2 });
    expect(await planches(chapterId)).toHaveLength(2);
    // …and a later repeat still answers from the record, without cutting.
    expect(await service.applyDecoupage(created.accountId, chapterId, { revision, key })).toEqual({ created: 2 });
    expect(await planches(chapterId)).toHaveLength(2);
    expect(await prisma.chapterDecoupage.count({ where: { chapterId } })).toBe(1);
  });
});
