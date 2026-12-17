/**
 * Task 23: the publisher space as an ADMIN, against a real Postgres. The guard admits an admin (Task 22); this proves no
 * service below it refuses one: « Modifier la vitrine » reads and saves, and the pages whose list is the viewer's own
 * (shortlist, contests, contracts) answer an admin with an empty list, not an error.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { EditeurService } from './editeur.service';
import { TalentsService } from './talents.service';
import { ContractsService } from './contracts.service';
import { ContestOrganizerService } from './contest-organizer.service';
import { dbUnreachable } from '../prisma/db-gate';
import { CatalogService } from '../catalog/catalog.service';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
let adminId = '';
let workId = '';

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('publisher-space-admin.integration');
    return;
  }
  adminId = (await prisma.account.create({ data: { displayName: `T23 admin ${tag}`, email: `t23-${tag}@example.test`, passwordHash: 'x', profileSlug: `t23-${tag}`, role: 'admin' } })).id;
  workId = (await prisma.work.create({ data: { slug: `t23-${tag}-w`, title: `T23 ${tag}`, genre: 'Seinen', publishedAt: new Date(), audienceRating: 'Tous publics' } })).id;
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.editorPick.deleteMany({ where: { editorId: adminId } });
    await prisma.work.deleteMany({ where: { id: workId } });
    await prisma.account.deleteMany({ where: { id: adminId } });
  }
  await prisma.$disconnect();
});

it('« Modifier la vitrine »: an admin reads an empty vitrine, saves a slot, and reads it back', async () => {
  if (!dbAvailable) return;
  const svc = new EditeurService(prisma as never);
  expect(await svc.vitrine(adminId)).toEqual({ slots: [] });
  const saved = await svc.setVitrine(adminId, [workId]);
  expect(saved.slots.map((s) => s.workId)).toEqual([workId]);
  expect((await svc.vitrine(adminId)).slots.map((s) => s.workId)).toEqual([workId]);
  // The pick's blurb names the house: an admin without one is credited by display name.
  const rows = await prisma.editorPick.findMany({ where: { editorId: adminId }, select: { blurb: true } });
  expect(rows[0]?.blurb).toContain(`T23 admin ${tag}`);
  // Task 31: the catalogue rail draws the work and who picked it (no house: the display name), from the real query.
  const picks = await new CatalogService(prisma as never, {} as never).getEditorPicks();
  expect(picks.find((p) => p.workId === workId)).toEqual({
    id: expect.any(String), workId, workSlug: `t23-${tag}-w`, title: `T23 ${tag}`, cover: null, genre: 'Seinen', is18plus: false, pickedBy: `T23 admin ${tag}`,
  });
});

it('an admin with no data of their own gets empty lists, not an error (Shortlist, Concours, Contrats)', async () => {
  if (!dbAvailable) return;
  const talents = new TalentsService(prisma as never);
  await expect(talents.list(adminId, {}, '1', '20', { shortlistOnly: true })).resolves.toMatchObject({ items: [], total: 0 });
  const contests = new ContestOrganizerService(prisma as never, {} as never, {} as never, {} as never, {} as never);
  await expect(contests.list({ accountId: adminId, organizerId: adminId })).resolves.toEqual({ items: [], nextCursor: null });
  const contracts = new ContractsService(prisma as never, talents, {} as never, {} as never);
  await expect(contracts.list('editor', adminId, '1')).resolves.toMatchObject({ items: [], total: 0 });
});
