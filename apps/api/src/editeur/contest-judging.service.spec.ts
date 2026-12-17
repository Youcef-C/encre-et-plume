import { parseAdminListQuery } from '../admin-list/admin-list';
import { CONTESTS_LIST_SPEC } from './contest-judging.service';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { AdminContestsController } from './admin-contests.controller';
import { ContestJudgingService } from './contest-judging.service';

type Acc = { role: string; verified: boolean; deletedAt: Date | null };
function setup(contest: { organizerId: string | null; publishedAt: Date | null } | null, acc: Acc | null, reviewerRow: object | null = null) {
  const tx: Record<string, any> = {};
  const prisma: Record<string, any> = {
    contest: { findUnique: jest.fn().mockResolvedValue(contest), findUniqueOrThrow: jest.fn().mockResolvedValue({ title: 'Prix', publishedAt: new Date() }) },
    account: { findUnique: jest.fn().mockResolvedValue(acc), findFirst: jest.fn().mockResolvedValue({ id: 't1' }) },
    contestReviewer: { findUnique: jest.fn().mockResolvedValue(reviewerRow), create: jest.fn().mockResolvedValue({ id: 'rrow1' }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    contestEntryAudit: { create: jest.fn() },
    contestEntry: { count: jest.fn().mockResolvedValue(0) },
    contestEntryScore: { deleteMany: jest.fn(), groupBy: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  Object.assign(tx, prisma);
  const queue = { enqueue: jest.fn() };
  const organizer = { publish: jest.fn(), close: jest.fn(), publishResults: jest.fn(), get: jest.fn().mockResolvedValue({ id: 'c1' }) };
  return { prisma, queue, organizer, svc: new ContestJudgingService(prisma as never, queue as never, organizer as never) };
}
const user: Acc = { role: 'utilisateur', verified: false, deletedAt: null };
const pub = { organizerId: 'ed1', publishedAt: new Date() };

describe('ContestJudgingService (AD-9)', () => {
  it('the staff endpoints are admin + maintainer only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminContestsController)).toEqual(['admin', 'maintainer']);
  });

  it('a regular user with no reviewer row gets the same 404 as an unknown contest', async () => {
    const t = setup(pub, user);
    await expect(t.svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    expect(t.prisma.contestReviewer.findUnique).toHaveBeenCalledWith({ where: { contestId_accountId: { contestId: 'c1', accountId: 'u1' } }, select: { id: true } });
    await expect(setup(null, user).svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('an appointed reviewer judges that contest, whatever their role, and only once it is published', async () => {
    const t = setup(pub, user, { id: 'r' });
    expect(await t.svc.actorFor('u1', 'c1')).toEqual({ accountId: 'u1', organizerId: 'ed1' });
    expect(t.prisma.contestReviewer.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { contestId_accountId: { contestId: 'c1', accountId: 'u1' } } }));
    await expect(t.svc.actorFor('u1', 'c1', 'operate')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(t.svc.actorFor('u1', 'c1', 'staff')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup({ organizerId: 'ed1', publishedAt: null }, user, { id: 'r' }).svc.actorFor('u1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a reviewer cannot appoint reviewers (creator or admin only)', async () => {
    await expect(setup(pub, user, { id: 'r' }).svc.actorFor('u1', 'c1', 'manage')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('owner needs to be a verified editor; staff always judge; maintainer manages platform contests only', async () => {
    await expect(setup(pub, { role: 'editor', verified: false, deletedAt: null }).svc.actorFor('ed1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    expect(await setup(pub, { role: 'editor', verified: true, deletedAt: null }).svc.actorFor('ed1', 'c1', 'manage')).toEqual({ accountId: 'ed1', organizerId: 'ed1' });
    const maint: Acc = { role: 'maintainer', verified: false, deletedAt: null };
    await expect(setup(pub, maint).svc.actorFor('m1', 'c1', 'manage')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await setup({ organizerId: null, publishedAt: null }, maint).svc.actorFor('m1', 'c1', 'manage')).toEqual({ accountId: 'm1', organizerId: null });
    expect(await setup(pub, { role: 'admin', verified: false, deletedAt: null }).svc.actorFor('a1', 'c1', 'manage')).toEqual({ accountId: 'a1', organizerId: 'ed1' });
  });

  it('appointing is audited and notifies the reviewer; a duplicate is a 409', async () => {
    const { svc, prisma, queue } = setup(pub, { role: 'admin', verified: false, deletedAt: null });
    await svc.addReviewer('a1', 'c1', 't1');
    expect(prisma.contestReviewer.create).toHaveBeenCalledWith({ data: { contestId: 'c1', accountId: 't1', addedById: 'a1' }, select: { id: true } });
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ actorId: 'a1', action: 'reviewer-add', detail: { accountId: 't1' } });
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contest', expect.objectContaining({ recipientId: 't1', type: 'contest_jury', refId: 'c1' }), { idempotencyKey: 'contest-jury-reviewer-rrow1' });
    prisma.contestReviewer.create.mockRejectedValue({ code: 'P2002' });
    await expect(svc.addReviewer('a1', 'c1', 't1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('removing is audited and never deletes the scores already given', async () => {
    const { svc, prisma } = setup(pub, { role: 'admin', verified: false, deletedAt: null });
    await svc.removeReviewer('a1', 'c1', 't1');
    expect(prisma.contestEntryAudit.create.mock.calls[0][0].data).toMatchObject({ action: 'reviewer-remove' });
    expect(prisma.contestEntryScore.deleteMany).not.toHaveBeenCalled();
  });

  it('only staff may add entries by hand; the owning editor may operate (voting, juror scores) but not add', async () => {
    const owner: Acc = { role: 'editor', verified: true, deletedAt: null };
    await expect(setup(pub, owner).svc.actorFor('ed1', 'c1', 'staff')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await setup(pub, owner).svc.actorFor('ed1', 'c1', 'operate')).toEqual({ accountId: 'ed1', organizerId: 'ed1' });
    expect(await setup(pub, { role: 'maintainer', verified: false, deletedAt: null }).svc.actorFor('m1', 'c1', 'staff')).toEqual({ accountId: 'm1', organizerId: 'ed1' });
  });

  it('juror progress counts distinct entries and is shown to the owner and staff only', async () => {
    const asOwner = setup(pub, { role: 'editor', verified: true, deletedAt: null });
    asOwner.prisma.contestReviewer.findMany.mockResolvedValue([{ account: { id: 'j1', displayName: 'Mina', profileSlug: 'mina' } }]);
    asOwner.prisma.contestEntry.count.mockResolvedValue(4);
    asOwner.prisma.$queryRaw.mockResolvedValue([{ reviewerId: 'j1', n: 3 }]);
    asOwner.prisma.account.findUnique.mockResolvedValue({ id: 'ed1', displayName: 'Maison', role: 'editor', verified: true, deletedAt: null });
    const r = await asOwner.svc.reviewers('ed1', 'c1');
    expect(r.items[0]).toMatchObject({ accountId: 'j1', scored: 3 });
    expect(r.entryCount).toBe(4);
    const asJuror = setup(pub, user, { id: 'r' });
    asJuror.prisma.contestReviewer.findMany.mockResolvedValue([{ account: { id: 'j1', displayName: 'Mina', profileSlug: 'mina' } }]);
    const j = await asJuror.svc.reviewers('u1', 'c1');
    expect(j.items[0].scored).toBeNull();
    expect(asJuror.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('PE-6: appointing a juror on a contest not yet live tells nobody yet (they hear of it when it goes live)', async () => {
    const { svc, prisma, queue } = setup({ organizerId: 'ed1', publishedAt: null }, { role: 'admin', verified: false, deletedAt: null });
    prisma.contest.findUniqueOrThrow.mockResolvedValue({ title: 'Prix', publishedAt: null });
    await svc.addReviewer('a1', 'c1', 't1');
    expect(prisma.contestReviewer.create).toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('a failed jury notification is logged without the recipient and the appointment still stands', async () => {
    const { svc, queue } = setup(pub, { role: 'admin', verified: false, deletedAt: null });
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    const warn = jest.spyOn((svc as never)['logger'] as { warn: () => void }, 'warn').mockImplementation(() => undefined);
    await expect(svc.addReviewer('a1', 'c1', 't1')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('c1'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('t1'));
  });

  it('approve and reject are for an editor\'s contest (a platform one is published directly); reject carries the reason', async () => {
    const { svc, organizer, prisma } = setup(pub, null);
    (organizer as Record<string, jest.Mock>).review = jest.fn();
    jest.spyOn(svc, 'adminGet').mockResolvedValue({} as never);
    prisma.contest.findUnique.mockResolvedValue({ organizerId: 'ed1' });
    await svc.setStatus('a1', 'c1', 'approve', undefined, '2026-12-14T09:00:00.000Z');
    await svc.setStatus('a1', 'c1', 'reject', 'Trop proche du prix Tsubaki');
    expect((organizer as Record<string, jest.Mock>).review.mock.calls).toEqual([
      [{ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'approve', undefined, '2026-12-14T09:00:00.000Z'],
      [{ accountId: 'a1', organizerId: 'ed1' }, 'c1', 'refuse', 'Trop proche du prix Tsubaki', undefined],
    ]);
    prisma.contest.findUnique.mockResolvedValue({ organizerId: null });
    await expect(svc.setStatus('a1', 'c1', 'approve')).rejects.toBeInstanceOf(ConflictException);
  });

  it('the staff list filters by state, owner and dates, sorts by an allowed key and returns totals', async () => {
    const { svc, prisma } = setup(pub, null);
    prisma.contest.findMany = jest.fn().mockResolvedValue([]);
    prisma.contest.count = jest.fn().mockResolvedValue(2);
    prisma.contestEntry.groupBy = jest.fn().mockResolvedValue([]);
    const q = (raw: Record<string, unknown> = {}) => parseAdminListQuery(raw, CONTESTS_LIST_SPEC);
    const r = await svc.adminList(q({ state: 'pending', owner: 'editor', sort: 'entries', dir: 'asc', page: '2', size: '50', createdFrom: '2026-12-01' }));
    const args = prisma.contest.findMany.mock.calls[0][0];
    expect(args).toMatchObject({ skip: 50, take: 50, orderBy: [{ entries: { _count: 'asc' } }, { id: 'desc' }] });
    expect(args.where.AND).toEqual(expect.arrayContaining([{ OR: [{ publishedAt: null, submittedAt: { not: null } }] }, { organizerId: { not: null } }]));
    expect(args.where.AND.some((c: any) => c.createdAt?.gte instanceof Date)).toBe(true);
    expect(r).toMatchObject({ total: 2, page: 2, size: 50 });
    await expect(svc.adminList(q({ state: 'nope' }))).rejects.toBeInstanceOf(BadRequestException);
    expect(() => q({ sort: 'rank' })).toThrow(BadRequestException);
    expect(await svc.adminCounts()).toEqual({ pending: 2 });
    expect(prisma.contest.count).toHaveBeenLastCalledWith({ where: { publishedAt: null, submittedAt: { not: null } } });
  });

  it('publish is for platform contests only; an editor contest is published by its organization', async () => {
    const { svc, organizer, prisma } = setup(pub, null);
    prisma.contest.findUnique.mockResolvedValue({ organizerId: 'ed1', organizer: null });
    jest.spyOn(svc, 'adminGet').mockResolvedValue({} as never);
    await expect(svc.setStatus('a1', 'c1', 'publish')).rejects.toBeInstanceOf(ConflictException);
    expect(organizer.publish).not.toHaveBeenCalled();
    await svc.setStatus('a1', 'c1', 'close');
    expect(organizer.close).toHaveBeenCalledWith({ accountId: 'a1', organizerId: 'ed1' }, 'c1');
  });
});

describe('AdminContestsController export (AD-1)', () => {
  it('logs the export, writes the header and refuses unknown keys', async () => {
    const svc = { adminCount: jest.fn().mockResolvedValue(0), adminExportRows: jest.fn() };
    const actionLog = { recordOrFail: jest.fn() };
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    const c = new AdminContestsController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);
    await c.export({ accountId: 'a', headers: {} } as never, res as never, { state: 'live' });
    expect(out[0]).toBe('﻿Titre;Organisation;État;Date limite;Participations;Créé le;Publié le\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: { list: 'contests', filters: { state: ['live'] }, rows: 0 } }));
    await expect(c.export({ accountId: 'a', headers: {} } as never, res as never, { bogus: '1' })).rejects.toThrow('Paramètre inconnu');
  });
});
