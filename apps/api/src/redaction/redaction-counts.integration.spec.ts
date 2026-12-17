/**
 * The moderation desk's « Signalements à traiter » and the console's Signalements badge (GET admin/reports/counts
 * `a_traiter`, the queue behind ?status=a_traiter) must read the same number on the same data. Owner, 2026-12-17: the
 * desk showed 21 while the badge showed 19 (the desk also counted reports already being reviewed).
 * Real Postgres; skips when unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { RedactionService } from './redaction.service';
import { ReportsAdminService } from '../reports/reports-admin.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
let dbAvailable = false;
const ids: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('redaction-counts.integration');
  }
});

afterAll(async () => {
  if (dbAvailable && ids.length) await prisma.report.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

it('the desk and the badge count the same « à traiter » queue: a report under review is in neither', async () => {
  if (!dbAvailable) return;
  // One report of each open status, so a definition that also counts « en cours » would disagree.
  for (const status of ['queued', 'reviewing'] as const) {
    ids.push((await prisma.report.create({ data: { targetType: 'work', targetId: randomUUID(), reason: 'autre', status } })).id);
  }
  const desk = new RedactionService(prisma as never);
  const reports = new ReportsAdminService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  const [overview, counts] = await Promise.all([desk.overview(), reports.counts()]);
  expect(overview.reportsQueued).toBe(counts.a_traiter);
  expect(overview.reportsQueued).toBe(await prisma.report.count({ where: { status: 'queued' } }));
});
