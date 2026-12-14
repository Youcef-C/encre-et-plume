import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { applyBan, applyUnban } from './ban';

const target = (over: Record<string, unknown> = {}) => ({ id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null, ...over });

function make(over: { actorRole?: string; target?: unknown } = {}) {
  const tx = {
    account: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'u1' ? { role: over.actorRole ?? 'admin' } : over.target === undefined ? target() : over.target)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    sanction: { create: jest.fn().mockResolvedValue({ id: 's1' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn().mockResolvedValue({ id: 's1' }) },
    work: { findMany: jest.fn().mockResolvedValue([{ id: 'w1', slug: 'neon' }]), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ slug: 'neon' }) },
    illustration: { findMany: jest.fn().mockResolvedValue([{ id: 'i1' }]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    moderationAction: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]),
  };
  const redis = { setOrThrow: jest.fn().mockResolvedValue(undefined), delOrThrow: jest.fn().mockResolvedValue(undefined) };
  return { tx, redis, ban: (userId = 'u2', input = {}) => applyBan(tx as never, redis as never, 'u1', userId, { reason: 'Harcèlement', ...input }) };
}

describe('applyBan', () => {
  it('flags the account, records the sanction, hides its content and ends its sessions', async () => {
    const { tx, redis, ban } = make();
    const r = await ban('u2', { sourceContext: 'profil', sourceId: 'u2' });
    expect(tx.account.updateMany).toHaveBeenCalledWith({ where: { id: 'u2', bannedAt: null }, data: { bannedAt: expect.any(Date) } });
    expect(tx.sanction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'u2', type: 'ban', reason: 'Harcèlement', actorId: 'u1', sourceContext: 'profil' }) });
    // The cascade goes through applyModeration: a conditional update + an audit row carrying the sanction id.
    expect(tx.work.updateMany).toHaveBeenCalledWith({ where: { id: 'w1', moderationStatus: 'visible', publishedAt: { not: null } }, data: { moderationStatus: 'hidden' } });
    expect(tx.moderationAction.create).toHaveBeenCalledWith({ data: expect.objectContaining({ targetType: 'illustration', targetId: 'i1', action: 'hide', sanctionId: 's1' }) });
    expect(redis.setOrThrow).toHaveBeenCalledWith('banned:u2', '1');
    expect(redis.setOrThrow).toHaveBeenCalledWith('session-epoch-ms:u2', expect.any(String), expect.any(Number));
    expect(r).toMatchObject({ sanctionId: 's1', workSlugs: ['neon'], hidden: 2 });
  });

  it('only hides works the person alone creates (current creators)', async () => {
    const { tx, ban } = make();
    await ban();
    expect(tx.work.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ creators: { some: { accountId: 'u2', retiredAt: null }, none: { accountId: { not: 'u2' }, retiredAt: null } } }) }),
    );
  });

  it('is admin only, read from the DB', async () => {
    const { tx, ban } = make({ actorRole: 'maintainer' });
    await expect(ban()).rejects.toThrow(ForbiddenException);
    expect(tx.sanction.create).not.toHaveBeenCalled();
  });

  it('refuses a self ban, an unknown or erased account and a second ban', async () => {
    await expect(make().ban('u1')).rejects.toThrow(BadRequestException);
    await expect(make({ target: null }).ban()).rejects.toThrow(NotFoundException);
    await expect(make({ target: target({ deletedAt: new Date() }) }).ban()).rejects.toThrow(NotFoundException);
    await expect(make({ target: target({ bannedAt: new Date() }) }).ban()).rejects.toThrow(ConflictException);
    const racy = make();
    racy.tx.account.updateMany.mockResolvedValue({ count: 0 });
    await expect(racy.ban()).rejects.toThrow(ConflictException);
  });

  it('bans another admin only with an explicit confirmation, never the last one', async () => {
    const admin = target({ role: 'admin' });
    await expect(make({ target: admin }).ban()).rejects.toThrow(BadRequestException);
    await expect(make({ target: admin }).ban('u2', { confirmAdmin: true })).resolves.toBeDefined();
    const last = make({ target: admin });
    last.tx.$queryRaw.mockResolvedValue([{ id: 'u2' }]);
    await expect(last.ban('u2', { confirmAdmin: true })).rejects.toThrow('dernier compte admin');
  });

  it('fails the ban when Redis is down (no live session is left behind)', async () => {
    const { redis, ban } = make();
    redis.setOrThrow.mockRejectedValue(new Error('down'));
    await expect(ban()).rejects.toThrow('down');
  });
});

describe('applyUnban', () => {
  const hide = (id: string, targetType = 'work') => ({ id, targetType, targetId: `${targetType}-1` });

  it('closes the sanction, clears the flag and restores only what the ban hid and nothing overrode', async () => {
    const { tx, redis } = make({ target: target({ bannedAt: new Date() }) });
    tx.moderationAction.findMany.mockResolvedValue([hide('m1'), hide('m2', 'illustration')]);
    // work-1: the ban's hide is still the latest row; illustration-1: staff restored then re-revoked it (a later row).
    tx.moderationAction.findFirst.mockImplementation(({ where }: { where: { targetType: string } }) => Promise.resolve(where.targetType === 'work' ? { id: 'm1' } : { id: 'later' }));
    tx.work.updateMany.mockResolvedValue({ count: 1 });
    const r = await applyUnban(tx as never, redis as never, 'u1', 'u2', 'Erreur');
    expect(tx.sanction.updateMany).toHaveBeenCalledWith({ where: { userId: 'u2', type: 'ban', liftedAt: null }, data: { liftedById: 'u1', liftedAt: expect.any(Date), liftReason: 'Erreur' } });
    expect(tx.account.update).toHaveBeenCalledWith({ where: { id: 'u2' }, data: { bannedAt: null } });
    expect(tx.work.updateMany).toHaveBeenCalledWith({ where: { id: 'work-1', moderationStatus: 'hidden' }, data: { moderationStatus: 'visible' } });
    expect(tx.illustration.updateMany).not.toHaveBeenCalled();
    expect(redis.delOrThrow).toHaveBeenCalledWith('banned:u2');
    expect(r.workSlugs).toEqual(['neon']);
  });

  it('409s when the account is not banned and is admin only', async () => {
    const none = make();
    none.tx.sanction.updateMany.mockResolvedValue({ count: 0 });
    await expect(applyUnban(none.tx as never, none.redis as never, 'u1', 'u2', null)).rejects.toThrow(ConflictException);
    const m = make({ actorRole: 'maintainer' });
    await expect(applyUnban(m.tx as never, m.redis as never, 'u1', 'u2', null)).rejects.toThrow(ForbiddenException);
  });
});
