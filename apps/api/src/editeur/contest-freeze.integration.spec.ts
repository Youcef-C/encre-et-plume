/**
 * AD-9 freeze race against a REAL Postgres: the editor's edit read a draft, then a submission committed before the
 * write. The guarded write (still a draft, not submitted) matches nothing: a 409, and the submitted brief is untouched.
 * Skips when the database is unreachable (db-gate). The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ContestOrganizerService } from './contest-organizer.service';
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
  const svc = new ContestOrganizerService(racing as never, { enqueue: jest.fn() } as never, { hiddenAuthorIds: jest.fn() } as never, {} as never);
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
