import { ConflictException, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { REPORTS_LIST_SPEC, ReportsAdminService } from './reports-admin.service';
import { parseAdminListQuery } from '../admin-list/admin-list';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  targetType: 'work',
  targetId: 'w1',
  targetTitle: 'Néon Sutra',
  targetOwnerName: 'Aya',
  targetPath: '/oeuvre/neon-sutra',
  reason: 'spam',
  details: 'pub',
  status: 'queued',
  createdAt: new Date('2026-12-01'),
  resolvedAt: null,
  resolutionNote: null,
  reporter: { displayName: 'Théo' },
  resolvedBy: null,
  actions: [],
  ...over,
});

function make() {
  const tx = {
    report: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    reportAction: { create: jest.fn().mockResolvedValue({}) },
    comment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ status: 'visible', authorId: 'u2' }) },
    review: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ status: 'visible', authorId: 'u2', work: { slug: 'neon-sutra' } }) },
    work: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ moderationStatus: 'visible' }) },
    illustration: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ moderationStatus: 'hidden', artistId: 'u2' }) },
    message: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    account: { findUnique: jest.fn().mockResolvedValue({ role: 'maintainer' }), findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    sanction: { create: jest.fn().mockResolvedValue({ id: 's1' }) },
    bannedEmail: { createMany: jest.fn().mockResolvedValue({ count: 1 }) }, // owner 2026-12-15: the denylist
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]),
  };
  const prisma = {
    report: {
      findMany: jest.fn().mockResolvedValue([row()]),
      count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue({ reporterId: 'acc-reporter', targetTitle: 'Néon Sutra' }),
      groupBy: jest.fn().mockResolvedValue([
        { status: 'queued', _count: { _all: 3 } },
        { status: 'resolved', _count: { _all: 2 } },
        { status: 'dismissed', _count: { _all: 1 } },
      ]),
    },
    comment: { ...tx.comment, findMany: jest.fn().mockResolvedValue([]) },
    review: { ...tx.review, findMany: jest.fn().mockResolvedValue([]) },
    workCreator: { findMany: jest.fn().mockResolvedValue([{ accountId: 'u2', workId: 'w9' }]) },
    message: { findUnique: jest.fn().mockResolvedValue({ senderId: 'u2', removedAt: null }), findMany: jest.fn().mockResolvedValue([]) },
    work: { ...tx.work, findFirst: jest.fn().mockResolvedValue({ id: 'w1' }) },
    illustration: { ...tx.illustration, findMany: jest.fn().mockResolvedValue([]) },
    account: tx.account,
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const redis = { setOrThrow: jest.fn().mockResolvedValue(undefined), delOrThrow: jest.fn().mockResolvedValue(undefined), del: jest.fn().mockResolvedValue(undefined), delByPattern: jest.fn().mockResolvedValue(undefined) };
  const content = { afterChange: jest.fn().mockResolvedValue(undefined) };
  const bans = { afterBan: jest.fn().mockResolvedValue(undefined) };
  const sanctions = { afterTemporary: jest.fn().mockResolvedValue(undefined) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const messages = { afterModeration: jest.fn().mockResolvedValue(undefined) };
  const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
  return {
    tx, prisma, redis, content, bans, sanctions, notifications, messages, email,
    svc: new ReportsAdminService(prisma as never, redis as never, content as never, bans as never, sanctions as never, notifications as never, messages as never, email as never),
  };
}

describe('ReportsAdminService', () => {
  const q = (o: object = {}) => ({ ...parseAdminListQuery({}, REPORTS_LIST_SPEC), ...o });

  it('lists everything newest first, paginated', async () => {
    const { svc, prisma } = make();
    const res = await svc.list(q({ page: 2 }));
    expect(prisma.report.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {}, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 25, take: 25 }));
    expect(res).toMatchObject({ total: 1, page: 2, size: 25 });
    expect(res.items[0]).toMatchObject({ id: 'r1', targetTitle: 'Néon Sutra', status: 'queued' });
  });

  it('maps each status group to its statuses, and filters type, reason, reporter and search', async () => {
    const { svc, prisma } = make();
    const reporter = '0190aaaa-0000-7000-8000-000000000001';
    await svc.list(q({ q: 'neon', sort: 'targetType', dir: 'asc', filters: { status: ['a_traiter', 'resolu'], targetType: ['work', 'comment'], reason: ['spam'], reporter: [reporter] } }));
    const arg = prisma.report.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      status: { in: ['queued', 'resolved', 'dismissed'] }, targetType: { in: ['work', 'comment'] }, reason: { in: ['spam'] }, reporterId: reporter,
      OR: [{ targetTitle: { contains: 'neon', mode: 'insensitive' } }, { targetOwnerName: { contains: 'neon', mode: 'insensitive' } }],
    });
    expect(arg.orderBy).toEqual([{ targetType: 'asc' }, { id: 'desc' }]);
  });

  it('the target filter is the reports received by that account (same definition as the user page)', async () => {
    const { svc, prisma } = make();
    const target = '0190aaaa-0000-7000-8000-000000000002';
    prisma.$queryRaw.mockResolvedValue([{ id: 'r7' }, { id: 'r8' }]);
    await svc.list(q({ filters: { target: [target] } }));
    const where = prisma.report.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual({ id: { in: ['r7', 'r8'] } });
    // One query that starts from Report: nothing the person wrote is loaded.
    expect(prisma.comment.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw.mock.calls[0][0].values).toContainEqual([target]);
  });

  it('400s on an unknown value, a bad account id, an unknown sort or filter key', async () => {
    const { svc } = make();
    await expect(svc.list(q({ filters: { status: ['nope'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { targetType: ['nope'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { reason: ['nope'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { reporter: ['x'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { target: ['x'] } }))).rejects.toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ sort: 'reason' }, REPORTS_LIST_SPEC)).toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ foo: '1' }, REPORTS_LIST_SPEC)).toThrow(BadRequestException);
  });

  it('exports the table columns for a selection, as French labels', async () => {
    const { svc, prisma } = make();
    const rows = await svc.exportRows(q({ ids: ['r1'] }), 0, 1000);
    expect(prisma.report.findMany.mock.calls[0][0]).toMatchObject({ where: { id: { in: ['r1'] } }, skip: 0, take: 1000 });
    expect(rows).toEqual([[new Date('2026-12-01'), 'Œuvre « Néon Sutra »', 'Spam', 'à traiter']]);
  });

  it('bulk runs act once per id with the note, and collects the one failure', async () => {
    const { svc } = make();
    const ids = ['0190aaaa-0000-7000-8000-000000000001', '0190aaaa-0000-7000-8000-000000000002', '0190aaaa-0000-7000-8000-000000000003'];
    const spy = jest.spyOn(svc, 'act').mockResolvedValueOnce({} as never).mockRejectedValueOnce(new ConflictException('Ce signalement a déjà été pris en charge ou clos.')).mockResolvedValueOnce({} as never);
    const res = await svc.bulk('staff', 'resolve', ' Vu ', ids);
    expect(spy.mock.calls).toEqual(ids.map((id) => [id, 'staff', { action: 'resolve', note: 'Vu' }]));
    expect(res).toEqual({ done: 2, failed: [{ id: ids[1], reason: 'Ce signalement a déjà été pris en charge ou clos.' }] });
  });

  it('bulk needs a note and touches nothing without one', async () => {
    const { svc } = make();
    const spy = jest.spyOn(svc, 'act');
    expect(() => svc.bulk('staff', 'dismiss', '  ', ['0190aaaa-0000-7000-8000-000000000001'])).toThrow(BadRequestException);
    expect(spy).not.toHaveBeenCalled();
  });

  it('names the person behind a reporter or target filter, 404 when gone', async () => {
    const { svc, prisma } = make();
    prisma.account.findFirst.mockResolvedValueOnce({ displayName: 'Aya' });
    expect(await svc.person('a1')).toEqual({ displayName: 'Aya' });
    await expect(svc.person('a2')).rejects.toThrow(NotFoundException);
  });

  it('counts the three groups, resolved + dismissed together', async () => {
    const { svc } = make();
    expect(await svc.counts()).toEqual({ a_traiter: 3, en_cours: 0, resolu: 3 });
  });

  it('the detail links only to a page that opens: an unpublished work or a banned or deleted profile has no path', async () => {
    const { svc, prisma } = make();
    expect((await svc.detail('r1')).targetPath).toBe('/oeuvre/neon-sutra');
    expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'w1', publishedAt: { not: null } } }));
    prisma.work.findFirst.mockResolvedValue(null);
    expect((await svc.detail('r1')).targetPath).toBeNull();
    prisma.report.findUnique.mockResolvedValue(row({ targetType: 'profile', targetId: 'u9', targetPath: '/lucas' }));
    prisma.account.findFirst.mockResolvedValue(null);
    expect((await svc.detail('r1')).targetPath).toBeNull();
    expect(prisma.account.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u9', deletedAt: null, bannedAt: null } }));
    prisma.account.findFirst.mockResolvedValue({ id: 'u9' });
    expect((await svc.detail('r1')).targetPath).toBe('/lucas');
  });

  it('404s on an unknown report', async () => {
    const { svc, prisma } = make();
    prisma.report.findUnique.mockResolvedValue(null);
    await expect(svc.detail('x')).rejects.toThrow(NotFoundException);
  });

  it('claim moves queued to reviewing and logs who did it', async () => {
    const { svc, tx } = make();
    await svc.act('r1', 'staff1', { action: 'claim' });
    expect(tx.report.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', status: 'queued' }, data: { status: 'reviewing' } });
    expect(tx.reportAction.create).toHaveBeenCalledWith({ data: { reportId: 'r1', actorId: 'staff1', action: 'claim', note: null } });
  });

  it('dismiss resolves with who/when and keeps the note', async () => {
    const { svc, tx } = make();
    await svc.act('r1', 'staff1', { action: 'dismiss', note: ' RAS ' });
    const call = tx.report.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'r1', status: { in: ['queued', 'reviewing'] } });
    expect(call.data).toMatchObject({ status: 'dismissed', resolvedById: 'staff1', resolutionAction: 'dismiss', resolutionNote: 'RAS' });
    expect(call.data.resolvedAt).toBeInstanceOf(Date);
  });

  describe('F-16: the person who reported is told the decision by e-mail (Modération, mandatory)', () => {
    const REPORT = { reporterId: 'u-rep', targetType: 'comment', createdAt: new Date('2026-12-03T10:00:00Z') };

    it('dismissed: « report_decided » with what was reported and when, never the staff note, keyed by the report', async () => {
      const { svc, prisma, email } = make();
      prisma.report.findUnique.mockImplementation(({ select }: { select?: Record<string, boolean> }) => Promise.resolve(select?.['reporterId'] ? REPORT : row()));
      await svc.act('r1', 'staff1', { action: 'dismiss', note: 'RAS, contenu conforme' });
      expect(email.sendToAccount).toHaveBeenCalledWith('report_decided', 'u-rep', { target: 'un commentaire', date: '3 décembre 2026', outcome: 'dismissed' }, { idempotencyKey: 'report-decided-r1' });
      expect(JSON.stringify(email.sendToAccount.mock.calls)).not.toContain('RAS');
    });

    it('closed with an action (hide, a sanction, resolve): « actioned », nothing about which measure', async () => {
      const { svc, prisma, email } = make();
      prisma.report.findUnique.mockImplementation(({ select }: { select?: Record<string, boolean> }) =>
        Promise.resolve(select?.['reporterId'] ? { ...REPORT, targetType: 'work' } : row({ targetType: 'comment', targetId: 'c1' })),
      );
      await svc.act('r1', 'staff1', { action: 'resolve', note: 'Traité' });
      expect(email.sendToAccount).toHaveBeenCalledWith('report_decided', 'u-rep', { target: 'une œuvre', date: '3 décembre 2026', outcome: 'actioned' }, { idempotencyKey: 'report-decided-r1' });
    });

    it('a claim or a restore decides nothing: no e-mail; a report whose author is gone (SetNull) neither', async () => {
      const { svc, prisma, email } = make();
      await svc.act('r1', 'staff1', { action: 'claim' });
      prisma.report.findUnique.mockImplementation(({ select }: { select?: Record<string, boolean> }) => Promise.resolve(select?.['reporterId'] ? { ...REPORT, reporterId: null } : row()));
      await svc.act('r1', 'staff1', { action: 'dismiss' });
      expect(email.sendToAccount).not.toHaveBeenCalled();
    });

    it('a 409 (someone else closed it first) sends nothing; an e-mail failure never undoes the decision', async () => {
      const { svc, tx, prisma, email } = make();
      tx.report.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(svc.act('r1', 'staff1', { action: 'dismiss' })).rejects.toBeInstanceOf(ConflictException);
      expect(email.sendToAccount).not.toHaveBeenCalled();
      prisma.report.findUnique.mockImplementation(({ select }: { select?: Record<string, boolean> }) => Promise.resolve(select?.['reporterId'] ? REPORT : row()));
      email.sendToAccount.mockRejectedValue(new Error('redis down'));
      await expect(svc.act('r1', 'staff1', { action: 'dismiss' })).resolves.toMatchObject({ id: 'r1' });
    });
  });

  it('resolve requires a note', async () => {
    const { svc, tx } = make();
    await expect(svc.act('r1', 'staff1', { action: 'resolve', note: '  ' })).rejects.toThrow(BadRequestException);
    expect(tx.report.updateMany).not.toHaveBeenCalled();
  });

  it('409s when the report already moved on, writing nothing to history', async () => {
    const { svc, tx } = make();
    tx.report.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.act('r1', 'staff1', { action: 'claim' })).rejects.toThrow(ConflictException);
    expect(tx.reportAction.create).not.toHaveBeenCalled();
  });

  describe('content moderation from a report (AD-5)', () => {
    const comment = (over = {}) => row({ targetType: 'comment', targetId: 'c1', ...over });

    it('hide closes the report AND hides the comment, one transaction, one audit row each', async () => {
      const { svc, tx, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment());
      await svc.act('r1', 'staff1', { action: 'hide', note: 'Insultes' });
      expect(tx.report.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'resolved', resolutionAction: 'hide', resolutionNote: 'Insultes' });
      expect(tx.comment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'hidden', moderatedById: 'staff1' }) }));
      expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: { targetType: 'comment', targetId: 'c1', action: 'hide', actorId: 'staff1', actorWasStaff: true, reportId: 'r1', note: 'Insultes' } });
      expect(tx.reportAction.create).toHaveBeenCalledWith({ data: { reportId: 'r1', actorId: 'staff1', action: 'hide', note: 'Insultes' } });
    });

    it('remove soft-deletes a review', async () => {
      const { svc, tx, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment({ targetType: 'review', targetId: 'v1' }));
      await svc.act('r1', 'staff1', { action: 'remove', note: 'Haineux' });
      expect(tx.review.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'deleted' }) }));
    });

    it('a review moderated from a report drops the work page cache, like PATCH /reviews', async () => {
      const { svc, prisma, redis } = make();
      prisma.report.findUnique.mockResolvedValue(comment({ targetType: 'review', targetId: 'v1' }));
      await svc.act('r1', 'staff1', { action: 'hide', note: 'Haineux' });
      expect(redis.del).toHaveBeenCalledWith('work:neon-sutra');
    });

    it('a failing cache lookup after the commit never turns the decision into a 500', async () => {
      const { svc, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment({ targetType: 'review', targetId: 'v1' }));
      prisma.review.findUnique.mockRejectedValueOnce(new Error('db down'));
      await expect(svc.act('r1', 'staff1', { action: 'hide', note: 'x' })).resolves.toBeDefined();
    });

    it('a comment decision touches no work cache', async () => {
      const { svc, prisma, redis } = make();
      prisma.report.findUnique.mockResolvedValue(comment());
      await svc.act('r1', 'staff1', { action: 'hide', note: 'x' });
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('requires a note, and only applies to moderable content (not a profile)', async () => {
      const { svc, tx, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment());
      await expect(svc.act('r1', 's', { action: 'hide' })).rejects.toThrow(BadRequestException);
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'profile' }));
      await expect(svc.act('r1', 's', { action: 'hide', note: 'x' })).rejects.toThrow(BadRequestException);
      expect(tx.report.updateMany).not.toHaveBeenCalled();
    });

    it('rolls back (409) when the content is not in a compatible state', async () => {
      const { svc, tx, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment());
      tx.comment.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.act('r1', 's', { action: 'hide', note: 'x' })).rejects.toThrow(ConflictException);
    });

    it('restore reinstates the content on a closed report without touching the report status', async () => {
      const { svc, tx, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment({ status: 'resolved' }));
      await svc.act('r1', 'staff1', { action: 'restore' });
      expect(tx.report.updateMany).not.toHaveBeenCalled();
      expect(tx.comment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'visible' }) }));
      expect(tx.reportAction.create).toHaveBeenCalledWith({ data: { reportId: 'r1', actorId: 'staff1', action: 'restore', note: null } });
    });

    it('the detail carries the current state of a moderable target', async () => {
      const { svc, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(comment());
      prisma.comment.findUnique.mockResolvedValue({ status: 'hidden' });
      expect((await svc.detail('r1')).targetStatus).toBe('hidden');
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'profile' }));
      expect((await svc.detail('r1')).targetStatus).toBeNull();
    });
  });

  describe('work and illustration revocation from a report (AD-4)', () => {
    it('hide revokes the work in the report transaction, the note as motif, then caches + creators', async () => {
      const { svc, tx, prisma, content } = make();
      prisma.report.findUnique.mockResolvedValue(row());
      await svc.act('r1', 'staff1', { action: 'hide', note: 'Plagiat avéré' });
      expect(tx.report.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'resolved', resolutionAction: 'hide' });
      expect(tx.work.updateMany).toHaveBeenCalledWith({ where: { id: 'w1', moderationStatus: 'visible', publishedAt: { not: null } }, data: { moderationStatus: 'hidden' } });
      expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: { targetType: 'work', targetId: 'w1', action: 'hide', actorId: 'staff1', actorWasStaff: true, reportId: 'r1', note: 'Plagiat avéré' } });
      expect(content.afterChange).toHaveBeenCalledWith('work', 'w1', true, 'Plagiat avéré');
    });

    it('restore brings an illustration back, report left as it is', async () => {
      const { svc, tx, prisma, content } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'illustration', targetId: 'i1', status: 'resolved' }));
      await svc.act('r1', 'staff1', { action: 'restore' });
      expect(tx.report.updateMany).not.toHaveBeenCalled();
      expect(tx.illustration.updateMany).toHaveBeenCalledWith({ where: { id: 'i1', moderationStatus: 'hidden' }, data: { moderationStatus: 'visible' } });
      expect(content.afterChange).toHaveBeenCalledWith('illustration', 'i1', false, null);
    });

    it('remove never applies to a work: 400, no audit, no side effect', async () => {
      const { svc, tx, prisma, content } = make();
      prisma.report.findUnique.mockResolvedValue(row());
      await expect(svc.act('r1', 'staff1', { action: 'remove', note: 'x' })).rejects.toThrow(BadRequestException);
      expect(tx.moderationAction.create).not.toHaveBeenCalled();
      expect(tx.reportAction.create).not.toHaveBeenCalled();
      expect(content.afterChange).not.toHaveBeenCalled();
    });

    it('a comment decision runs no work or illustration side effect', async () => {
      const { svc, prisma, content } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'comment', targetId: 'c1' }));
      await svc.act('r1', 'staff1', { action: 'hide', note: 'x' });
      expect(content.afterChange).not.toHaveBeenCalled();
    });

    it('the detail carries the moderation state of a work or an illustration', async () => {
      const { svc, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(row());
      expect((await svc.detail('r1')).targetStatus).toBe('visible');
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'illustration', targetId: 'i1' }));
      expect((await svc.detail('r1')).targetStatus).toBe('hidden');
    });
  });

  describe('AD-6 ban action (the author of the reported thing)', () => {
    const asReport = (prisma: ReturnType<typeof make>['prisma'], targetType: string) => prisma.report.findUnique.mockResolvedValue(row({ targetType, targetId: 't1' }));
    const admin = (tx: ReturnType<typeof make>['tx']) => {
      tx.account.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'u2' ? { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null } : { role: 'admin' }),
      );
      const t = tx as unknown as Record<string, Record<string, jest.Mock>>;
      for (const k of ['work', 'illustration']) t[k]['findMany'] = jest.fn().mockResolvedValue([]);
      t['comment'] = { ...t['comment'], findMany: jest.fn().mockResolvedValue([]) };
      t['review'] = { ...t['review'], findMany: jest.fn().mockResolvedValue([]) };
      (tx as unknown as { sanction: unknown }).sanction = { create: jest.fn().mockResolvedValue({ id: 's1' }) };
      (tx as unknown as { $queryRaw: jest.Mock }).$queryRaw = jest.fn().mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]);
    };

    it.each([
      ['profile', 'profil'],
      ['comment', undefined],
      ['review', undefined],
      ['work', 'oeuvre'],
      ['illustration', 'illustration'],
      ['message', undefined], // MC-10: the sender of the reported message
    ])('a %s report: closes the report and bans its author in one transaction, Redis last', async (type, context) => {
      const { svc, prisma, tx, redis, bans } = make();
      asReport(prisma, type);
      if (type === 'profile') prisma.account.findFirst.mockResolvedValue({ id: 'u2' });
      admin(tx);
      const order: string[] = [];
      tx.reportAction.create.mockImplementation(async () => void order.push('reportAction'));
      redis.setOrThrow.mockImplementation(async () => void order.push('redis'));
      await svc.act('r1', 'u1', { action: 'ban', note: 'Harcèlement répété' });
      expect(tx.report.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'resolved', resolutionAction: 'ban' }) }));
      expect((tx as unknown as { sanction: { create: jest.Mock } }).sanction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'u2', reason: 'Harcèlement répété', reportId: 'r1', sourceContext: context ?? null, sourceId: 't1' }) });
      expect(order).toEqual(['reportAction', 'redis', 'redis']);
      expect(bans.afterBan).toHaveBeenCalledWith('u2', expect.anything(), 'Harcèlement répété');
    });

    it.each([
      ['warn', 'warning', undefined],
      ['suspend', 'suspension', 24],
    ] as const)('AD-13: %s closes the report and issues a %s on the author, then tells them', async (action, type, durationHours) => {
      const { svc, prisma, tx, sanctions } = make();
      asReport(prisma, 'comment');
      admin(tx);
      (tx as unknown as { account: { findUnique: jest.Mock } }).account.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'u2' ? { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null } : { role: 'maintainer' }),
      );
      (tx as unknown as { sanction: Record<string, jest.Mock> }).sanction = { create: jest.fn().mockResolvedValue({ id: 's1' }), findFirst: jest.fn().mockResolvedValue(null) };
      await svc.act('r1', 'u1', { action, note: 'Ton agressif', durationHours });
      expect(tx.report.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ resolutionAction: action }) }));
      expect((tx as unknown as { sanction: { create: jest.Mock } }).sanction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'u2', type, reason: 'Ton agressif', reportId: 'r1' }) });
      expect(sanctions.afterTemporary).toHaveBeenCalledWith(expect.objectContaining({ sanctionId: 's1', type }), 'Ton agressif');
    });

    it('AD-13: warn and suspend need a motif too', async () => {
      const { svc } = make();
      await expect(svc.act('r1', 'u1', { action: 'warn' })).rejects.toThrow(BadRequestException);
    });

    it('MC-10: « Retirer » removes the reported message in the decision transaction, then the messaging side effects run', async () => {
      const { svc, prisma, tx, messages } = make();
      asReport(prisma, 'message');
      await svc.act('r1', 'u1', { action: 'remove', note: 'Insultes répétées' });
      expect(tx.message.updateMany).toHaveBeenCalledWith({ where: { id: 't1', removedAt: null }, data: { removedAt: expect.any(Date), removalReportId: 'r1' } });
      expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ targetType: 'message', targetId: 't1', action: 'delete', reportId: 'r1', note: 'Insultes répétées' }) });
      expect(tx.report.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'resolved', resolutionAction: 'remove' }) }));
      expect(messages.afterModeration).toHaveBeenCalledWith('t1', true, 'Insultes répétées');
    });

    it('MC-10: a restore brings the message back (any report status), a hide is refused', async () => {
      const { svc, prisma, tx, messages } = make();
      asReport(prisma, 'message');
      await svc.act('r1', 'u1', { action: 'restore' });
      expect(tx.message.updateMany).toHaveBeenCalledWith({ where: { id: 't1', removedAt: { not: null } }, data: { removedAt: null, removalReportId: null } });
      expect(messages.afterModeration).toHaveBeenCalledWith('t1', false, null);
      await expect(svc.act('r1', 'u1', { action: 'hide', note: 'x' })).rejects.toThrow(BadRequestException);
    });

    it('MC-10: the detail says whether the reported message is removed', async () => {
      const { svc, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'message', targetId: 'm1' }));
      expect((await svc.detail('r1')).targetStatus).toBe('visible');
      prisma.message.findUnique.mockResolvedValue({ senderId: 'u2', removedAt: new Date() });
      expect((await svc.detail('r1')).targetStatus).toBe('deleted');
    });

    it('a work with several current creators has no single author to ban', async () => {
      const { svc, prisma } = make();
      asReport(prisma, 'work');
      prisma.workCreator.findMany.mockResolvedValue([{ accountId: 'u2' }, { accountId: 'u3' }]);
      await expect(svc.act('r1', 'u1', { action: 'ban', note: 'x' })).rejects.toThrow(BadRequestException);
    });

    it('the detail says whether the author can be banned (null) or already is (true)', async () => {
      const { svc, prisma } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'work' }));
      prisma.workCreator.findMany.mockResolvedValue([]);
      expect((await svc.detail('r1')).targetBanned).toBeNull();
      prisma.workCreator.findMany.mockResolvedValue([{ accountId: 'u2' }]);
      prisma.account.findFirst.mockResolvedValue({ id: 'u2' });
      expect((await svc.detail('r1')).targetBanned).toBe(true);
    });

    it('a rejected ban transaction reconciles the Redis flag', async () => {
      const { svc, prisma, tx, redis } = make();
      asReport(prisma, 'comment');
      admin(tx);
      prisma.account.findUnique = jest.fn().mockResolvedValue({ bannedAt: null });
      (prisma.$transaction as jest.Mock).mockRejectedValue(new Error('commit failed'));
      await expect(svc.act('r1', 'u1', { action: 'ban', note: 'x' })).rejects.toThrow('commit failed');
      expect(redis.delOrThrow).toHaveBeenCalledWith('banned:u2');
    });

    it('requires a note (the ban reason)', async () => {
      const { svc } = make();
      await expect(svc.act('r1', 'u1', { action: 'ban' })).rejects.toThrow(BadRequestException);
    });

    it('refuses a maintainer: only an admin bans (role read from the DB)', async () => {
      const { svc, prisma, tx } = make();
      asReport(prisma, 'comment');
      await expect(svc.act('r1', 'u1', { action: 'ban', note: 'x' })).rejects.toThrow('Seul un compte admin');
      expect(tx.reportAction.create).toHaveBeenCalled(); // inside the transaction: rolled back by the throw
    });
  });

  describe('AD-2: the person who filed the report hears the decision (never the sanction, the note or the author)', () => {
    it('a dismissal tells the reporter no breach was found', async () => {
      const { svc, prisma, notifications } = make();
      await svc.act('r1', 'staff1', { action: 'dismiss', note: 'Rien à signaler' });
      expect(prisma.report.findFirst).toHaveBeenCalledWith({ where: { id: 'r1', reporter: { deletedAt: null } }, select: { reporterId: true, targetTitle: true } });
      expect(notifications.create).toHaveBeenCalledWith({
        recipientId: 'acc-reporter',
        type: 'report_outcome',
        refId: 'r1',
        message: "Votre signalement sur « Néon Sutra » a été examiné : l'équipe éditoriale n'a pas relevé de manquement aux règles.",
      });
    });

    it.each(['resolve', 'hide', 'remove'] as const)('a %s tells the reporter measures were taken, without saying which', async (action) => {
      const { svc, prisma, notifications } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'comment', targetId: 'c1' }));
      await svc.act('r1', 'staff1', { action, note: 'Insulte, note interne' });
      const message = notifications.create.mock.calls[0][0].message as string;
      expect(message).toBe("Votre signalement sur « Néon Sutra » a été examiné : l'équipe éditoriale a pris les mesures nécessaires. Merci de votre vigilance.");
      expect(message).not.toMatch(/Insulte|Aya/);
    });

    it('a report without a title (a message) is named by nothing but the decision', async () => {
      const { svc, prisma, notifications } = make();
      prisma.report.findFirst.mockResolvedValue({ reporterId: 'acc-reporter', targetTitle: null });
      await svc.act('r1', 'staff1', { action: 'dismiss' });
      expect(notifications.create.mock.calls[0][0].message).toBe("Votre signalement a été examiné : l'équipe éditoriale n'a pas relevé de manquement aux règles.");
    });

    it.each(['claim', 'restore'] as const)('%s closes nothing, so nobody is told', async (action) => {
      const { svc, prisma, notifications } = make();
      prisma.report.findUnique.mockResolvedValue(row({ targetType: 'comment', targetId: 'c1' }));
      tx_hidden(prisma);
      await svc.act('r1', 'staff1', { action });
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('an erased reporter, or a 409, tells nobody', async () => {
      const { svc, prisma, tx, notifications } = make();
      prisma.report.findFirst.mockResolvedValue(null);
      await svc.act('r1', 'staff1', { action: 'dismiss' });
      tx.report.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.act('r1', 'staff1', { action: 'dismiss' })).rejects.toThrow(ConflictException);
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('a failing notification never undoes or fails the decision, and is logged (report id, no personal data)', async () => {
      const { svc, notifications } = make();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      notifications.create.mockRejectedValue(new Error('db blip for acc-reporter'));
      await expect(svc.act('r1', 'staff1', { action: 'dismiss' })).resolves.toMatchObject({ id: 'r1' });
      expect(warn).toHaveBeenCalledWith('reporter notice failed for report r1');
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/acc-reporter|Néon Sutra/);
      warn.mockRestore();
    });
  });
});

/** restore needs content that is not visible (the comment mock is visible by default). */
function tx_hidden(prisma: ReturnType<typeof make>['prisma']) {
  prisma.comment.findUnique.mockResolvedValue({ status: 'hidden', authorId: 'u2' });
}
