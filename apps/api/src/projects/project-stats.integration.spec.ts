/**
 * Task 27 against a REAL Postgres: « mes projets » carries the interaction counters of the project's Work
 * (views, likes, favorites) in the same query as the list. Skips when the database is unreachable (db-gate).
 * The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ProjectsService } from './projects.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
let ownerId = '';
let workId = '';
let projectId = '';
const collections = { getMine: async () => [] };
const service = new ProjectsService(prisma as never, collections as never, {} as never, {} as never, {} as never, {} as never);

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbUnreachable('project-stats.integration');
    return;
  }
  dbAvailable = true;
  ownerId = (await prisma.account.create({ data: { displayName: 'T27 owner', email: `t27-${tag}@example.test`, passwordHash: 'x', profileSlug: `t27-${tag}` } })).id;
  workId = (await prisma.work.create({ data: { slug: `t27-${tag}`, title: 'T27', genre: 'Seinen', readCount: 1240, likeCount: 85, favoriteCount: 12, ratingStoryAvg: 4, ratingArtAvg: 5, reviewCount: 3 } })).id;
  projectId = (await prisma.project.create({ data: { ownerId, title: 'T27', slug: `t27-${tag}`, workId } })).id;
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.work.deleteMany({ where: { id: workId } });
    await prisma.account.deleteMany({ where: { id: ownerId } });
  }
  await prisma.$disconnect();
});

it('a project row returns its work counters', async () => {
  if (!dbAvailable) return;
  const res = await service.getMine(ownerId, { scope: 'all', page: 1, sort: 'activite', type: 'studio', status: 'tous' } as never);
  const row = res.items.find((i) => i.id === projectId);
  expect(row?.stats).toEqual({ views: 1240, likes: 85, favorites: 12, rating: 4.5, reviews: 3 });
});
