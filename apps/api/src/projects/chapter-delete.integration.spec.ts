/**
 * PUB-1 / CS-7 delete guard against a REAL Postgres: a chapter someone read (a ReadingProgress row, FK RESTRICT) is
 * refused with a 409 even without its first-publication marker, instead of the raw P2003 a hard delete would raise.
 * Skips when the database is unreachable (db-gate). The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ChaptersService } from './chapters.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
let ownerId = '';
let workId = '';
let projectId = '';
const service = new ChaptersService(prisma as never, {} as never, {} as never, {} as never, {} as never);

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('chapter-delete.integration');
    return;
  }
  ownerId = (await prisma.account.create({ data: { displayName: 'PUB-1 owner', email: `pub1-${tag}@example.test`, passwordHash: 'x', profileSlug: `pub1-${tag}` } })).id;
  workId = (await prisma.work.create({ data: { slug: `pub1-${tag}`, title: 'PUB-1', genre: 'Seinen' } })).id;
  projectId = (await prisma.project.create({ data: { ownerId, title: 'PUB-1', slug: `pub1-${tag}`, workId } })).id;
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.readingProgress.deleteMany({ where: { workId } });
    await prisma.chapter.deleteMany({ where: { workId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.work.deleteMany({ where: { id: workId } });
    await prisma.account.deleteMany({ where: { id: ownerId } });
  }
  await prisma.$disconnect();
});

it('a chapter with a reader is a 409 (no marker needed) and stays; a clean draft is deleted', async () => {
  if (!dbAvailable) return;
  const read = await prisma.chapter.create({ data: { workId, number: 1, status: 'draft' } });
  await prisma.readingProgress.create({ data: { accountId: ownerId, chapterId: read.id, workId, page: 3 } });
  await expect(service.remove(ownerId, read.id)).rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.chapter.findUnique({ where: { id: read.id } })).not.toBeNull();

  const clean = await prisma.chapter.create({ data: { workId, number: 2, status: 'draft' } });
  await service.remove(ownerId, clean.id);
  expect(await prisma.chapter.findUnique({ where: { id: clean.id } })).toBeNull();
});
