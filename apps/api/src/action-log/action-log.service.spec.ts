import { BadRequestException, NotFoundException } from '@nestjs/common';
import { parseAdminListQuery } from '../admin-list/admin-list';
import { ACTION_LOG_STAFF_SPEC, ActionLogService } from './action-log.service';
import { requestContext } from '../observability/request-context';

function make() {
  const prisma = {
    userActionLog: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    account: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    work: { findMany: jest.fn().mockResolvedValue([]) },
    article: { findMany: jest.fn().mockResolvedValue([]) },
    contest: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { prisma, svc: new ActionLogService(prisma as never) };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'l1', actorId: 'u1', action: 'login', targetType: null, targetId: null, metadata: null, ip: '203.0.113.9', userAgent: 'Firefox', createdAt: new Date('2026-12-14T10:00:00.000Z'), ...over,
});

describe('ActionLogService.recordOrFail inside a transaction (Task 35)', () => {
  it('writes through the given transaction client, so the entry commits or rolls back with the decision', async () => {
    const { svc, prisma } = make();
    const tx = { userActionLog: { create: jest.fn().mockResolvedValue({}) } };
    await svc.recordOrFail({ actorId: 'a1', action: 'house_name_decided', targetType: 'account', targetId: 'ed', metadata: { action: 'approve' } }, tx as never);
    expect(tx.userActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorId: 'a1', action: 'house_name_decided', targetId: 'ed', metadata: { action: 'approve' } }) });
    expect(prisma.userActionLog.create).not.toHaveBeenCalled();
  });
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

describe('Task 25: never a row as the account an admin views', () => {
  const viewing = <T>(fn: () => Promise<T>) => requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'u1' } }, fn);

  it('a logged read in the mode (oversight, export) lands in the real admin’s log, the viewed account in metadata', async () => {
    const { svc, prisma } = make();
    await viewing(() => svc.recordOrFail({ actorId: 'u1', action: 'admin_export', metadata: { list: 'reports' } }));
    expect(prisma.userActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: 'admin-1', action: 'admin_export', metadata: { list: 'reports', viewAs: 'u1' } }),
    });
  });

  it('leaves the admin’s own rows alone', async () => {
    const { svc, prisma } = make();
    await viewing(() => svc.record({ actorId: 'admin-1', action: 'admin_view_as_end', metadata: { reason: 'stop' } }));
    expect(prisma.userActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorId: 'admin-1', metadata: { reason: 'stop' } }) });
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
    prisma.contest.findMany.mockResolvedValue([{ id: 'c1' }]);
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

  it('links only pages that open: no unpublished work, no banned profile, a draft contest only on the staff view', async () => {
    const { svc, prisma } = make();
    const rows = [
      row({ id: 'a', action: 'moderation', targetType: 'account', targetId: 'p1' }),
      row({ id: 'b', action: 'group_change', targetType: 'work', targetId: 'w-draft' }),
      row({ id: 'c', action: 'contest_action', targetType: 'contest', targetId: 'c-draft' }),
    ];
    prisma.userActionLog.findMany.mockResolvedValue(rows);
    prisma.account.findMany.mockResolvedValue([{ id: 'p1', profileSlug: 'lucas', deletedAt: null, bannedAt: new Date() }]);
    prisma.work.findMany.mockResolvedValue([]); // the query asks for published works only
    // The owner's own log: a contest's public page opens once it is published (here it is not).
    expect((await svc.page('u1', {}, true)).items.map((i) => i.targetHref)).toEqual([null, null, null]);
    expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { id: { in: ['w-draft'] }, publishedAt: { not: null } }, select: { id: true, slug: true } });
    expect(prisma.contest.findMany).toHaveBeenCalledWith({ where: { id: { in: ['c-draft'] }, publishedAt: { not: null } }, select: { id: true } });
    // The staff view: every contest opens on the panel's own contest page.
    expect((await svc.page('u1', {}, false)).items.map((i) => i.targetHref)).toEqual([null, null, '/admin/concours/c-draft']);
  });

  it('the « Mes sanctions » link is for the owner only, not the staff view', async () => {
    const { svc, prisma } = make();
    prisma.userActionLog.findMany.mockResolvedValue([row({ action: 'appeal_filed', targetType: 'sanction', targetId: 's1' })]);
    expect((await svc.page('u1', {}, false)).items[0].targetHref).toBeNull();
  });
});

describe('ActionLogService staff list, export / people', () => {
  const staffPrisma = (viewerRole: string, person: unknown = { id: 'u1', displayName: 'Léa Martin', deletedAt: null }) => {
    const m = make();
    m.prisma.account.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'staff' ? { role: viewerRole } : person));
    return m;
  };
  const q = (raw: Record<string, unknown> = {}) => parseAdminListQuery(raw, ACTION_LOG_STAFF_SPEC);

  it('names the person; an unknown or erased account answers 404', async () => {
    expect((await staffPrisma('admin').svc.staffList('staff', 'u1', q())).person).toEqual({ id: 'u1', displayName: 'Léa Martin' });
    await expect(staffPrisma('admin', null).svc.staffList('staff', 'nope', q())).rejects.toThrow(NotFoundException);
    await expect(staffPrisma('admin', { id: 'u1', displayName: 'Compte supprimé', deletedAt: new Date() }).svc.staffList('staff', 'u1', q())).rejects.toThrow(NotFoundException);
    await expect(staffPrisma('admin', null).svc.staffExport('staff', 'nope', q())).rejects.toThrow(NotFoundException);
  });

  it('sorts by date (newest first by default) or action; pages by size; totals', async () => {
    const { svc, prisma } = staffPrisma('admin');
    prisma.userActionLog.count.mockResolvedValue(61);
    const res = await svc.staffList('staff', 'u1', q({ page: '2', size: '50' }));
    expect(prisma.userActionLog.findMany).toHaveBeenCalledWith({ where: { actorId: 'u1' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 50, take: 50 });
    expect(res).toEqual(expect.objectContaining({ page: 2, size: 50, total: 61 }));
    await svc.staffList('staff', 'u1', q({ sort: 'action', dir: 'asc' }));
    expect(prisma.userActionLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ orderBy: [{ action: 'asc' }, { id: 'desc' }] }));
    expect(() => q({ sort: 'ip' })).toThrow(BadRequestException);
  });

  it('filters: action (known values only), Paris-day range, French action label search, selection', async () => {
    const { svc, prisma } = staffPrisma('admin');
    await svc.staffList('staff', 'u1', q({ action: 'login,logout', createdFrom: '2026-12-01', createdTo: '2026-12-02' }));
    expect(prisma.userActionLog.findMany.mock.calls[0][0].where).toEqual({
      actorId: 'u1',
      action: { in: ['login', 'logout'] },
      createdAt: { gte: new Date('2026-11-30T23:00:00.000Z'), lte: new Date('2026-12-02T22:59:59.999Z') },
    });
    await expect(svc.staffList('staff', 'u1', q({ action: 'delete_everything' }))).rejects.toThrow(BadRequestException);
    await expect(svc.staffList('staff', 'u1', q({ createdFrom: 'hier' }))).rejects.toThrow(BadRequestException);
    await svc.staffList('staff', 'u1', q({ q: 'connexion' }));
    expect(prisma.userActionLog.findMany.mock.calls.at(-1)[0].where.action.in).toContain('login');
    await svc.staffList('staff', 'u1', q({ q: 'zzzzzz' }));
    expect(prisma.userActionLog.findMany.mock.calls.at(-1)[0].where.action).toEqual({ in: [] });
  });

  it('an admin sees the ip and browser; a maintainer never does (the role is read from the database)', async () => {
    const a = staffPrisma('admin');
    a.prisma.userActionLog.findMany.mockResolvedValue([row()]);
    expect((await a.svc.staffList('staff', 'u1', q())).items[0]).toEqual(expect.objectContaining({ ip: '203.0.113.9', userAgent: 'Firefox' }));
    const m = staffPrisma('maintainer');
    m.prisma.userActionLog.findMany.mockResolvedValue([row()]);
    expect((await m.svc.staffList('staff', 'u1', q())).items[0]).toEqual(expect.objectContaining({ ip: null, userAgent: null }));
  });

  it('the export applies the same redaction: a maintainer gets empty ip and browser cells, an admin gets them', async () => {
    const m = staffPrisma('maintainer');
    m.prisma.userActionLog.findMany.mockResolvedValue([row({ targetType: 'account', targetId: 'p1' })]);
    m.prisma.userActionLog.count.mockResolvedValue(1);
    const exp = await m.svc.staffExport('staff', 'u1', q());
    expect(exp.total).toBe(1);
    expect(await exp.fetchChunk(0, 1000)).toEqual([[new Date('2026-12-14T10:00:00.000Z'), 'Connexion', 'Compte', 'p1', null, null]]);
    const a = staffPrisma('admin');
    a.prisma.userActionLog.findMany.mockResolvedValue([row()]);
    const rows = await (await a.svc.staffExport('staff', 'u1', q())).fetchChunk(0, 1000);
    expect(rows[0]!.slice(4)).toEqual(['203.0.113.9', 'Firefox']);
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
