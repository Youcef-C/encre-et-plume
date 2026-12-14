import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MAX_SUPPORT_TIERS } from '@encre-et-plume/shared';
import { TiersService } from './tiers.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const WORK = { slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-owner' } };

function tierRow(id: string, order: number, extra: Record<string, unknown> = {}) {
  return { id, scope: 'project', scopeId: 'work-1', name: `Palier ${id}`, priceCents: 300, perks: ['Accès anticipé'], popular: false, order, createdAt: new Date(order), ...extra };
}

function makeDeps() {
  const tx = {
    supportTier: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    work: { findFirst: jest.fn().mockResolvedValue(WORK) },
    account: { findFirst: jest.fn().mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau' }) },
    supportTier: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({}),
    },
    subscription: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const blocks = { hiddenContent: jest.fn().mockResolvedValue(null) };
  return { tx, prisma, ageGate, blocks, service: new TiersService(prisma as never, ageGate as never, blocks as never) };
}

const INPUT = { name: 'Mécène', priceCents: 1200, perks: ['Nom au générique'], popular: false };

describe('TiersService', () => {
  describe('list (GET /support/tiers — public)', () => {
    it('returns ordered live tiers with their active subscriber count', async () => {
      const { prisma, service } = makeDeps();
      prisma.supportTier.findMany.mockResolvedValue([tierRow('t1', 0), tierRow('t2', 1, { popular: true })]);
      prisma.subscription.groupBy.mockResolvedValue([{ tierId: 't2', _count: { _all: 15 } }]);

      const res = await service.list(undefined, 'project', 'work-1');

      expect(prisma.supportTier.findMany).toHaveBeenCalledWith({
        where: { scope: 'project', scopeId: 'work-1', deletedAt: null },
        orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
      });
      expect(prisma.subscription.groupBy).toHaveBeenCalledWith({
        by: ['tierId'],
        where: { tierId: { in: ['t1', 't2'] }, status: 'active', currentPeriodEnd: { gt: expect.any(Date) } }, // isRecurring: a cancel stops counting
        _count: { _all: true },
      });
      expect(res).toEqual({
        scope: 'project',
        scopeId: 'work-1',
        canEdit: false,
        mySubscription: null,
        acceptsDonations: true,
        tiers: [
          { id: 't1', name: 'Palier t1', priceCents: 300, perks: ['Accès anticipé'], popular: false, order: 0, subscriberCount: 0 },
          { id: 't2', name: 'Palier t2', priceCents: 300, perks: ['Accès anticipé'], popular: true, order: 1, subscriberCount: 15 },
        ],
      });
    });

    it('canEdit for the scope owner; the viewer\'s own subscription, a held one (MR-4: renewing, failing, or cancelled while it runs) preferred over pending', async () => {
      const { prisma, service } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([
        { id: 's-p', tierId: 't1', status: 'pending', currentPeriodEnd: null },
        { id: 's-a', tierId: 't2', status: 'cancelled', currentPeriodEnd: new Date(Date.now() + 86_400_000) },
      ]);
      const owner = await service.list('acc-owner', 'project', 'work-1');
      expect(owner.canEdit).toBe(true);
      const fan = await service.list('acc-fan', 'project', 'work-1');
      expect(fan.canEdit).toBe(false);
      expect(fan.mySubscription).toEqual({ id: 's-a', tierId: 't2', status: 'cancelled', access: true });
      expect(prisma.subscription.findMany).toHaveBeenCalledWith({
        where: {
          supporterId: 'acc-fan',
          scope: 'project',
          scopeId: 'work-1',
          OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } }],
        },
        select: { id: true, tierId: true, status: true, currentPeriodEnd: true },
      });
    });

    it('a profile scope is owned by that account', async () => {
      const { service } = makeDeps();
      const res = await service.list('acc-yuki', 'profile', 'acc-yuki');
      expect(res.canEdit).toBe(true);
    });

    it('visibility gates: published works only, the 18+ age gate, a blocked pair gets the same 404', async () => {
      const { prisma, service, ageGate, blocks } = makeDeps();
      await service.list('acc-fan', 'project', 'work-1');
      expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'work-1', ...PUBLIC_CONTENT } }));
      expect(ageGate.assertMayView18Plus).not.toHaveBeenCalled();

      prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, audienceRating: '18+' });
      await service.list(undefined, 'project', 'work-1', true);
      expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith(undefined, true);

      blocks.hiddenContent.mockResolvedValueOnce({ accountIds: new Set(['acc-yuki']), workIds: new Set(), workSlugs: new Set(), illustrationIds: new Set() });
      await expect(service.list('acc-fan', 'profile', 'acc-yuki')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('404 for an unknown scope; a work without a project has no owner (read-only)', async () => {
      const { prisma, service } = makeDeps();
      prisma.work.findFirst.mockResolvedValueOnce(null);
      await expect(service.list(undefined, 'project', 'nope')).rejects.toBeInstanceOf(NotFoundException);
      prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, project: null });
      const ownerless = await service.list('acc-owner', 'project', 'work-1');
      expect(ownerless.canEdit).toBe(false);
      expect(ownerless.acceptsDonations).toBe(false); // MR-3: nobody to receive a « Soutien libre »
    });
  });

  describe('owner-only CRUD', () => {
    it('create: 403 for anyone but the scope owner', async () => {
      const { service, tx } = makeDeps();
      await expect(service.create('acc-fan', { scope: 'project', scopeId: 'work-1', ...INPUT })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(tx.supportTier.create).not.toHaveBeenCalled();
    });

    it('create: appends at the end, trims the perks, returns the refreshed list', async () => {
      const { service, tx, prisma } = makeDeps();
      prisma.supportTier.count.mockResolvedValue(2);
      const res = await service.create('acc-owner', {
        scope: 'project',
        scopeId: 'work-1',
        ...INPUT,
        name: '  Mécène ',
        perks: [' Nom au générique ', '', '  '],
      });
      expect(tx.supportTier.create).toHaveBeenCalledWith({
        data: { scope: 'project', scopeId: 'work-1', name: 'Mécène', priceCents: 1200, perks: ['Nom au générique'], popular: false, order: 2 },
      });
      expect(res.canEdit).toBe(true);
    });

    it('create: a popular tier takes the badge from the others (one POPULAIRE per scope)', async () => {
      const { service, tx } = makeDeps();
      await service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT, popular: true });
      expect(tx.supportTier.updateMany).toHaveBeenCalledWith({
        where: { scope: 'project', scopeId: 'work-1', deletedAt: null, popular: true },
        data: { popular: false },
      });
    });

    it(`create: refuses past ${MAX_SUPPORT_TIERS} tiers and a blank name`, async () => {
      const { service, prisma } = makeDeps();
      prisma.supportTier.count.mockResolvedValue(MAX_SUPPORT_TIERS);
      await expect(service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      prisma.supportTier.count.mockResolvedValue(0);
      await expect(
        service.create('acc-owner', { scope: 'project', scopeId: 'work-1', ...INPUT, name: '   ' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('update: 404 for a deleted/unknown tier, 403 for a non-owner', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.update('acc-owner', 't9', { name: 'X' })).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.supportTier.findFirst).toHaveBeenCalledWith({ where: { id: 't9', deletedAt: null } });
      prisma.supportTier.findFirst.mockResolvedValue(tierRow('t1', 0));
      await expect(service.update('acc-fan', 't1', { name: 'X' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('update: edits the fields; `order` moves the tier and renumbers the scope', async () => {
      const { service, prisma, tx } = makeDeps();
      prisma.supportTier.findFirst.mockResolvedValue(tierRow('t3', 2));
      tx.supportTier.findMany.mockResolvedValue([{ id: 't1' }, { id: 't2' }, { id: 't3' }]);

      await service.update('acc-owner', 't3', { name: 'Atelier', priceCents: 2500, order: 0 });

      expect(tx.supportTier.update).toHaveBeenCalledWith({ where: { id: 't3' }, data: { name: 'Atelier', priceCents: 2500 } });
      // t3 to the front: t3=0, t1=1, t2=2
      expect(tx.supportTier.update).toHaveBeenCalledWith({ where: { id: 't3' }, data: { order: 0 } });
      expect(tx.supportTier.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { order: 1 } });
      expect(tx.supportTier.update).toHaveBeenCalledWith({ where: { id: 't2' }, data: { order: 2 } });
    });

    it('remove: soft-deletes (subscribers and earnings keep the tier they paid for)', async () => {
      const { service, prisma } = makeDeps();
      prisma.supportTier.findFirst.mockResolvedValue(tierRow('t1', 0));
      await service.remove('acc-owner', 't1');
      expect(prisma.supportTier.update).toHaveBeenCalledWith({
        where: { id: 't1' },
        data: { deletedAt: expect.any(Date), popular: false },
      });
    });
  });
});
