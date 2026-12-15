import { ForbiddenException } from '@nestjs/common';
import { SubscribersService } from './subscribers.service';

const DAY = 24 * 3600 * 1000;
const TIERS = [
  { id: 't-lecture', name: 'Lecture', priceCents: 300, order: 0, deletedAt: null },
  { id: 't-appr', name: 'Apprentissage', priceCents: 600, order: 1, deletedAt: null },
  { id: 't-mecene', name: 'Mécène', priceCents: 1200, order: 2, deletedAt: null },
  { id: 't-atelier', name: 'Atelier', priceCents: 2500, order: 3, deletedAt: null },
];

const row = (over: Record<string, unknown> = {}) => ({
  id: 'sub-1',
  supporterId: 'acc-sasha',
  tierId: 't-atelier',
  status: 'active',
  startedAt: new Date(Date.now() - 400 * DAY),
  currentPeriodEnd: new Date(Date.now() + 10 * DAY),
  tier: { id: 't-atelier', name: 'Atelier', priceCents: 2500 },
  supporter: { id: 'acc-sasha', displayName: 'Sasha N.', profileSlug: 'sasha-n', avatar: null, deletedAt: null },
  ...over,
});

function makeDeps() {
  const prisma = {
    work: { findUnique: jest.fn().mockResolvedValue({ project: { ownerId: 'acc-owner' } }) },
    supportTier: { findMany: jest.fn().mockResolvedValue(TIERS) },
    subscription: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
  };
  const blocks = { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set<string>()) };
  return { prisma, blocks, service: new SubscribersService(prisma as never, blocks as never) };
}

/** The roster's population: a paid period still running, or a renewal the provider is retrying. */
const ACCESS = { OR: [{ status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } }, { status: 'active', currentPeriodEnd: { gt: expect.any(Date) } }] };
const BASE = { scope: 'project', scopeId: 'work-1', OR: [ACCESS, { status: 'past_due' }] };

describe('SubscribersService (MR-4 roster « Abonnements du projet »)', () => {
  describe('authorization: the scope owner only', () => {
    it('a project\'s roster is its owner\'s; anyone else (or an unknown work) gets 403, nothing is read', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.roster('acc-other', { scope: 'project', id: 'work-1' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.metrics('acc-other', 'project', 'work-1')).rejects.toBeInstanceOf(ForbiddenException);
      prisma.work.findUnique.mockResolvedValue(null);
      await expect(service.roster('acc-owner', { scope: 'project', id: 'work-1' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.subscription.findMany).not.toHaveBeenCalled();
      expect(prisma.subscription.count).not.toHaveBeenCalled();
    });

    it('a profile\'s roster is that account\'s', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.roster('acc-other', { scope: 'profile', id: 'acc-yuki' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.roster('acc-yuki', { scope: 'profile', id: 'acc-yuki' })).resolves.toBeDefined();
      expect(prisma.work.findUnique).not.toHaveBeenCalled();
    });
  });

  it('rows sorted by contribution (€ / mois) then seniority, with supporter, tier, since, amount and the flags', async () => {
    const { service, prisma } = makeDeps();
    prisma.subscription.findMany.mockResolvedValue([
      row(),
      row({ id: 'sub-2', supporterId: 'acc-theo', tierId: 't-mecene', startedAt: new Date(Date.now() - 2 * 3600 * 1000), tier: { id: 't-mecene', name: 'Mécène', priceCents: 1200 }, supporter: { id: 'acc-theo', displayName: 'Théo Lambert', profileSlug: 'theo', avatar: 'a.png', deletedAt: null } }),
      row({ id: 'sub-3', supporterId: 'acc-cam', tierId: 't-appr', status: 'past_due', tier: { id: 't-appr', name: 'Apprentissage', priceCents: 600 }, supporter: { id: 'acc-cam', displayName: 'Camille D.', profileSlug: 'cam', avatar: null, deletedAt: null } }),
      row({ id: 'sub-4', supporterId: 'acc-lea', tierId: 't-lecture', status: 'cancelled', tier: { id: 't-lecture', name: 'Lecture', priceCents: 300 }, supporter: { id: 'acc-lea', displayName: 'Léa B.', profileSlug: 'lea', avatar: null, deletedAt: null } }),
    ]);

    const res = await service.roster('acc-owner', { scope: 'project', id: 'work-1' });

    expect(prisma.subscription.findMany).toHaveBeenCalledWith({
      where: BASE,
      orderBy: [{ tier: { priceCents: 'desc' } }, { startedAt: 'asc' }, { id: 'asc' }],
      take: 30,
      skip: 0,
      include: {
        tier: { select: { id: true, name: true, priceCents: true } },
        supporter: { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } },
      },
    });
    expect(res.items).toEqual([
      { id: 'sub-1', supporter: { id: 'acc-sasha', displayName: 'Sasha N.', slug: 'sasha-n', avatar: null }, tierName: 'Atelier', patron: true, since: expect.any(String), monthlyCents: 2500, isNew: false, atRisk: false },
      expect.objectContaining({ id: 'sub-2', tierName: 'Mécène', patron: true, isNew: true, atRisk: false }),
      // The flag, never the reason (a refused card, a cancel): data minimisation.
      expect.objectContaining({ id: 'sub-3', patron: false, atRisk: true }),
      expect.objectContaining({ id: 'sub-4', atRisk: true }),
    ]);
    expect(JSON.stringify(res)).not.toMatch(/payment_failed|cancelling|past_due/);
  });

  it('the four segments: where clauses for the chosen one, and every segment counted for the chips', async () => {
    const { service, prisma } = makeDeps();
    prisma.subscription.count
      .mockResolvedValueOnce(87)
      .mockResolvedValueOnce(9)
      .mockResolvedValueOnce(20)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(84)
      .mockResolvedValueOnce(86);
    const res = await service.roster('acc-owner', { scope: 'project', id: 'work-1', filter: 'patrons' });
    expect(res.counts).toEqual({ all: 87, new: 9, patrons: 20, at_risk: 4 });
    // The headline, both predicates labelled: the subscriptions that renew, and those whose access still runs.
    expect(res.totals).toEqual({ recurring: 84, withAccess: 86 });

    const wheres = prisma.subscription.count.mock.calls.map((c) => c[0].where);
    expect(wheres[0]).toEqual(BASE);
    expect(wheres[1]).toEqual({ ...BASE, startedAt: { gte: expect.any(Date) } });
    // « Mécènes »: the tier named Mécène and every tier priced at or above it.
    expect(wheres[2]).toEqual({ ...BASE, tierId: { in: ['t-mecene', 't-atelier'] } });
    // « À risque »: the last payment failed, or the supporter cancelled while access still runs.
    expect(wheres[3]).toEqual({
      scope: 'project',
      scopeId: 'work-1',
      OR: [{ status: 'past_due' }, { status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } }],
    });
    expect(wheres[4]).toEqual({ scope: 'project', scopeId: 'work-1', status: 'active', currentPeriodEnd: { gt: expect.any(Date) } });
    expect(wheres[5]).toEqual({ scope: 'project', scopeId: 'work-1', ...ACCESS });
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: wheres[2] }));
    // « Nouveaux »: the last 30 days.
    expect(Date.now() - (wheres[1].startedAt.gte as Date).getTime()).toBeGreaterThanOrEqual(30 * DAY - 1000);
  });

  it('« Mécènes » without a tier named Mécène: the highest tier; soft-deleted tiers still count by price', async () => {
    const { service, prisma } = makeDeps();
    prisma.supportTier.findMany.mockResolvedValue([
      { id: 't-a', name: 'Soutien', priceCents: 300, order: 0, deletedAt: null },
      { id: 't-b', name: 'Atelier', priceCents: 800, order: 1, deletedAt: null },
      { id: 't-old', name: 'Ancien', priceCents: 1000, order: 2, deletedAt: new Date() },
    ]);
    await service.roster('acc-owner', { scope: 'project', id: 'work-1', filter: 'patrons' });
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...BASE, tierId: { in: ['t-b', 't-old'] } } }));
  });

  it('a deleted account or a supporter hidden from the owner (MC-10) shows as « Anonyme » (null), no way to message them', async () => {
    const { service, prisma, blocks } = makeDeps();
    blocks.hiddenAuthorIds.mockResolvedValue(new Set(['acc-theo']));
    prisma.subscription.findMany.mockResolvedValue([
      row({ supporter: { id: 'acc-sasha', displayName: 'Compte supprimé', profileSlug: 'x', avatar: null, deletedAt: new Date() } }),
      row({ id: 'sub-2', supporterId: 'acc-theo', supporter: { id: 'acc-theo', displayName: 'Théo', profileSlug: 'theo', avatar: null, deletedAt: null } }),
    ]);
    const res = await service.roster('acc-owner', { scope: 'project', id: 'work-1' });
    expect(res.items.map((i) => i.supporter)).toEqual([null, null]);
    expect(blocks.hiddenAuthorIds).toHaveBeenCalledWith('acc-owner');
  });

  it('paginates: a full page hands the next offset', async () => {
    const { service, prisma } = makeDeps();
    prisma.subscription.findMany.mockResolvedValue(Array.from({ length: 30 }, (_, i) => row({ id: `sub-${i}` })));
    const res = await service.roster('acc-owner', { scope: 'project', id: 'work-1', cursor: '30' });
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 30, take: 30 }));
    expect(res.nextCursor).toBe('60');
  });

  describe('metrics: per-tier distribution and retention over the last 30 days', () => {
    it('counts per tier in the tier order (a soft-deleted tier only while someone still holds it) and the total', async () => {
      const { service, prisma } = makeDeps();
      prisma.supportTier.findMany.mockResolvedValue([...TIERS, { id: 't-old', name: 'Ancien', priceCents: 900, order: 4, deletedAt: new Date() }, { id: 't-gone', name: 'Vide', priceCents: 100, order: 5, deletedAt: new Date() }]);
      prisma.subscription.groupBy.mockResolvedValue([
        { tierId: 't-lecture', _count: { _all: 41 } },
        { tierId: 't-mecene', _count: { _all: 15 } },
        { tierId: 't-old', _count: { _all: 2 } },
      ]);
      const m = await service.metrics('acc-owner', 'project', 'work-1');
      expect(prisma.subscription.groupBy).toHaveBeenCalledWith({ by: ['tierId'], where: BASE, _count: { _all: true } });
      expect(m.tiers).toEqual([
        { id: 't-lecture', name: 'Lecture', priceCents: 300, count: 41 },
        { id: 't-appr', name: 'Apprentissage', priceCents: 600, count: 0 },
        { id: 't-mecene', name: 'Mécène', priceCents: 1200, count: 15 },
        { id: 't-atelier', name: 'Atelier', priceCents: 2500, count: 0 },
        { id: 't-old', name: 'Ancien', priceCents: 900, count: 2 },
      ]);
      expect(m.total).toBe(58);
      expect(m.periodDays).toBe(30);
    });

    it('churn = share of the subscriptions running 30 days ago whose access has ended since; retention is the rest', async () => {
      const { service, prisma } = makeDeps();
      prisma.subscription.count.mockResolvedValueOnce(87).mockResolvedValueOnce(3);
      const m = await service.metrics('acc-owner', 'project', 'work-1');
      expect(m.churnRate).toBe(3.4);
      expect(m.retentionRate).toBe(96.6);
      const [base, churned] = prisma.subscription.count.mock.calls.map((c) => c[0].where);
      expect(base).toEqual({ scope: 'project', scopeId: 'work-1', status: { not: 'pending' }, startedAt: { lte: expect.any(Date) }, currentPeriodEnd: { gt: expect.any(Date) } });
      expect(churned).toEqual({ ...base, currentPeriodEnd: { gt: expect.any(Date), lte: expect.any(Date) } });
    });

    it('nobody to measure yet: no rates (never a made-up 100 %)', async () => {
      const { service } = makeDeps();
      const m = await service.metrics('acc-owner', 'project', 'work-1');
      expect(m).toMatchObject({ total: 0, retentionRate: null, churnRate: null });
    });
  });
});
