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
import { AccountErasureProcessor } from '../queue/processors/account-erasure.processor';
import { stripeProvider } from '../payments/payment-provider';
import { applyPaymentEvent, closedAt } from '../payments/ledger';
import { executeRefund } from '../payments/refunds';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
let dbAvailable = false;
const accounts: string[] = [];
const works: string[] = [];
const notifications = { create: jest.fn().mockResolvedValue(null) };
const redis = { del: jest.fn().mockResolvedValue(1), delByPattern: jest.fn().mockResolvedValue(undefined) };
const queue = { enqueueBulk: jest.fn().mockResolvedValue(undefined), enqueue: jest.fn().mockResolvedValue(undefined) };
const email = { send: jest.fn().mockResolvedValue(undefined) };
const service = new ProjectDeletionService(prisma as never, notifications as never, redis as never, queue as never, email as never);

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
    await prisma.refund.deleteMany({ where: { payment: { scopeId: { in: works } } } });
    await prisma.payment.deleteMany({ where: { scopeId: { in: works } } });
    await prisma.donation.deleteMany({ where: { scopeId: { in: works } } });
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
  // Paid readers (owner, « Cancel and notify »): the support stops renewing, its paid period runs on, nothing is refunded.
  expect((await prisma.subscription.findUnique({ where: { id: sub.id } }))!).toMatchObject({ status: 'cancelled', currentPeriodEnd: sub.currentPeriodEnd });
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

// Owner, 2026-12-17 (« Cancel and notify »): the live supports stop through the removed-collection path (collections.service).
it('stops the live supports: one provider cancel queued per live one, run twice it cancels once, the money record unchanged', async () => {
  if (!dbAvailable) return;
  queue.enqueueBulk.mockClear();
  queue.enqueue.mockClear();
  email.send.mockClear();
  const lead = await account('lead4');
  const member = await account('member4');
  const fans = [await account('fan1'), await account('fan2'), await account('fan3')];
  const { work, project } = await group('support', lead, member, new Date(Date.now() - 48 * HOUR));
  const split = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: work.id, version: 1, shares: [{ accountId: lead, pct: 60 }, { accountId: member, pct: 40 }] } });
  const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: work.id, name: 'Lecture', priceCents: 450 } });
  const periodEnd = new Date(Date.now() + 20 * 24 * HOUR);
  const subs = [];
  for (const [i, fan] of fans.entries()) {
    subs.push(
      await prisma.subscription.create({
        data: {
          supporterId: fan, scope: 'project', scopeId: work.id, tierId: tier.id, providerRef: `sub_cs16_${tag}_${i}`, startedAt: new Date(), currentPeriodEnd: periodEnd,
          ...(i < 2 ? { status: 'active' } : { status: 'cancelled', cancelledAt: new Date(Date.now() - HOUR) }),
        },
      }),
    );
  }
  const earnings = [];
  const payments = [];
  for (const [i, sub] of subs.entries()) {
    const earning = await prisma.earning.create({ data: { kind: 'subscription', scope: 'project', scopeId: work.id, amountCents: 450, earnedAt: new Date(), providerRef: `in_cs16_${tag}_${i}`, subscriptionId: sub.id, tierId: tier.id, reason: 'first', splitId: split.id } });
    earnings.push(earning);
    payments.push(
      await prisma.payment.create({
        data: { payerId: sub.supporterId, kind: 'subscription', refId: sub.id, scope: 'project', scopeId: work.id, tierId: tier.id, amountCents: 450, status: 'paid', receiptNumber: 2_000_000_000 + Math.floor(Math.random() * 100_000_000) + i, providerRef: `in_cs16_${tag}_${i}`, earningId: earning.id, description: 'Soutien', issuer: 'Encre & Plume', paidAt: new Date() },
      }),
    );
  }
  const live = subs.slice(0, 2);

  await service.remove(lead, project.slug!, { title: project.title });

  // Exactly the two live ones, in ONE bulk call, through the collections path's job and keys.
  expect(queue.enqueueBulk).toHaveBeenCalledTimes(1);
  const [queueName, jobs] = queue.enqueueBulk.mock.calls[0] as [string, { name: string; data: { providerRef: string }; opts: { idempotencyKey: string } }[]];
  expect(queueName).toBe('account-erasure');
  expect(jobs.map((j) => j.name)).toEqual(['subscription-cancel', 'subscription-cancel']);
  expect(jobs.map((j) => j.data.providerRef).sort()).toEqual(live.map((s) => s.providerRef).sort());
  expect(jobs.map((j) => j.opts.idempotencyKey).sort()).toEqual(live.map((s) => `project-deleted-cancel-${s.id}`).sort());
  const rows = await prisma.subscription.findMany({ where: { scopeId: work.id }, orderBy: { providerRef: 'asc' } });
  expect(rows.slice(0, 2).map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
  expect(rows.slice(0, 2).every((r) => r.cancelledAt && r.currentPeriodEnd?.getTime() === periodEnd.getTime())).toBe(true);
  expect(rows[2]).toEqual(subs[2]); // the one already cancelled is left alone

  // The worker runs each job twice (a retry): the provider cancels each subscription once (idempotent cancel).
  const state = new Map(subs.map((s, i) => [s.providerRef!, i < 2 ? 'active' : 'canceled']));
  const cancel = jest.fn(async (ref: string) => void state.set(ref, 'canceled'));
  const retrieve = jest.fn(async (ref: string) => ({ status: state.get(ref) }));
  const worker = new AccountErasureProcessor(prisma as never, {} as never, {} as never, {} as never, stripeProvider({ subscriptions: { cancel, retrieve } } as never, 'whsec_test'), {} as never);
  for (let run = 0; run < 2; run++) for (const j of jobs) await worker.process(j.data, { name: j.name } as never);
  expect(cancel.mock.calls.map(([ref]) => ref).sort()).toEqual(live.map((s) => s.providerRef).sort());

  // Past payments, earnings, receipts and the split history: untouched.
  expect(await prisma.earning.findMany({ where: { scopeId: work.id }, orderBy: { providerRef: 'asc' } })).toEqual(earnings);
  expect(await prisma.payment.findMany({ where: { scopeId: work.id }, orderBy: { providerRef: 'asc' } })).toEqual(payments);
  expect(await prisma.revenueSplit.findMany({ where: { scope: 'project', scopeId: work.id } })).toEqual([split]);

  // Each live supporter told once (in-app + mail), keyed by the subscription; the already cancelled one is not.
  const told = queue.enqueue.mock.calls.filter(([q]) => q === 'notifications-fanout').map(([, , d]) => (d as { recipientId: string }).recipientId);
  expect(told.sort()).toEqual(live.map((s) => s.supporterId).sort());
  expect(email.send).toHaveBeenCalledTimes(2);
});

// Task 30c (controller, 2026-12-17): open checkouts are expired with the delete, and a checkout that still completes
// afterwards leaves no live charge.
it('expires the open checkouts of the deleted work; a charge landing after the delete starts no subscription and stops it at the provider', async () => {
  if (!dbAvailable) return;
  queue.enqueueBulk.mockClear();
  queue.enqueue.mockClear();
  email.send.mockClear();
  const lead = await account('lead5');
  const member = await account('member5');
  const fan = await account('fan5');
  const racer = await account('racer5');
  const giver = await account('giver5');
  const { work, project } = await group('checkout', lead, member, new Date(Date.now() - 48 * HOUR));
  await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: work.id, version: 1, shares: [{ accountId: lead, pct: 60 }, { accountId: member, pct: 40 }], createdAt: new Date(Date.now() - 72 * HOUR) } });
  const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: work.id, name: 'Lecture', priceCents: 450 } });
  const open = await prisma.subscription.create({ data: { supporterId: fan, scope: 'project', scopeId: work.id, tierId: tier.id, status: 'pending', checkoutRef: `cs_cs16_${tag}_a` } });
  const race = await prisma.subscription.create({ data: { supporterId: racer, scope: 'project', scopeId: work.id, tierId: tier.id, status: 'pending', checkoutRef: `cs_cs16_${tag}_b` } });
  const gift = await prisma.donation.create({ data: { donorId: giver, scope: 'project', scopeId: work.id, amountCents: 500, status: 'pending', checkoutRef: `cs_cs16_${tag}_c` } });

  await service.remove(lead, project.slug!, { title: project.title });

  // Every open checkout gets the erasure's expire job, in the same bulk call as the cancels, keyed per checkout.
  const jobs = queue.enqueueBulk.mock.calls[0][1] as { name: string; data: Record<string, unknown>; opts: { idempotencyKey: string } }[];
  const expire = jobs.filter((j) => j.name === 'checkout-expire');
  expect(expire.map((j) => [j.data, j.opts.idempotencyKey]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual(
    [
      [{ sessionId: open.checkoutRef, subscriptionId: open.id, reason: 'project_deleted' }, `project-deleted-expire-${open.id}`],
      [{ sessionId: race.checkoutRef, subscriptionId: race.id, reason: 'project_deleted' }, `project-deleted-expire-${race.id}`],
      [{ sessionId: gift.checkoutRef }, `project-deleted-expire-${gift.id}`],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
  );

  // A checkout that still completes AFTER the delete: its first charge starts no subscription (no access), it is
  // refunded in full, and the refund job stops it at the provider.
  const paidAfter = {
    id: `evt_cs16_${tag}`,
    object: 'event',
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000) + 5,
    data: {
      object: {
        id: `in_cs16_${tag}_after`,
        amount_paid: 450,
        currency: 'eur',
        parent: { subscription_details: { subscription: `sub_cs16_${tag}_after`, metadata: { subscriptionId: open.id, tierId: tier.id } } },
        lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 2_592_000 } }] },
      },
    },
  };
  const notices = await prisma.$transaction((tx) => applyPaymentEvent(tx, paidAfter as never));
  expect(notices.map((n) => n.kind)).toEqual(['closed_refund']);
  const after = await prisma.subscription.findUnique({ where: { id: open.id } });
  expect(after!.status).toBe('cancelled');
  expect(after!.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now());
  const refund = await prisma.refund.findFirst({ where: { payment: { refId: open.id } } });
  expect(refund).toMatchObject({ reason: 'closed', status: 'pending' });
  const provider = { cancelSubscription: jest.fn().mockResolvedValue(undefined), refund: jest.fn().mockResolvedValue({ status: 'pending', ref: `re_cs16_${tag}` }) };
  const lock = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
  await executeRefund({ prisma: prisma as never, provider, redis: lock }, refund!.id);
  expect(provider.cancelSubscription).toHaveBeenCalledWith(`sub_cs16_${tag}_after`, { atPeriodEnd: false });

  // The race: a checkout PAID just before the delete, activated after it: the expire job finds it paid, stops it at
  // the provider now and tells the supporter with the same copy (no erasure marker: nobody was erased).
  await prisma.subscription.update({ where: { id: race.id }, data: { status: 'active', providerRef: `sub_cs16_${tag}_race`, startedAt: new Date(), currentPeriodEnd: new Date(Date.now() + 30 * 24 * HOUR), checkoutRef: null } });
  const raced = expire.find((j) => j.data['subscriptionId'] === race.id)!;
  const paidStripe = { checkout: { sessions: { retrieve: jest.fn().mockResolvedValue({ status: 'complete' }), expire: jest.fn() } }, subscriptions: { retrieve: jest.fn().mockResolvedValue({ status: 'active' }), cancel: jest.fn().mockResolvedValue({}) } };
  const worker = new AccountErasureProcessor(prisma as never, {} as never, {} as never, queue as never, stripeProvider(paidStripe as never, 'whsec_test'), email as never);
  await worker.process(raced.data as never, { name: raced.name } as never);
  expect(paidStripe.subscriptions.cancel).toHaveBeenCalledWith(`sub_cs16_${tag}_race`);
  expect(await prisma.subscription.findUnique({ where: { id: race.id } })).toMatchObject({ status: 'cancelled', cancelledByErasure: null });
  expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'support', expect.objectContaining({ recipientId: racer, refId: race.id }), { idempotencyKey: `project-deleted-notice-${race.id}` });
  expect(email.send).toHaveBeenCalledWith('support_page_closed', expect.any(String), expect.anything(), { idempotencyKey: `project-deleted-notice-mail-${race.id}` });
});

// T30bc #6: the ledger reads the durable delete marker (the GroupEvent « project_deleted », kept by the purge), so a
// deleted work stays closed from its delete: when its last member leaves later, and once the purge drops the Project row.
it('the ledger closes a deleted work at its delete: before the last member leaves, and after the purge', async () => {
  if (!dbAvailable) return;
  const lead = await account('lead6');
  const member = await account('member6');
  const { work, project } = await group('closed', lead, member, null);
  await service.remove(lead, project.slug!, { title: project.title });
  const marker = await prisma.groupEvent.findFirstOrThrow({ where: { workId: work.id, kind: 'project_deleted' }, select: { createdAt: true } });
  expect(await closedAt(prisma as never, 'project', work.id)).toEqual(marker.createdAt);

  // The last members leave a day after the delete: a charge between the two is still refunded.
  await prisma.workCreator.updateMany({ where: { workId: work.id }, data: { retiredAt: new Date(Date.now() + 24 * HOUR) } });
  expect(await closedAt(prisma as never, 'project', work.id)).toEqual(marker.createdAt);

  // The purge hard-deletes the Project (the history stays, projectId set null), the members still in: still closed.
  await prisma.workCreator.updateMany({ where: { workId: work.id }, data: { retiredAt: null } });
  await prisma.project.delete({ where: { id: project.id } });
  expect(await closedAt(prisma as never, 'project', work.id)).toEqual(marker.createdAt);
});
