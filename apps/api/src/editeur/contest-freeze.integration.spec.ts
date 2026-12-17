/**
 * AD-9 freeze race against a REAL Postgres: the editor's edit read a draft, then a submission committed before the
 * write. The guarded write (still a draft, not submitted) matches nothing: a 409, and the submitted brief is untouched.
 * Skips when the database is unreachable (db-gate). The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ContestOrganizerService } from './contest-organizer.service';
import { ContestsService } from '../contests/contests.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
let editorId = '';
let contestId = '';
const DAY = 86_400_000;

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('contest-freeze.integration');
    return;
  }
  editorId = (await prisma.account.create({ data: { displayName: 'AD-9 editor', email: `ad9-${tag}@example.test`, passwordHash: 'x', profileSlug: `ad9-${tag}`, role: 'editor', verified: true } })).id;
  contestId = (
    await prisma.contest.create({
      data: {
        category: 'CONCOURS', title: 'Prix soumis', subtitle: 'Thème', ctaLabel: 'Participer', href: '/concours', theme: 'Thème', organizerId: editorId,
        endsAt: new Date(Date.now() + 30 * DAY), prizes: ['1re place : x'], contentTypes: ['manga'], judgingCriteria: ['Narration'],
      },
    })
  ).id;
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.contestEntryAudit.deleteMany({ where: { contestId } });
    await prisma.contest.deleteMany({ where: { id: contestId } });
    await prisma.account.deleteMany({ where: { id: editorId } });
  }
  await prisma.$disconnect();
});

it('a submission committing between the edit\'s read and write makes the edit a 409', async () => {
  if (!dbAvailable) return;
  // The submit lands right after the edit read its draft: the service sees a draft, the database has a pending contest.
  const racing = new Proxy(prisma, {
    get(target, key) {
      if (key === 'contest') {
        return {
          findFirst: async (args: never) => {
            const row = await target.contest.findFirst(args);
            await target.contest.update({ where: { id: contestId }, data: { submittedAt: new Date() } });
            return row;
          },
        };
      }
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const svc = new ContestOrganizerService(racing as never, { enqueue: jest.fn() } as never, { hiddenAuthorIds: jest.fn() } as never, {} as never, { mediaBase: '' } as never);
  const brief = {
    title: 'Prix modifié', theme: 'Thème', description: null, rules: null, contentTypes: ['manga' as const], lengthTypes: [], genres: [], level: 'ouvert' as const,
    participation: 'solo' as const, maxTeamSize: null, startAt: null, deadline: new Date(Date.now() + 30 * DAY).toISOString(), resultsAt: null, winnerCount: 1,
    prizes: ['1re place : x'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false,
  };
  await expect(svc.update({ accountId: editorId, organizerId: editorId }, contestId, brief)).rejects.toBeInstanceOf(ConflictException);
  const after = await prisma.contest.findUnique({ where: { id: contestId } });
  expect(after?.title).toBe('Prix soumis');
  expect(after?.submittedAt).not.toBeNull();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('a withdrawal and the results publication take the same contest row lock: neither slips past the other', async () => {
  if (!dbAvailable) return;
  const who = (await prisma.account.create({ data: { displayName: 'AD-9 entrant', email: `ad9-entrant-${tag}@example.test`, passwordHash: 'x', profileSlug: `ad9-entrant-${tag}` } })).id;
  const work = (await prisma.work.create({ data: { slug: `ad9-race-${tag}`, title: 'Course', genre: 'Seinen', publishedAt: new Date(), audienceRating: 'Tous publics' } })).id;
  await prisma.workCreator.create({ data: { workId: work, accountId: who, role: 'scenariste' } });
  const k = (
    await prisma.contest.create({
      data: {
        category: 'CONCOURS', title: 'Prix clos', subtitle: 'Thème', ctaLabel: 'Participer', href: '/concours', organizerId: editorId,
        publishedAt: new Date(), endsAt: new Date(Date.now() - DAY), judgingCriteria: ['Narration'],
      },
    })
  ).id;
  const entry = async () => (await prisma.contestEntry.create({ data: { contestId: k, participantId: who, workId: work, rank: 1 } })).id;
  const contests = new ContestsService(prisma as never, { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) } as never, {} as never, { create: jest.fn() } as never, { enqueue: jest.fn() } as never);
  const organizer = new ContestOrganizerService(prisma as never, { enqueue: jest.fn() } as never, { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) } as never, {} as never, { mediaBase: '' } as never);
  const lockFor = (run: (tx: never) => Promise<unknown>) =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Contest" WHERE id = ${k}::uuid FOR NO KEY UPDATE`;
      await sleep(400); // the other side starts meanwhile and waits on the lock
      await run(tx as never);
    }, { timeout: 10_000 });
  try {
    // 1. Results committed while the withdrawal waited: it reads them under the lock, a 409, the entry stays.
    const e1 = await entry();
    const publishing = lockFor((tx: { contest: typeof prisma.contest }) => tx.contest.update({ where: { id: k }, data: { resultsPublishedAt: new Date() } }));
    await sleep(100);
    const withdrawn = contests.withdraw(who, k, e1).catch((err: unknown) => err);
    await publishing;
    expect(await withdrawn).toBeInstanceOf(ConflictException);
    expect(await prisma.contestEntry.findUnique({ where: { id: e1 } })).not.toBeNull();

    // 2. A withdrawal committed while the publication waited: it counts under the lock, nothing ranked is left, a 400.
    await prisma.contest.update({ where: { id: k }, data: { resultsPublishedAt: null } });
    const withdrawing = lockFor((tx: { contestEntry: typeof prisma.contestEntry }) => tx.contestEntry.delete({ where: { id: e1 } }));
    await sleep(100);
    const results = organizer.publishResults({ accountId: editorId, organizerId: editorId }, k).catch((err: unknown) => err);
    await withdrawing;
    expect(await results).toBeInstanceOf(BadRequestException);
    expect((await prisma.contest.findUniqueOrThrow({ where: { id: k } })).resultsPublishedAt).toBeNull();
  } finally {
    await prisma.contestEntryAudit.deleteMany({ where: { contestId: k } });
    await prisma.contest.deleteMany({ where: { id: k } }); // entries cascade
    await prisma.workCreator.deleteMany({ where: { workId: work } });
    await prisma.work.deleteMany({ where: { id: work } });
    await prisma.account.deleteMany({ where: { id: who } });
  }
}, 30_000);
