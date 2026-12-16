import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { CONTENT_LIST_SPEC, ContentModerationService } from './content-moderation.service';
import { parseAdminListQuery } from '../admin-list/admin-list';

const AT = new Date('2026-12-10T10:00:00Z');

function make() {
  const tx = {
    account: { findUnique: jest.fn().mockResolvedValue({ role: 'maintainer' }) },
    work: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    illustration: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
  };
  const prisma = {
    work: {
      findFirst: jest.fn().mockResolvedValue({ title: 'Néon Sutra', slug: 'neon-sutra' }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    illustration: {
      findFirst: jest.fn().mockResolvedValue({ title: 'Aube' }),
      findUnique: jest.fn().mockResolvedValue({ artistId: 'artist' }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    illustrationCollection: { findMany: jest.fn().mockResolvedValue([{ work: { slug: 'carnet' } }]) },
    workCreator: { findMany: jest.fn().mockResolvedValue([{ accountId: 'c1' }, { accountId: 'c2' }]) },
    report: { findMany: jest.fn().mockResolvedValue([]) },
    moderationAction: { findMany: jest.fn().mockResolvedValue([{ targetId: 'w1', note: 'Plagiat', createdAt: AT }]) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const redis = { del: jest.fn().mockResolvedValue(undefined), delByPattern: jest.fn().mockResolvedValue(undefined) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  return { tx, prisma, redis, notifications, svc: new ContentModerationService(prisma as never, redis as never, notifications as never) };
}

describe('ContentModerationService.setStatus (AD-4)', () => {
  it('revoke: one transaction (state + audit row with the motif), then the notice comes back', async () => {
    const { svc, tx } = make();
    const res = await svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: ' Plagiat ' });
    expect(tx.work.updateMany).toHaveBeenCalledWith({ where: { id: 'w1', moderationStatus: 'visible', publishedAt: { not: null } }, data: { moderationStatus: 'hidden' } });
    expect(tx.moderationAction.create.mock.calls[0][0].data).toMatchObject({ targetType: 'work', targetId: 'w1', action: 'hide', actorId: 'staff', note: 'Plagiat' });
    expect(res).toEqual({ id: 'w1', type: 'work', moderation: { motif: 'Plagiat', at: expect.any(String) } });
  });

  it('revoke requires a motif, and writes nothing without one', async () => {
    const { svc, prisma } = make();
    await expect(svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: '   ' })).rejects.toThrow(BadRequestException);
    await expect(svc.setStatus('staff', 'work', 'w1', { action: 'revoke' })).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a draft is never revoked: the target must be published (404 like an unknown id)', async () => {
    const { svc, prisma } = make();
    prisma.work.findFirst.mockResolvedValueOnce(null);
    await expect(svc.setStatus('staff', 'work', 'draft', { action: 'revoke', motif: 'x' })).rejects.toThrow(NotFoundException);
    expect(prisma.work.findFirst.mock.calls[0][0].where).toEqual({ id: 'draft', publishedAt: { not: null } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('after the commit, a failing side effect is logged, never a 500 (the decision stands)', async () => {
    const { svc, prisma, notifications } = make();
    prisma.workCreator.findMany.mockRejectedValue(new Error('db down'));
    const res = await svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: 'Plagiat' });
    expect(res).toEqual({ id: 'w1', type: 'work', moderation: { motif: 'Plagiat', at: expect.any(String) } });
    expect(notifications.create).not.toHaveBeenCalled();
    await expect(svc.afterChange('work', 'w1', false, null)).resolves.toBeUndefined();
  });

  it('404s on an unknown target, 409s on a stale action', async () => {
    const { svc, prisma, tx } = make();
    prisma.work.findFirst.mockResolvedValueOnce(null);
    await expect(svc.setStatus('staff', 'work', 'nope', { action: 'restore' })).rejects.toThrow(NotFoundException);
    tx.work.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.setStatus('staff', 'work', 'w1', { action: 'restore' })).rejects.toThrow(ConflictException);
  });

  it('is never silent: each current creator hears about the revoke, with the motif', async () => {
    const { svc, notifications } = make();
    await svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: 'Plagiat' });
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: 'c1',
      type: 'moderation',
      refId: 'w1',
      message: "Votre œuvre « Néon Sutra » a été révoquée par l'équipe éditoriale : elle n'est plus visible du public, rien n'est supprimé. Motif : Plagiat",
    });
  });

  it('restore: the artist hears it is visible again; a notification failure never undoes the decision', async () => {
    const { svc, notifications, tx } = make();
    notifications.create.mockRejectedValue(new Error('down'));
    const res = await svc.setStatus('staff', 'illustration', 'i1', { action: 'restore' });
    expect(tx.illustration.updateMany).toHaveBeenCalledWith({ where: { id: 'i1', moderationStatus: 'hidden' }, data: { moderationStatus: 'visible' } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'artist', message: 'Votre illustration « Aube » est de nouveau visible.' }));
    expect(res).toEqual({ id: 'i1', type: 'illustration', moderation: null });
  });

  it('drops the caches that would keep serving it: the work page and every public list', async () => {
    const { svc, redis } = make();
    await svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: 'x' });
    expect(redis.del).toHaveBeenCalledWith('work:neon-sutra');
    expect(redis.delByPattern).toHaveBeenCalledWith('work:neon-sutra:*');
    for (const p of ['home:*', 'catalog:list:*', 'gallery:list:*', 'collections:list:*', 'ranking:*']) expect(redis.delByPattern).toHaveBeenCalledWith(p);
  });

  it('an illustration drops the page cache of every collection it belongs to', async () => {
    const { svc, redis } = make();
    await svc.setStatus('staff', 'illustration', 'i1', { action: 'revoke', motif: 'x' });
    expect(redis.del).toHaveBeenCalledWith('work:carnet');
  });
});

describe('ContentModerationService.list (AD-4, AD-1)', () => {
  const work = (o: Record<string, unknown> = {}) => ({
    id: 'w1',
    slug: 'neon-sutra',
    title: 'Néon Sutra',
    coverImage: null,
    publishedAt: AT,
    moderationStatus: 'visible',
    creators: [{ account: { displayName: 'Aya' } }, { account: { displayName: 'Théo' } }],
    ...o,
  });
  const q = (o: object = {}) => ({ ...parseAdminListQuery({}, CONTENT_LIST_SPEC), ...o });

  it('scopes to published works, newest first, paginated, with the state of each row', async () => {
    const { svc, prisma } = make();
    prisma.report.findMany.mockResolvedValue([{ targetId: 'w2' }, { targetId: 'w2' }]);
    prisma.work.findMany.mockResolvedValue([work(), work({ id: 'w2', slug: 'b' }), work({ id: 'w3', slug: 'c', moderationStatus: 'hidden' })]);
    prisma.work.count.mockResolvedValue(3);
    prisma.moderationAction.findMany.mockResolvedValue([{ targetId: 'w3', note: 'Plagiat', createdAt: AT }]);
    const res = await svc.list(q({ page: 2 }));
    const arg = prisma.work.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ publishedAt: { not: null } });
    expect(arg).toMatchObject({ orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }], skip: 25, take: 25 });
    expect(prisma.report.findMany).toHaveBeenCalledWith({ where: { targetType: 'work', status: { in: ['queued', 'reviewing'] } }, select: { targetId: true } });
    expect(res).toMatchObject({ total: 3, page: 2, size: 25 });
    expect(res.items.map((i) => [i.id, i.state, i.openReports])).toEqual([['w1', 'visible', 0], ['w2', 'signale', 2], ['w3', 'masque', 0]]);
    expect(res.items[0]).toMatchObject({ type: 'work', path: '/oeuvre/neon-sutra', creatorNames: ['Aya', 'Théo'], publishedAt: AT.toISOString(), moderation: null });
    expect(res.items[2].moderation).toEqual({ motif: 'Plagiat', at: AT.toISOString() });
  });

  it.each([
    ['visible', { moderationStatus: 'visible', id: { notIn: ['w2'] } }],
    ['signale', { moderationStatus: 'visible', id: { in: ['w2'] } }],
    ['masque', { moderationStatus: 'hidden' }],
  ] as const)('the %s filter partitions on the same states', async (filter, extra) => {
    const { svc, prisma } = make();
    prisma.report.findMany.mockResolvedValue([{ targetId: 'w2' }]);
    await svc.list(q({ filters: { visibility: [filter] } }));
    expect(prisma.work.findMany.mock.calls[0][0].where).toEqual({ publishedAt: { not: null }, OR: [extra] });
    expect(prisma.work.count).toHaveBeenCalledWith({ where: { publishedAt: { not: null }, OR: [extra] } });
  });

  it('or-es several states, searches the title, sorts by title', async () => {
    const { svc, prisma } = make();
    await svc.list(q({ q: 'neon', sort: 'title', dir: 'asc', filters: { visibility: ['signale', 'masque'] } }));
    const arg = prisma.work.findMany.mock.calls[0][0];
    expect(arg.where.OR).toHaveLength(2);
    expect(arg.where.title).toEqual({ contains: 'neon', mode: 'insensitive' });
    expect(arg.orderBy).toEqual([{ title: 'asc' }, { id: 'asc' }]);
  });

  it('lists illustrations with their artist', async () => {
    const { svc, prisma } = make();
    prisma.illustration.findMany.mockResolvedValue([{ id: 'i1', title: 'Aube', image: 'a.jpg', publishedAt: AT, artistName: 'Lina', moderationStatus: 'visible' }]);
    const res = await svc.list(q({ filters: { type: ['illustration'] } }));
    expect(res.items[0]).toMatchObject({ id: 'i1', type: 'illustration', path: '/illustration/i1', cover: 'a.jpg', creatorNames: ['Lina'], state: 'visible' });
  });

  it('400s on an unknown type or visibility, and on both types at once', async () => {
    const { svc } = make();
    await expect(svc.list(q({ filters: { type: ['comment'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { type: ['work', 'illustration'] } }))).rejects.toThrow(BadRequestException);
    await expect(svc.list(q({ filters: { visibility: ['tous'] } }))).rejects.toThrow(BadRequestException);
  });

  it('rejects unknown sorts and filter keys at parse time', () => {
    expect(() => parseAdminListQuery({ sort: 'moderation' }, CONTENT_LIST_SPEC)).toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ foo: 'x' }, CONTENT_LIST_SPEC)).toThrow(BadRequestException);
  });

  it('exports the table columns, a selection by id, without counting', async () => {
    const { svc, prisma } = make();
    prisma.work.findMany.mockResolvedValue([work()]);
    const rows = await svc.exportRows(q({ ids: ['w1'] }), 0, 1000);
    expect(prisma.work.findMany.mock.calls[0][0]).toMatchObject({ where: { id: { in: ['w1'] } }, skip: 0, take: 1000 });
    expect(prisma.work.count).not.toHaveBeenCalled();
    expect(rows).toEqual([[AT, 'Néon Sutra', 'Aya, Théo', 'Visible']]);
  });
});

describe('ContentModerationService.bulk (AD-1)', () => {
  const ids = ['0190aaaa-0000-7000-8000-000000000001', '0190aaaa-0000-7000-8000-000000000002', '0190aaaa-0000-7000-8000-000000000003'];

  it('runs setStatus once per id, revoke for hidden, and collects the one failure', async () => {
    const { svc } = make();
    const spy = jest.spyOn(svc, 'setStatus').mockResolvedValueOnce({} as never).mockRejectedValueOnce(new ConflictException('Déjà fait.')).mockResolvedValueOnce({} as never);
    const res = await svc.bulk('staff', 'hidden', ' Plagiat ', ids.map((id) => ({ type: 'work' as const, id })));
    expect(spy.mock.calls.map((c) => [c[1], c[2], c[3], c[4]])).toEqual(ids.map((id) => ['work', id, { action: 'revoke', motif: 'Plagiat' }, { skipCaches: true }]));
    expect(res).toEqual({ done: 2, failed: [{ id: ids[1], reason: 'Déjà fait.' }] });
  });

  it('drops the caches once for the items that changed, not once per item; the single path still drops per call', async () => {
    const { svc, redis } = make();
    const spy = jest.spyOn(svc, 'dropCaches');
    await svc.bulk('staff', 'hidden', 'Spam', ids.map((id) => ({ type: 'work' as const, id })));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('work', ids);
    expect(redis.delByPattern.mock.calls.filter((c) => c[0] === 'home:*')).toHaveLength(1);
    spy.mockClear();
    await svc.setStatus('staff', 'work', 'w1', { action: 'revoke', motif: 'x' });
    expect(spy).toHaveBeenCalledWith('work', ['w1']);
  });

  it('drops nothing when no item changed', async () => {
    const { svc } = make();
    jest.spyOn(svc, 'setStatus').mockRejectedValue(new ConflictException('x'));
    const spy = jest.spyOn(svc, 'dropCaches');
    await svc.bulk('staff', 'hidden', 'Spam', [{ type: 'work', id: ids[0] }]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('visible restores; a blank reason is a 400 and touches nothing', async () => {
    const { svc } = make();
    const spy = jest.spyOn(svc, 'setStatus').mockResolvedValue({} as never);
    await svc.bulk('staff', 'visible', 'Erreur', [{ type: 'illustration', id: ids[0] }]);
    expect(spy).toHaveBeenCalledWith('staff', 'illustration', ids[0], { action: 'restore', motif: 'Erreur' }, { skipCaches: true });
    spy.mockClear();
    await expect(svc.bulk('staff', 'hidden', '  ', [{ type: 'work', id: ids[0] }])).rejects.toThrow(BadRequestException);
    expect(spy).not.toHaveBeenCalled();
  });
});
