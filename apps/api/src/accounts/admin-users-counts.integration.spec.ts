/**
 * AD-1 against a REAL Postgres: the users table's live counts (AccountsService.countsFor, SQL for a whole
 * page) agree with receivedReportsWhere (the reports filter), and retired credits and decided reports
 * do not count. Skips when the database is unreachable (see db-gate). Needs DIRECT_DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { dbUnreachable } from '../prisma/db-gate';
import { AccountsService } from './accounts.service';
import { OPEN_REPORT_STATUSES, receivedReportsWhere } from '../reports/received-reports';

process.env['DATABASE_URL'] = process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5433/encre_et_plume?schema=public';

const prisma = new PrismaClient();
let dbAvailable = false;
const tag = randomUUID().slice(0, 8);
const ids: Record<string, string> = {};

const account = (slug: string) =>
  prisma.account.create({ data: { displayName: `Counts ${slug} ${tag}`, email: `cnt-${slug}-${tag}@example.test`, passwordHash: 'x', profileSlug: `cnt-${slug}-${tag}` } });
const work = (slug: string, published: boolean) =>
  prisma.work.create({ data: { slug: `cnt-${slug}-${tag}`, title: `Counts ${slug} ${tag}`, genre: 'Shōnen', ...(published ? { publishedAt: new Date() } : {}) } });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('admin-users-counts.integration');
    return;
  }
  const [a, b] = await Promise.all([account('a'), account('b')]);
  const [pub, draft, retired] = await Promise.all([work('pub', true), work('draft', false), work('retired', true)]);
  const credit = (workId: string, accountId: string, retiredAt?: Date) => prisma.workCreator.create({ data: { workId, accountId, role: 'scenariste', ...(retiredAt ? { retiredAt } : {}) } });
  await Promise.all([credit(pub.id, a.id), credit(draft.id, a.id), credit(retired.id, a.id, new Date())]);
  const comment = await prisma.comment.create({ data: { targetType: 'work', targetId: pub.id, authorId: a.id, body: `x ${tag}` } });
  const report = (targetType: 'profile' | 'comment' | 'work', targetId: string, status: 'queued' | 'dismissed' = 'queued') =>
    prisma.report.create({ data: { targetType, targetId, reporterId: b.id, reason: 'spam', status } });
  // A: one open on the profile, one on the comment it wrote, one dismissed, one on its RETIRED credit (not counted).
  await report('profile', a.id);
  await report('comment', comment.id);
  await report('profile', a.id, 'dismissed');
  await report('work', retired.id);
  // A heavy writer: more comments than Postgres takes bind parameters (65 535), none of them reported.
  await prisma.$executeRaw`INSERT INTO "Comment" (id, "targetType", "targetId", "authorId", body)
    SELECT gen_random_uuid(), 'work', ${pub.id}::uuid, ${a.id}::uuid, 'bulk' FROM generate_series(1, 70000)`;
  Object.assign(ids, { a: a.id, b: b.id, pub: pub.id, draft: draft.id, retired: retired.id, comment: comment.id });
});

afterAll(async () => {
  if (dbAvailable) {
    // Found by this run's tag, not by the ids beforeAll collected at its very end: a beforeAll that fails
    // half-way (or a timeout) leaves ids empty and would leak every row it already created.
    const people = (await prisma.account.findMany({ where: { email: { endsWith: `-${tag}@example.test`, startsWith: 'cnt-' } }, select: { id: true } })).map((p) => p.id);
    const works = (await prisma.work.findMany({ where: { slug: { endsWith: `-${tag}`, startsWith: 'cnt-' } }, select: { id: true } })).map((w) => w.id);
    await prisma.report.deleteMany({ where: { reporterId: { in: people } } });
    await prisma.comment.deleteMany({ where: { authorId: { in: people } } });
    await prisma.workCreator.deleteMany({ where: { OR: [{ accountId: { in: people } }, { workId: { in: works } }] } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
    await prisma.account.deleteMany({ where: { id: { in: people } } });
  }
  await prisma.$disconnect();
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dbAvailable ? fn() : undefined));

describe('AD-1 users counts', () => {
  maybe('countsFor counts published active credits and open received reports, and agrees with receivedReportsWhere', async () => {
    const service = new AccountsService(prisma as never, null as never, null as never, null as never);
    const counts = await service.countsFor([ids.a, ids.b]);
    expect(counts.get(ids.a)).toEqual({ worksPublished: 1, reportsOpen: 2 });
    expect(counts.get(ids.b)).toEqual({ worksPublished: 0, reportsOpen: 0 });

    const where = await receivedReportsWhere(prisma as never, ids.a);
    const open = await prisma.report.count({ where: { AND: [where, { status: { in: [...OPEN_REPORT_STATUSES] } }] } });
    expect(open).toBe(2);
    expect(await prisma.report.count({ where })).toBe(3); // no status condition: the dismissed one is included
    // Starts from Report: the filter holds the reports received, never the 70 000 comments A wrote.
    expect((where.id as { in: string[] }).in).toHaveLength(3);
  });
});
