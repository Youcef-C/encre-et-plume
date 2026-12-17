import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import { ProjectDeletionService } from './project-deletion.service';

/**
 * CS-16 soft delete. Mocked Prisma: the rules under test are the leader-only gate, the typed title and the
 * readers acknowledgement re-checked on the server, that published and scheduled chapters go offline in the
 * deletion's transaction (owner, 2026-12-17: no more « Dépubliez d'abord »), idempotence, the grace window, and
 * that every consequential step lands in the group history and reaches the collaborators (nothing silent).
 */
const DAY = 24 * 60 * 60 * 1000;
/** What the leader's dialog sends: the exact title typed (and the acknowledgement when chapters are online). */
const OK = { title: 'Lames de brume' };
const ONLINE = [
  { id: 'ch-1', number: 1, title: 'Prologue', status: 'published' },
  { id: 'ch-2', number: 2, title: 'La brume', status: 'scheduled' },
];

const creator = (accountId: string, groupRole: string) => ({ accountId, groupRole, permissions: ['ecriture'] });

const project = (o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  slug: 'lames-de-brume',
  title: 'Lames de brume',
  ownerId: 'acc-lead',
  workId: 'work-1',
  deletedAt: null,
  archivedPublishedAt: null,
  work: {
    id: 'work-1',
    title: 'Lames de brume',
    publishedAt: null,
    creators: [creator('acc-lead', 'leader'), creator('acc-co', 'coleader'), creator('acc-yuki', 'member')],
    chapters: [],
  },
  ...o,
});

describe('ProjectDeletionService (CS-16)', () => {
  let service: ProjectDeletionService;
  let prisma: any;
  let notifications: { create: jest.Mock };
  let redis: { del: jest.Mock; delByPattern: jest.Mock };
  let queue: { enqueueBulk: jest.Mock; enqueue: jest.Mock };
  let email: { send: jest.Mock };

  const load = (p: unknown) => prisma.project.findUnique.mockResolvedValue(p);

  beforeEach(() => {
    prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue(project()),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // what the delete transaction re-reads AFTER the conditional update: the chapters still online
      chapter: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null), // the next release (none left)
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      planche: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      work: { update: jest.fn().mockResolvedValue({}), findUnique: jest.fn().mockResolvedValue({ slug: 'lames-de-brume' }) },
      projectCall: { updateMany: jest.fn().mockResolvedValue({ count: 0 }), count: jest.fn().mockResolvedValue(0) },
      // the work's live supports (none by default)
      subscription: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }), count: jest.fn().mockResolvedValue(0) },
      // its open (pending) donation checkouts (none by default)
      donation: { findMany: jest.fn().mockResolvedValue([]) },
      groupEvent: { create: jest.fn().mockResolvedValue({}) },
      account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Aya Tanaka' }) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
      $executeRaw: jest.fn().mockResolvedValue(0),
    };
    notifications = { create: jest.fn().mockResolvedValue(null) };
    redis = { del: jest.fn().mockResolvedValue(1), delByPattern: jest.fn().mockResolvedValue(undefined) };
    queue = { enqueueBulk: jest.fn().mockResolvedValue(undefined), enqueue: jest.fn().mockResolvedValue(undefined) };
    email = { send: jest.fn().mockResolvedValue(undefined) };
    service = new ProjectDeletionService(prisma, notifications as never, redis as never, queue as never, email as never);
  });

  describe('remove', () => {
    it('lets the owner soft-delete: stamps deletedAt, records history, closes calls, returns the purge date', async () => {
      const res = await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(prisma.project.updateMany).toHaveBeenCalledWith({
        where: { id: 'proj-1', deletedAt: null },
        data: { deletedAt: expect.any(Date), deletedById: 'acc-lead' },
      });
      expect(prisma.projectCall.updateMany).toHaveBeenCalledWith({
        where: { projectId: 'proj-1', status: 'open' },
        data: { status: 'closed', closedReason: 'manual' },
      });
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ projectId: 'proj-1', workId: 'work-1', actorId: 'acc-lead', kind: 'project_deleted' }),
      });
      const del = new Date(res.deletedAt as string).getTime();
      expect(new Date(res.purgeAt as string).getTime() - del).toBe(PROJECT_DELETION_GRACE_DAYS * DAY);
    });

    it('gives the transaction room for a long series (a few hundred chapters and many supporters), like the ban and erasure ones', async () => {
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 30_000 });
    });

    it('a leader (not the owner) may delete too', async () => {
      load(project({ ownerId: 'acc-other', work: { ...project().work, creators: [creator('acc-lead', 'leader')] } }));
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).resolves.toBeDefined();
    });

    it('notifies every other collaborator, never the actor (nothing silent)', async () => {
      await service.remove('acc-lead', 'lames-de-brume', OK);
      const to = notifications.create.mock.calls.map(([n]) => n.recipientId).sort();
      expect(to).toEqual(['acc-co', 'acc-yuki']);
      expect(notifications.create.mock.calls[0][0].message).toContain('Lames de brume');
      expect(notifications.create.mock.calls[0][0].message).not.toContain('—');
    });

    it('403 for a co-leader and a plain member, 404 for a non-member', async () => {
      await expect(service.remove('acc-co', 'lames-de-brume', OK)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.remove('acc-yuki', 'lames-de-brume', OK)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.remove('acc-stranger', 'lames-de-brume', OK)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.project.updateMany).not.toHaveBeenCalled();
    });

    it('404 on an unknown slug', async () => {
      load(null);
      await expect(service.remove('acc-lead', 'nope', OK)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('takes every published and scheduled chapter offline in the SAME transaction, with the readers acknowledged', async () => {
      prisma.chapter.findMany.mockResolvedValue(ONLINE);
      await service.remove('acc-lead', 'lames-de-brume', { ...OK, acknowledge: true });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.chapter.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { workId: 'work-1', status: { in: ['published', 'scheduled'] } } }),
      );
      // PUB-1's own state change (chapter-unpublish.ts), per chapter, guarded on the status read under the lock
      expect(prisma.chapter.updateMany).toHaveBeenCalledWith({
        where: { id: 'ch-1', status: 'published' },
        data: { status: 'draft', announcedAt: null, announceDoneAt: null, rightsHeldAt: null, notifyFollowers: false },
      });
      expect(prisma.chapter.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'ch-2', status: 'scheduled' } }));
      expect(prisma.planche.deleteMany).toHaveBeenCalledWith({ where: { chapterId: 'ch-1' } });
      expect(prisma.planche.deleteMany).toHaveBeenCalledWith({ where: { chapterId: 'ch-2' } });
      // the œuvre leaves the catalogue, search, rankings and feeds (Work.publishedAt), the archive's parked date with it
      expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { publishedAt: null } });
      expect(prisma.project.updateMany).toHaveBeenCalledWith({ where: { workId: 'work-1' }, data: { archivedPublishedAt: null } });
      // one history entry per chapter taken offline, then the deletion's own
      const kinds = prisma.groupEvent.create.mock.calls.map(([a]: [{ data: { kind: string } }]) => a.data.kind);
      expect(kinds).toEqual(['chapter_unpublished', 'chapter_unpublished', 'project_deleted']);
      // after the commit: the counters, the cached work page and public lists, the bell's release notices
      expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { chapterCount: 0 } });
      expect(redis.del).toHaveBeenCalledWith('work:lames-de-brume');
      expect(redis.delByPattern).toHaveBeenCalledWith('catalog:list:*');
      expect(prisma.$executeRaw).toHaveBeenCalled();
      // the group hears it: nothing taken from the readers silently
      expect(notifications.create.mock.calls[0][0].message).toContain('Ses chapitres en ligne et programmés sont retirés de la lecture.');
    });

    it('never touches credits, earnings, splits, payouts or receipts (CLAUDE.md: the past is never rewritten)', async () => {
      prisma.chapter.findMany.mockResolvedValue(ONLINE);
      prisma.workCreator = { update: jest.fn(), updateMany: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() };
      prisma.earning = { update: jest.fn(), updateMany: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() };
      prisma.revenueSplit = { create: jest.fn(), update: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() };
      await service.remove('acc-lead', 'lames-de-brume', { ...OK, acknowledge: true });
      for (const model of ['workCreator', 'earning', 'revenueSplit']) {
        for (const fn of Object.values(prisma[model] as Record<string, jest.Mock>)) expect(fn).not.toHaveBeenCalled();
      }
      expect(prisma.work.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ slug: expect.anything() }) }));
    });

    it('400 when the typed title does not match exactly, before anything is written', async () => {
      for (const title of ['lames de brume', 'Lames de brume ', '', undefined]) {
        await expect(service.remove('acc-lead', 'lames-de-brume', { title } as never)).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(service.remove('acc-lead', 'lames-de-brume', { title: 'x' })).rejects.toThrow('Le titre saisi ne correspond pas au titre du projet.');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('400 when chapters are online and the readers were not acknowledged: the check runs under the lock and rolls the stamp back', async () => {
      prisma.chapter.findMany.mockResolvedValue(ONLINE);
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).rejects.toThrow(BadRequestException);
      await expect(service.remove('acc-lead', 'lames-de-brume', { ...OK, acknowledge: false })).rejects.toThrow(/lectorat/);
      expect(prisma.project.updateMany).toHaveBeenCalled(); // the stamp came first (the row lock), the throw undoes it
      expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    // Owner, 2026-12-17: « I tried to delete a project that is not yet published and it didn't let me ».
    it('the owner case: a project with nothing online deletes with the title alone, no acknowledgement asked', async () => {
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).resolves.toBeDefined();
      expect(prisma.chapter.updateMany).not.toHaveBeenCalled();
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'project_deleted' }) });
      expect(notifications.create.mock.calls[0][0].message).not.toContain('retirés de la lecture');
      expect(notifications.create.mock.calls[0][0].message).not.toContain('soutiens'); // none to stop
    });

    it('a stale catalogue date with nothing online still leaves the catalogue (no 409 any more)', async () => {
      load(project({ archivedPublishedAt: new Date(), work: { ...project().work, publishedAt: new Date() } }));
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).resolves.toBeDefined();
      expect(prisma.work.update).toHaveBeenCalledWith({ where: { id: 'work-1' }, data: { publishedAt: null } });
      expect(prisma.project.updateMany).toHaveBeenCalledWith({ where: { workId: 'work-1' }, data: { archivedPublishedAt: null } });
    });

    it('the stamp comes first, then the online read, in one transaction: a concurrent publish cannot slip through', async () => {
      const order: string[] = [];
      prisma.project.updateMany.mockImplementation(async (a: { data: Record<string, unknown> }) => (a.data['deletedAt'] && order.push('stamp'), { count: 1 }));
      prisma.chapter.findMany.mockImplementation(async () => (order.push('read'), []));
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(order).toEqual(['stamp', 'read']);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('a cache or counter failure after the commit never fails the delete nor skips the notifications', async () => {
      prisma.chapter.findMany.mockResolvedValue(ONLINE);
      prisma.work.findUnique.mockRejectedValue(new Error('redis down'));
      prisma.$executeRaw.mockRejectedValue(new Error('db blip'));
      prisma.work.update.mockImplementation(async (a: { data: Record<string, unknown> }) => {
        if ('chapterCount' in a.data) throw new Error('db blip');
        return {};
      });
      await expect(service.remove('acc-lead', 'lames-de-brume', { ...OK, acknowledge: true })).resolves.toBeDefined();
      expect(notifications.create).toHaveBeenCalledTimes(2);
    });

    it('a delete that loses the race to another delete returns the winner dates and writes nothing twice', async () => {
      const at = new Date('2026-12-01T10:00:00Z');
      prisma.project.findUnique.mockResolvedValueOnce(project()).mockResolvedValue(project({ deletedAt: at }));
      prisma.project.updateMany.mockResolvedValue({ count: 0 });
      const res = await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(res.deletedAt).toBe(at.toISOString());
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
    });

    it('is idempotent: an already deleted project returns its dates and writes nothing', async () => {
      const at = new Date('2026-12-01T10:00:00Z');
      load(project({ deletedAt: at }));
      const res = await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(res.deletedAt).toBe(at.toISOString());
      expect(prisma.project.updateMany).not.toHaveBeenCalled();
      expect(prisma.groupEvent.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('a notification failure never fails the delete, and never starves the other recipients', async () => {
      notifications.create.mockRejectedValueOnce(new Error('redis down')).mockResolvedValue(null);
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).resolves.toBeDefined();
      expect(notifications.create).toHaveBeenCalledTimes(2);
    });
  });

  // Owner, 2026-12-17 (« Cancel and notify »): the supports stop like a removed collection's (collections.service).
  describe('supports', () => {
    const LEA = { id: 'sub-1', providerRef: 'sub_stripe_1', supporterId: 'fan-1', tier: { priceCents: 450 }, supporter: { email: 'lea@example.test', displayName: 'Léa', deletedAt: null } };
    const GONE = { id: 'sub-2', providerRef: null, supporterId: 'fan-2', tier: { priceCents: 300 }, supporter: { email: 'x@deleted', displayName: 'Utilisateur supprimé', deletedAt: new Date() } };
    /** The live supports query answers `subs`; the open-checkout query (status 'pending') answers `open`. */
    const liveAre = (subs: unknown[], open: unknown[] = []) =>
      prisma.subscription.findMany.mockImplementation(async (a: { where: { status: unknown } }) => (a.where.status === 'pending' ? open : subs));

    it('queues every provider cancel in one bulk call INSIDE the transaction (all or none), keyed per subscription, and cancels the rows there', async () => {
      liveAre([LEA, GONE]);
      const order: string[] = [];
      prisma.groupEvent.create.mockImplementation(async (a: { data: { kind: string } }) => (order.push(a.data.kind), {}));
      queue.enqueueBulk.mockImplementation(async () => (order.push('enqueue'), undefined));
      prisma.subscription.updateMany.mockImplementation(async () => (order.push('rows'), { count: 2 }));
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { scope: 'project', scopeId: 'work-1', status: { in: ['active', 'past_due'] } } }));
      expect(queue.enqueueBulk).toHaveBeenCalledTimes(1);
      expect(queue.enqueueBulk).toHaveBeenCalledWith('account-erasure', [
        { name: 'subscription-cancel', data: { providerRef: 'sub_stripe_1' }, opts: { idempotencyKey: 'project-deleted-cancel-sub-1', attempts: 10, backoffMs: 30_000 } },
      ]);
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['sub-1', 'sub-2'] }, status: { in: ['active', 'past_due'] } },
        data: { status: 'cancelled', cancelledAt: expect.any(Date) },
      });
      // decided first (lock, acknowledgement, chapters offline), then queued, then the rows, all before the commit
      expect(order).toEqual(['project_deleted', 'enqueue', 'rows']);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('tells each live supporter once, in-app and by mail, with the collection path copy; an erased one is told nothing', async () => {
      liveAre([LEA, GONE]);
      await service.remove('acc-lead', 'lames-de-brume', OK);
      const notice = 'La page de soutien de « Lames de brume » a fermé : votre abonnement de 4,50 € par mois est arrêté, aucun autre prélèvement ne sera effectué.';
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'support', { recipientId: 'fan-1', type: 'support', refId: 'sub-1', message: notice }, { idempotencyKey: 'project-deleted-notice-sub-1' });
      expect(email.send).toHaveBeenCalledWith('support_page_closed', 'lea@example.test', { displayName: 'Léa', notice }, { idempotencyKey: 'project-deleted-notice-mail-sub-1' });
      expect(queue.enqueue).toHaveBeenCalledTimes(1);
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(notice).not.toMatch(/—|·/);
    });

    // Task 30c: the open checkouts are expired with the erasure's job, in the SAME bulk call (all or none).
    it('expires every open checkout of the work (subscription and gift) in the same bulk call, keyed per checkout', async () => {
      liveAre([LEA], [{ id: 'sub-p', checkoutRef: 'cs_sub' }]);
      prisma.donation.findMany.mockResolvedValue([{ id: 'don-p', checkoutRef: 'cs_don' }]);
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(prisma.subscription.findMany).toHaveBeenCalledWith({ where: { scope: 'project', scopeId: 'work-1', status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } });
      expect(prisma.donation.findMany).toHaveBeenCalledWith({ where: { scope: 'project', scopeId: 'work-1', status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } });
      expect(queue.enqueueBulk).toHaveBeenCalledTimes(1);
      expect(queue.enqueueBulk).toHaveBeenCalledWith('account-erasure', [
        { name: 'subscription-cancel', data: { providerRef: 'sub_stripe_1' }, opts: { idempotencyKey: 'project-deleted-cancel-sub-1', attempts: 10, backoffMs: 30_000 } },
        { name: 'checkout-expire', data: { sessionId: 'cs_sub', subscriptionId: 'sub-p', reason: 'project_deleted' }, opts: { idempotencyKey: 'project-deleted-expire-sub-p', attempts: 10, backoffMs: 30_000 } },
        { name: 'checkout-expire', data: { sessionId: 'cs_don' }, opts: { idempotencyKey: 'project-deleted-expire-don-p', attempts: 10, backoffMs: 30_000 } },
      ]);
    });

    it('a provider cancel that cannot be queued fails the delete: nothing commits, nobody is told', async () => {
      liveAre([LEA]);
      queue.enqueueBulk.mockRejectedValue(new Error('redis down'));
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).rejects.toThrow('redis down');
      expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('a refused delete (readers not acknowledged) queues no cancel', async () => {
      prisma.chapter.findMany.mockResolvedValue(ONLINE);
      liveAre([LEA]);
      await expect(service.remove('acc-lead', 'lames-de-brume', OK)).rejects.toThrow(BadRequestException);
      expect(queue.enqueueBulk).not.toHaveBeenCalled();
    });

    it('tells the co-members the work\'s supports stop (nothing silent)', async () => {
      liveAre([LEA]);
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(notifications.create.mock.calls[0][0].message).toContain('Les soutiens mensuels de l’œuvre sont arrêtés.');
    });

    it('the group history counts the supports stopped', async () => {
      liveAre([LEA, GONE]);
      await service.remove('acc-lead', 'lames-de-brume', OK);
      expect(prisma.groupEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'project_deleted', after: expect.objectContaining({ supportsStopped: 2 }) }) });
    });
  });

  describe('preview (what the confirm dialog states)', () => {
    it('gives the leader the real counts: chapters published and scheduled, open calls, the others notified, the purge date', async () => {
      prisma.chapter.count.mockImplementation(async ({ where }: { where: { status: string } }) => (where.status === 'published' ? 3 : 1));
      prisma.projectCall.count.mockResolvedValue(2);
      prisma.subscription.count.mockResolvedValue(4);
      const before = Date.now();
      const res = await service.preview('acc-lead', 'lames-de-brume');
      expect(res).toMatchObject({ published: 3, scheduled: 1, openCalls: 2, members: 2, supports: 4 });
      expect(prisma.subscription.count).toHaveBeenCalledWith({ where: { scope: 'project', scopeId: 'work-1', status: { in: ['active', 'past_due'] } } });
      expect(prisma.chapter.count).toHaveBeenCalledWith({ where: { workId: 'work-1', status: 'published' } });
      expect(prisma.chapter.count).toHaveBeenCalledWith({ where: { workId: 'work-1', status: 'scheduled' } });
      expect(prisma.projectCall.count).toHaveBeenCalledWith({ where: { projectId: 'proj-1', status: 'open' } });
      expect(new Date(res.purgeAt).getTime() - before).toBeGreaterThanOrEqual(PROJECT_DELETION_GRACE_DAYS * DAY);
    });

    it('is the leader\'s: 403 for a co-leader or a member, 404 for a stranger', async () => {
      await expect(service.preview('acc-co', 'lames-de-brume')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.preview('acc-yuki', 'lames-de-brume')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.preview('acc-stranger', 'lames-de-brume')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.chapter.count).not.toHaveBeenCalled();
    });
  });

  // Owner decision 2026-12-15 (Q1): « No restore for now ». The soft delete and the purge stay; no member restores.
  describe('no restore', () => {
    it('the service has no restore operation', () => {
      expect((service as unknown as Record<string, unknown>).restore).toBeUndefined();
    });

    it('the delete notification promises no restore, it gives the purge date', async () => {
      await service.remove('acc-lead', 'lames-de-brume', OK);
      const message: string = notifications.create.mock.calls[0][0].message;
      expect(message).not.toMatch(/restaur/i);
      expect(message).toContain('supprimé définitivement le');
    });
  });
});
