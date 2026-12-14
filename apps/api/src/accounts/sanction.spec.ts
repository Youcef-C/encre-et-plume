import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { applyLiftTemporary, applyTemporary, reconcileSuspensionFlags, syncSuspensionFlag } from './sanction';

const target = (over: Record<string, unknown> = {}) => ({ id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya', deletedAt: null, bannedAt: null, ...over });

function make(over: { actorRole?: string; target?: unknown; running?: boolean } = {}) {
  const tx = {
    account: { findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'u1' ? { role: over.actorRole ?? 'maintainer' } : over.target === undefined ? target() : over.target)) },
    sanction: {
      create: jest.fn().mockResolvedValue({ id: 's1' }),
      findFirst: jest.fn().mockResolvedValue(over.running ? { id: 'old' } : null),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    appeal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const redis = { setOrThrow: jest.fn().mockResolvedValue(undefined), delOrThrow: jest.fn().mockResolvedValue(undefined), scanKeys: jest.fn() };
  const run = (input: Record<string, unknown>, userId = 'u2') => applyTemporary(tx as never, redis as never, 'u1', userId, { type: 'suspension', reason: 'Spam', durationHours: 24, ...input } as never);
  return { tx, redis, run };
}

describe('applyTemporary', () => {
  it('a suspension records the sanction with its end date and writes the flag with a TTL, last', async () => {
    const { tx, redis, run } = make();
    const r = await run({ durationHours: 168 });
    const data = tx.sanction.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ userId: 'u2', type: 'suspension', reason: 'Spam', actorId: 'u1' });
    expect(data.endsAt.getTime() - Date.now()).toBeGreaterThan(167 * 3_600_000);
    expect(redis.setOrThrow).toHaveBeenCalledWith('suspended:u2', String(data.endsAt.getTime()), expect.any(Number));
    expect(redis.setOrThrow.mock.invocationCallOrder[0]).toBeGreaterThan(tx.sanction.create.mock.invocationCallOrder[0]);
    expect(r).toMatchObject({ sanctionId: 's1', type: 'suspension', email: 'a@b.fr' });
  });

  it('a warning has no end date and no flag', async () => {
    const { tx, redis, run } = make();
    await run({ type: 'warning', durationHours: undefined });
    expect(tx.sanction.create.mock.calls[0][0].data.endsAt).toBeNull();
    expect(redis.setOrThrow).not.toHaveBeenCalled();
  });

  it('a suspension needs one of the three durations', async () => {
    const { run } = make();
    await expect(run({ durationHours: undefined })).rejects.toThrow(BadRequestException);
    await expect(run({ durationHours: 5 })).rejects.toThrow(BadRequestException);
  });

  it('refuses a second running suspension, a ban target, yourself and a non-staff actor', async () => {
    await expect(make({ running: true }).run({})).rejects.toThrow(ConflictException);
    await expect(make({ target: target({ bannedAt: new Date() }) }).run({})).rejects.toThrow(ConflictException);
    await expect(make().run({}, 'u1')).rejects.toThrow('vous concerne');
    await expect(make({ actorRole: 'utilisateur' }).run({})).rejects.toThrow(ForbiddenException);
    await expect(make({ actorRole: 'admin' }).run({}, 'u1')).rejects.toThrow('vous concerne'); // an admin neither
  });

  it('a maintainer sanctions members only; nobody suspends an admin', async () => {
    await expect(make({ target: target({ role: 'maintainer' }) }).run({ type: 'warning' })).rejects.toThrow(ForbiddenException);
    await expect(make({ target: target({ role: 'admin' }) }).run({ type: 'warning' })).rejects.toThrow(ForbiddenException);
    await expect(make({ actorRole: 'admin', target: target({ role: 'admin' }) }).run({})).rejects.toThrow('suspendu');
    await expect(make({ actorRole: 'admin', target: target({ role: 'maintainer' }) }).run({})).resolves.toBeDefined();
  });
});

describe('applyLiftTemporary', () => {
  it('closes the row (never deletes), closes a pending appeal as lifted, clears the suspension flag last', async () => {
    const { tx, redis } = make();
    tx.sanction.findUnique.mockResolvedValue({ id: 's1', type: 'suspension', user: { id: 'u2', role: 'utilisateur', email: 'a@b.fr', displayName: 'Aya' } });
    await applyLiftTemporary(tx as never, redis as never, 'u1', 's1', 'Erreur');
    expect(tx.sanction.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ id: 's1', liftedAt: null }), data: { liftedById: 'u1', liftedAt: expect.any(Date), liftReason: 'Erreur' } });
    expect(tx.appeal.updateMany).toHaveBeenCalledWith({ where: { sanctionId: 's1', status: 'pending' }, data: expect.objectContaining({ status: 'lifted', decisionNote: 'Erreur', decidedById: 'u1' }) });
    expect(redis.delOrThrow).toHaveBeenCalledWith('suspended:u2');
  });
  it('refuses lifting your own sanction, and a maintainer lifting one on a staff account', async () => {
    const a = make();
    a.tx.sanction.findUnique.mockResolvedValue({ id: 's1', type: 'warning', user: { id: 'u1', role: 'utilisateur', email: 'x', displayName: 'x' } });
    await expect(applyLiftTemporary(a.tx as never, a.redis as never, 'u1', 's1', 'x')).rejects.toThrow('vous concerne');
    const b = make();
    b.tx.sanction.findUnique.mockResolvedValue({ id: 's1', type: 'warning', user: { id: 'u2', role: 'maintainer', email: 'x', displayName: 'x' } });
    await expect(applyLiftTemporary(b.tx as never, b.redis as never, 'u1', 's1', 'x')).rejects.toThrow("compte de l'équipe");
    expect(b.tx.sanction.updateMany).not.toHaveBeenCalled();
  });
  it('refuses a ban here and a sanction that is no longer active', async () => {
    const a = make();
    a.tx.sanction.findUnique.mockResolvedValue({ id: 's1', type: 'ban', user: { id: 'u2', role: 'utilisateur' } });
    await expect(applyLiftTemporary(a.tx as never, a.redis as never, 'u1', 's1', 'x')).rejects.toThrow(BadRequestException);
    const b = make();
    b.tx.sanction.findUnique.mockResolvedValue({ id: 's1', type: 'warning', user: { id: 'u2', role: 'utilisateur' } });
    b.tx.sanction.updateMany.mockResolvedValue({ count: 0 });
    await expect(applyLiftTemporary(b.tx as never, b.redis as never, 'u1', 's1', 'x')).rejects.toThrow(ConflictException);
  });
});

describe('suspension flag reconciliation', () => {
  it('sync re-sets the flag from the database, or clears it', async () => {
    const { redis } = make();
    const prisma = { sanction: { findFirst: jest.fn().mockResolvedValueOnce({ endsAt: new Date(Date.now() + 60_000) }).mockResolvedValueOnce(null) } };
    await syncSuspensionFlag(prisma as never, redis as never, 'u2');
    expect(redis.setOrThrow).toHaveBeenCalledWith('suspended:u2', expect.any(String), expect.any(Number));
    await syncSuspensionFlag(prisma as never, redis as never, 'u2');
    expect(redis.delOrThrow).toHaveBeenCalledWith('suspended:u2');
  });
  it('a suspension committed since the scan keeps its flag (re-read before the orphan is dropped)', async () => {
    const { redis } = make();
    redis.scanKeys.mockResolvedValue(['suspended:22222222-2222-4222-8222-222222222222']);
    const prisma = { sanction: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ endsAt: new Date(Date.now() + 60_000) }) } };
    expect(await reconcileSuspensionFlags(prisma as never, redis as never)).toBe(0);
    expect(redis.delOrThrow).not.toHaveBeenCalled();
    expect(redis.setOrThrow).toHaveBeenCalled();
  });
  it('the sweep flags running suspensions and drops orphans', async () => {
    const { redis } = make();
    redis.scanKeys.mockResolvedValue(['suspended:22222222-2222-4222-8222-222222222222', 'suspended:33333333-3333-4333-8333-333333333333']);
    const prisma = { sanction: { findMany: jest.fn().mockResolvedValue([{ id: 's', userId: '33333333-3333-4333-8333-333333333333', endsAt: new Date(Date.now() + 60_000) }]), findFirst: jest.fn().mockResolvedValue(null) } };
    expect(await reconcileSuspensionFlags(prisma as never, redis as never)).toBe(1);
    expect(redis.setOrThrow).toHaveBeenCalledWith('suspended:33333333-3333-4333-8333-333333333333', expect.any(String), expect.any(Number));
    expect(redis.delOrThrow).toHaveBeenCalledWith('suspended:22222222-2222-4222-8222-222222222222');
  });
});
