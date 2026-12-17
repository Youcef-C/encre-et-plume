/**
 * CS-16 « Supprimer le projet » against a REAL Postgres (owner, 2026-12-17: « just remove them when deleting the
 * project »): the deletion takes the published and scheduled chapters offline in its own transaction and keeps
 * the record (Work, credits, earnings, split history, subscriptions); the typed title and the readers
 * acknowledgement are re-checked on the server; the owner's refused case now deletes.
 * Skips when the database is unreachable (db-gate). The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ProjectDeletionService } from './project-deletion.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
let dbAvailable = false;
const accounts: string[] = [];
const works: string[] = [];
const notifications = { create: jest.fn().mockResolvedValue(null) };
const redis = { del: jest.fn().mockResolvedValue(1), delByPattern: jest.fn().mockResolvedValue(undefined) };
const service = new ProjectDeletionService(prisma as never, notifications as never, redis as never);

async function account(name: string): Promise<string> {
  const id = (await prisma.account.create({ data: { displayName: name, email: `cs16-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `cs16-${name}-${tag}` } })).id;
  accounts.push(id);
  return id;
}

/** A project led by `leaderId` with a plain member; `publishedAt` set = in the catalogue. */
async function group(key: string, leaderId: string, memberId: string, publishedAt: Date | null) {
  const work = await prisma.work.create({ data: { slug: `cs16-${key}-${tag}`, title: `CS16 ${key}`, genre: 'Seinen', publishedAt } });
  works.push(work.id);
  await prisma.workCreator.createMany({
    data: [
      { workId: work.id, accountId: leaderId, role: 'scenariste', order: 0, groupRole: 'leader', sharePct: 60 },
      { workId: work.id, accountId: memberId, role: 'dessinateur', order: 1, groupRole: 'member', sharePct: 40 },
    ],
  });
  const project = await prisma.project.create({ data: { ownerId: leaderId, title: `Titre ${key}`, slug: `cs16-${key}-${tag}`, workId: work.id } });
  return { work, project };
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('project-deletion.integration');
  }
}, 30000);

afterAll(async () => {
  if (dbAvailable && works.length) {
    await prisma.earning.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.subscription.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.supportTier.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.revenueSplit.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.groupEvent.deleteMany({ where: { workId: { in: works } } });
    await prisma.userActionLog.deleteMany({ where: { targetId: { in: works } } });
    await prisma.projectCall.deleteMany({ where: { project: { workId: { in: works } } } });
    await prisma.planche.deleteMany({ where: { workId: { in: works } } });
    await prisma.chapter.deleteMany({ where: { workId: { in: works } } });
    await prisma.project.deleteMany({ where: { workId: { in: works } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: works } } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
  }
  if (dbAvailable && accounts.length) await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  await prisma.$disconnect();
});

it('takes published and scheduled chapters offline in the deletion, keeps the record, closes calls, writes the history', async () => {
  if (!dbAvailable) return;
  const lead = await account('lead');
  const member = await account('member');
  const reader = await account('reader');
  const { work, project } = await group('online', lead, member, new Date(Date.now() - 48 * HOUR));
  // Online for an hour only: the deletion does not wait for PUB-1's 24 h lock (« just remove them »).
  const live = await prisma.chapter.create({ data: { workId: work.id, number: 1, status: 'published', publishAt: new Date(Date.now() - HOUR), onlineAt: new Date(Date.now() - HOUR), firstPublishedAt: new Date(Date.now() - HOUR), premium: true } });
  const soon = await prisma.chapter.create({ data: { workId: work.id, number: 2, status: 'scheduled', publishAt: new Date(Date.now() + 72 * HOUR), notifyFollowers: true } });
  const draft = await prisma.chapter.create({ data: { workId: work.id, number: 3, status: 'draft' } });
  await prisma.planche.create({ data: { workId: work.id, chapterId: live.id, order: 0, caption: 'Planche 1' } });
  await prisma.work.update({ where: { id: work.id }, data: { chapterCount: 1 } });
  const call = await prisma.projectCall.create({ data: { title: 'Cherche encrage', projectId: project.id, authorId: lead, authorName: 'Lead' } });
  // The money record: a split version, a reader's live subscription and the earning it paid.
  const split = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: work.id, version: 1, shares: [{ accountId: lead, pct: 60 }, { accountId: member, pct: 40 }] } });
  const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: work.id, name: 'Lecture', priceCents: 300 } });
  const sub = await prisma.subscription.create({ data: { supporterId: reader, scope: 'project', scopeId: work.id, tierId: tier.id, status: 'active', startedAt: new Date(), currentPeriodEnd: new Date(Date.now() + 20 * 24 * HOUR) } });
  const earning = await prisma.earning.create({ data: { kind: 'subscription', scope: 'project', scopeId: work.id, amountCents: 300, earnedAt: new Date(), providerRef: `cs16-${tag}`, subscriptionId: sub.id, tierId: tier.id, reason: 'first', splitId: split.id } });

  // Online chapters and no acknowledgement: 400, and the transaction rolled back whole (nothing stamped, nothing offline).
  await expect(service.remove(lead, project.slug!, { title: project.title })).rejects.toBeInstanceOf(BadRequestException);
  expect((await prisma.project.findUnique({ where: { id: project.id } }))!.deletedAt).toBeNull();
  expect((await prisma.chapter.findUnique({ where: { id: live.id } }))!.status).toBe('published');
  // A wrong title: 400. A member: 403.
  await expect(service.remove(lead, project.slug!, { title: 'titre online', acknowledge: true })).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.remove(member, project.slug!, { title: project.title, acknowledge: true })).rejects.toBeInstanceOf(ForbiddenException);

  const before = await prisma.work.findUnique({ where: { id: work.id }, include: { creators: true } });
  const res = await service.remove(lead, project.slug!, { title: project.title, acknowledge: true });
  expect(res.deletedAt).not.toBeNull();

  expect((await prisma.project.findUnique({ where: { id: project.id } }))!.deletedAt).not.toBeNull();
  const chapters = await prisma.chapter.findMany({ where: { workId: work.id }, orderBy: { number: 'asc' } });
  expect(chapters.map((c) => [c.id, c.status])).toEqual([[live.id, 'draft'], [soon.id, 'draft'], [draft.id, 'draft']]);
  expect(chapters[1].notifyFollowers).toBe(false); // the pending release job finds a draft and announces nothing
  expect(chapters[0].firstPublishedAt).not.toBeNull(); // « was online » stays: never hard-deleted later (PUB-1)
  expect(await prisma.planche.count({ where: { workId: work.id } })).toBe(0);
  const after = await prisma.work.findUnique({ where: { id: work.id }, include: { creators: true } });
  expect(after!.publishedAt).toBeNull(); // out of the catalogue, search, rankings and feeds
  expect(after!.chapterCount).toBe(0);
  expect({ slug: after!.slug, title: after!.title }).toEqual({ slug: before!.slug, title: before!.title });
  expect(after!.creators).toEqual(before!.creators); // credits untouched (retired, never deleted, and not even retired here)
  expect(await prisma.earning.findUnique({ where: { id: earning.id } })).toEqual(earning);
  expect(await prisma.revenueSplit.count({ where: { scope: 'project', scopeId: work.id } })).toBe(1);
  // Paid readers: what PUB-1's unpublish does, nothing more: the subscription is neither cancelled nor refunded.
  expect((await prisma.subscription.findUnique({ where: { id: sub.id } }))!.status).toBe('active');
  expect((await prisma.projectCall.findUnique({ where: { id: call.id } }))!).toMatchObject({ status: 'closed', closedReason: 'manual' });
  const history = await prisma.groupEvent.findMany({ where: { workId: work.id }, orderBy: { createdAt: 'asc' } });
  expect(history.map((e) => e.kind).sort()).toEqual(['chapter_unpublished', 'chapter_unpublished', 'project_deleted']);
  expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: member, type: 'project_activity' }));
});

// Owner, 2026-12-17: « I tried to delete a project that is not yet published and it didn't let me ». The refused project
// was the Studio demo: out of the catalogue (Work.publishedAt null) with a chapter the seed had left `published`.
it('the owner case: a project outside the catalogue with a chapter left published by the seed deletes', async () => {
  if (!dbAvailable) return;
  const lead = await account('lead2');
  const member = await account('member2');
  const { work, project } = await group('demo', lead, member, null);
  const stale = await prisma.chapter.create({ data: { workId: work.id, number: 1, status: 'published', publishAt: new Date(Date.now() - 40 * 24 * HOUR) } });
  await prisma.chapter.create({ data: { workId: work.id, number: 2, status: 'draft' } });

  await expect(service.remove(lead, project.slug!, { title: project.title, acknowledge: true })).resolves.toMatchObject({ deletedAt: expect.any(String) });
  expect((await prisma.project.findUnique({ where: { id: project.id } }))!.deletedAt).not.toBeNull();
  expect((await prisma.chapter.findUnique({ where: { id: stale.id } }))!.status).toBe('draft');
});

it('a never published project deletes with the title alone (no acknowledgement to give)', async () => {
  if (!dbAvailable) return;
  const lead = await account('lead3');
  const member = await account('member3');
  const { work, project } = await group('draft', lead, member, null);
  await prisma.chapter.create({ data: { workId: work.id, number: 1, status: 'draft' } });
  expect(await service.preview(lead, project.slug!)).toMatchObject({ published: 0, scheduled: 0, openCalls: 0, members: 1 });
  await expect(service.remove(lead, project.slug!, { title: project.title })).resolves.toMatchObject({ deletedAt: expect.any(String) });
  expect((await prisma.project.findUnique({ where: { id: project.id } }))!.deletedAt).not.toBeNull();
});
