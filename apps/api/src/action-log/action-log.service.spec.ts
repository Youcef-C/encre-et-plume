import { NotFoundException } from '@nestjs/common';
import { ActionLogService } from './action-log.service';

function make() {
  const prisma = {
    userActionLog: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    account: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    work: { findMany: jest.fn().mockResolvedValue([]) },
    article: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { prisma, svc: new ActionLogService(prisma as never) };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'l1', actorId: 'u1', action: 'login', targetType: null, targetId: null, metadata: null, ip: '203.0.113.9', userAgent: 'Firefox', createdAt: new Date('2026-12-14T10:00:00.000Z'), ...over,
});

describe('ActionLogService.record (best-effort seam)', () => {
  it('writes one row with the request context; the user agent is bounded', async () => {
    const { svc, prisma } = make();
    await svc.record({ actorId: 'u1', action: 'login', ip: '203.0.113.9', userAgent: 'x'.repeat(1000) });
    expect(prisma.userActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: 'u1', action: 'login', ip: '203.0.113.9', userAgent: 'x'.repeat(300), targetType: null, targetId: null }),
    });
  });

  it('never rejects: a logging failure must not break the request it records', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.create.mockRejectedValue(new Error('db down'));
    await expect(svc.record({ actorId: 'u1', action: 'logout' })).resolves.toBeUndefined();
  });

  it('logs only the error code or class, never its message (it can quote the row: ids, ip)', async () => {
    const { svc, prisma } = make();
    const warn = jest.spyOn(svc['logger'], 'warn').mockImplementation(() => undefined);
    prisma.userActionLog.create.mockRejectedValue(Object.assign(new Error('value 203.0.113.9 for u1 violates'), { code: 'P2003' }));
    await svc.record({ actorId: 'u1', action: 'login', ip: '203.0.113.9' });
    prisma.userActionLog.create.mockRejectedValue(new TypeError('u1 boom'));
    await svc.record({ actorId: 'u1', action: 'login' });
    expect(warn.mock.calls.map((c) => c[0])).toEqual(["action log 'login' not recorded: P2003", "action log 'login' not recorded: TypeError"]);
  });
});

describe('ActionLogService.page', () => {
  it('is the actor own log, newest first, paginated and filtered by action and date range', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.count.mockResolvedValue(45);
    const res = await svc.page('u1', { page: 3, limit: 20, action: 'login', from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T22:59:59.999Z' }, true);
    const where = { actorId: 'u1', action: 'login', createdAt: { gte: new Date('2026-12-01T00:00:00.000Z'), lte: new Date('2026-12-14T22:59:59.999Z') } };
    expect(prisma.userActionLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 40, take: 20 }));
    expect(prisma.userActionLog.count).toHaveBeenCalledWith({ where });
    expect(res).toEqual({ items: [], page: 3, pageSize: 20, total: 45 });
  });

  it('caps the page size and defaults to page 1', async () => {
    const { svc, prisma } = make();
    await svc.page('u1', { limit: 500 }, true);
    expect(prisma.userActionLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 50 }));
  });

  it('links targets that have a page, in one query per kind (no N+1); an erased profile gets no link', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.findMany.mockResolvedValue([
      row({ id: 'a', action: 'role_change', targetType: 'account', targetId: 'p1', metadata: { oldRole: 'utilisateur', newRole: 'maintainer' } }),
      row({ id: 'b', action: 'role_change', targetType: 'account', targetId: 'p2' }),
      row({ id: 'c', action: 'group_change', targetType: 'work', targetId: 'w1' }),
      row({ id: 'd', action: 'moderation', targetType: 'illustration', targetId: 'i1' }),
      row({ id: 'e', action: 'contest_action', targetType: 'contest', targetId: 'c1' }),
      row({ id: 'f', action: 'contract_status', targetType: 'contract', targetId: 'k1' }),
      row({ id: 'g', action: 'appeal_filed', targetType: 'sanction', targetId: 's1' }),
      row({ id: 'h', action: 'moderation', targetType: 'comment', targetId: 'm1' }),
    ]);
    prisma.account.findMany.mockResolvedValue([{ id: 'p1', profileSlug: 'lea-martin', deletedAt: null }, { id: 'p2', profileSlug: 'deleted-p2', deletedAt: new Date() }]);
    prisma.work.findMany.mockResolvedValue([{ id: 'w1', slug: 'lames-de-brume' }]);
    const { items } = await svc.page('u1', {}, true);
    expect(items.map((i) => i.targetHref)).toEqual(['/lea-martin', null, '/oeuvre/lames-de-brume', '/illustration/i1', '/concours/c1', '/contrats', '/sanctions', null]);
    expect(prisma.article.findMany).not.toHaveBeenCalled(); // no article on the page: no query
    expect(prisma.account.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.work.findMany).toHaveBeenCalledTimes(1);
    expect(items[0]).toEqual(expect.objectContaining({ createdAt: '2026-12-14T10:00:00.000Z', metadata: { oldRole: 'utilisateur', newRole: 'maintainer' }, ip: '203.0.113.9' }));
  });

  it('an article links to its public page only while it is published (one query)', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.findMany.mockResolvedValue([row({ id: 'a', action: 'article_action', targetType: 'article', targetId: 'ar1' }), row({ id: 'b', action: 'article_action', targetType: 'article', targetId: 'ar2' })]);
    prisma.article.findMany.mockResolvedValue([{ id: 'ar1' }]);
    const { items } = await svc.page('u1', {}, true);
    expect(items.map((i) => i.targetHref)).toEqual(['/actualites/ar1', null]);
    expect(prisma.article.findMany).toHaveBeenCalledWith({ where: { id: { in: ['ar1', 'ar2'] }, status: 'published' }, select: { id: true } });
  });

  it('the « Mes sanctions » link is for the owner only, not the staff view', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.findMany.mockResolvedValue([row({ action: 'appeal_filed', targetType: 'sanction', targetId: 's1' })]);
    expect((await svc.page('u1', {}, false)).items[0].targetHref).toBeNull();
  });
});

describe('ActionLogService.forStaff / people', () => {
  const staffPrisma = (viewerRole: string, person: unknown = { id: 'u1', displayName: 'Léa Martin', deletedAt: null }) => {
    const m = make();
    m.prisma.account.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'staff' ? { role: viewerRole } : person));
    return m;
  };

  it('names the person; an unknown or erased account answers 404', async () => {
    expect((await staffPrisma('admin').svc.forStaff('staff', 'u1', {})).person).toEqual({ id: 'u1', displayName: 'Léa Martin' });
    await expect(staffPrisma('admin', null).svc.forStaff('staff', 'nope', {})).rejects.toThrow(NotFoundException);
    await expect(staffPrisma('admin', { id: 'u1', displayName: 'Compte supprimé', deletedAt: new Date() }).svc.forStaff('staff', 'u1', {})).rejects.toThrow(NotFoundException);
  });

  it('an admin sees the ip and browser; a maintainer never does (the role is read from the database)', async () => {
    const a = staffPrisma('admin');
    a.prisma.userActionLog.findMany.mockResolvedValue([row()]);
    expect((await a.svc.forStaff('staff', 'u1', {})).items[0]).toEqual(expect.objectContaining({ ip: '203.0.113.9', userAgent: 'Firefox' }));
    const m = staffPrisma('maintainer');
    m.prisma.userActionLog.findMany.mockResolvedValue([row()]);
    expect((await m.svc.forStaff('staff', 'u1', {})).items[0]).toEqual(expect.objectContaining({ ip: null, userAgent: null }));
  });

  it('the picker searches live accounts by name, bounded, never selecting the e-mail', async () => {
    const { svc, prisma } = make();
    expect(await svc.people(' a ')).toEqual({ items: [] }); // under 2 characters: no query
    expect(prisma.account.findMany).not.toHaveBeenCalled();
    prisma.account.findMany.mockResolvedValue([{ id: 'u1', displayName: 'Léa Martin', profileSlug: 'lea-martin', role: 'utilisateur' }]);
    expect(await svc.people('Léa')).toEqual({ items: [{ id: 'u1', displayName: 'Léa Martin', slug: 'lea-martin', role: 'utilisateur' }] });
    const args = prisma.account.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ deletedAt: null, displayName: { contains: 'Léa', mode: 'insensitive' } });
    expect(args.take).toBe(20);
    expect(args.select.email).toBeUndefined();
  });
});
