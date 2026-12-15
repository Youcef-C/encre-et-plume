import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MAX_FUNDING_GOALS } from '@encre-et-plume/shared';
import { GoalsService } from './goals.service';
import { currentMonthlyCents, goalDto } from './goals';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const WORK = { slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-owner' } };
const row = (id: string, order: number, extra: Record<string, unknown> = {}) => ({ id, workId: 'work-1', accountId: null, title: `Objectif ${id}`, description: '', targetCents: 30000, order, ...extra });

function makeDeps() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    fundingGoal: { update: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    work: { findFirst: jest.fn().mockResolvedValue(WORK) },
    account: { findFirst: jest.fn().mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau' }) },
    fundingGoal: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    subscription: { groupBy: jest.fn().mockResolvedValue([]) },
    supportTier: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const blocks = { hiddenContent: jest.fn().mockResolvedValue(null) };
  const redis = { del: jest.fn().mockResolvedValue(1) };
  return { tx, prisma, ageGate, blocks, redis, service: new GoalsService(prisma as never, ageGate as never, blocks as never, redis as never) };
}
const INPUT = { title: 'Impression papier', description: 'Un premier tirage', targetCents: 30000 };

describe('currentMonthlyCents / goalDto', () => {
  it('sums active subscriptions by tier price (a retired tier still counts) and clamps the percentage', async () => {
    const { prisma } = makeDeps();
    prisma.subscription.groupBy.mockResolvedValue([{ tierId: 'a', _count: { _all: 2 } }, { tierId: 'b', _count: { _all: 1 } }]);
    prisma.supportTier.findMany.mockResolvedValue([{ id: 'a', priceCents: 300 }, { id: 'b', priceCents: 1200 }]);
    expect(await currentMonthlyCents(prisma as never, 'project', 'work-1')).toBe(1800);
    expect(prisma.subscription.groupBy.mock.calls[0][0].where).toEqual({ scope: 'project', scopeId: 'work-1', status: 'active', currentPeriodEnd: { gt: expect.any(Date) } }); // isRecurring
    expect(goalDto({ id: 'g', title: 't', description: '', targetCents: 3600 }, 1800).pct).toBe(50);
    expect(goalDto({ id: 'g', title: 't', description: '', targetCents: 1000 }, 1800).pct).toBe(100);
  });
  it('is 0 with no subscriber, without a tier lookup', async () => {
    const { prisma } = makeDeps();
    expect(await currentMonthlyCents(prisma as never, 'profile', 'acc')).toBe(0);
    expect(prisma.supportTier.findMany).not.toHaveBeenCalled();
  });
});

describe('GoalsService.list', () => {
  it('serves ordered goals with live progress; canEdit only for the owner', async () => {
    const { service, prisma } = makeDeps();
    prisma.fundingGoal.findMany.mockResolvedValue([row('g1', 0)]);
    prisma.subscription.groupBy.mockResolvedValue([{ tierId: 'a', _count: { _all: 3 } }]);
    prisma.supportTier.findMany.mockResolvedValue([{ id: 'a', priceCents: 1000 }]);
    const res = await service.list('acc-owner', 'project', 'work-1');
    expect(prisma.fundingGoal.findMany.mock.calls[0][0].where).toEqual({ workId: 'work-1' });
    expect(res.canEdit).toBe(true);
    expect(res.goals).toEqual([{ id: 'g1', title: 'Objectif g1', description: '', currentCents: 3000, targetCents: 30000, pct: 10 }]);
    expect((await service.list('autre', 'project', 'work-1')).canEdit).toBe(false);
    expect((await service.list(undefined, 'project', 'work-1')).canEdit).toBe(false);
  });
  it('profile scope reads the account goals', async () => {
    const { service, prisma } = makeDeps();
    await service.list(undefined, 'profile', 'acc-1');
    expect(prisma.fundingGoal.findMany.mock.calls[0][0].where).toEqual({ accountId: 'acc-1' });
  });
  it('visibility gates: an unpublished work and an erased account answer 404; 18+ goes through the age gate; a block is a 404', async () => {
    const { service, prisma, ageGate, blocks } = makeDeps();
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(service.list(undefined, 'project', 'x')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.work.findFirst.mock.calls[0][0].where).toMatchObject(PUBLIC_CONTENT); // AD-4: never a revoked work
    prisma.account.findFirst.mockResolvedValue(null);
    await expect(service.list(undefined, 'profile', 'x')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.account.findFirst.mock.calls[0][0].where).toMatchObject({ deletedAt: null });
    prisma.work.findFirst.mockResolvedValue({ ...WORK, audienceRating: '18+' });
    await service.list('viewer', 'project', 'work-1', true);
    expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith('viewer', true);
    blocks.hiddenContent.mockResolvedValue({ workIds: new Set(['work-1']), accountIds: new Set() });
    await expect(service.list('viewer', 'project', 'work-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('GoalsService writes', () => {
  it('create: owner only, trims, appends at the end, scope column follows the scope', async () => {
    const { service, prisma, tx, redis } = makeDeps();
    tx.fundingGoal.count.mockResolvedValue(2);
    await service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT, title: '  Impression  ' });
    expect(tx.$queryRaw).toHaveBeenCalled(); // the scope row lock
    expect(redis.del).toHaveBeenCalledWith('work:lames-de-brume');
    expect(tx.fundingGoal.create).toHaveBeenCalledWith({ data: { workId: 'work-1', title: 'Impression', description: 'Un premier tirage', targetCents: 30000, order: 2 } });
    await service.create('acc-1', { scope: 'profile', scopeId: 'acc-1', ...INPUT });
    expect(tx.fundingGoal.create.mock.calls[1][0].data).toMatchObject({ accountId: 'acc-1' });
    await expect(service.create('intrus', { scope: 'project', scopeId: 'work-1', ...INPUT })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT, title: '   ' })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('create: bounded per scope', async () => {
    const { service, tx } = makeDeps();
    tx.fundingGoal.count.mockResolvedValue(MAX_FUNDING_GOALS);
    await expect(service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.fundingGoal.create).not.toHaveBeenCalled();
  });
  it('update: owner only; edits fields; order renumbers the scope', async () => {
    const { service, prisma, tx } = makeDeps();
    prisma.fundingGoal.findFirst.mockResolvedValue(row('g2', 1));
    tx.fundingGoal.findMany.mockResolvedValue([{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }]);
    await service.update('acc-owner', 'g2', { title: ' Nouveau ', targetCents: 50000, order: 0 });
    // A new target is a new milestone: it is announced again once reached.
    expect(tx.fundingGoal.update).toHaveBeenCalledWith({ where: { id: 'g2' }, data: { title: 'Nouveau', targetCents: 50000, reachedAt: null } });
    expect(tx.fundingGoal.update).toHaveBeenCalledWith({ where: { id: 'g2' }, data: { order: 0 } });
    expect(tx.fundingGoal.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { order: 1 } });
    await expect(service.update('intrus', 'g2', { title: 'x' })).rejects.toBeInstanceOf(ForbiddenException);
    prisma.fundingGoal.findFirst.mockResolvedValue(null);
    await expect(service.update('acc-owner', 'nope', {})).rejects.toBeInstanceOf(NotFoundException);
  });
  it('delete: owner only; the goal row is removed', async () => {
    const { service, prisma, redis } = makeDeps();
    prisma.fundingGoal.findFirst.mockResolvedValue(row('g1', 0));
    await expect(service.remove('intrus', 'g1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.fundingGoal.delete).not.toHaveBeenCalled();
    await service.remove('acc-owner', 'g1');
    expect(prisma.fundingGoal.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
    expect(redis.del).toHaveBeenCalledWith('work:lames-de-brume');
  });
  it('a goal on a work that is no longer public answers 404, even for its owner', async () => {
    const { service, prisma } = makeDeps();
    prisma.fundingGoal.findFirst.mockResolvedValue(row('g1', 0));
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(service.remove('acc-owner', 'g1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
