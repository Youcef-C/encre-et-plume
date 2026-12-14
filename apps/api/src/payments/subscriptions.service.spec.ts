import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const TIER = { id: 'tier-1', scope: 'project', scopeId: 'work-1', name: 'Mécène', priceCents: 1200 };
const DTO = { scope: 'project' as const, scopeId: 'work-1', tierId: 'tier-1' };
const SUB_ROW = {
  id: 'sub-1',
  scope: 'project',
  scopeId: 'work-1',
  tierId: 'tier-1',
  status: 'pending',
  checkoutRef: null as string | null,
  startedAt: null,
  currentPeriodEnd: null,
};
const WORK = { slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-owner' } };

function makeDeps(simulated = true) {
  const prisma = {
    supportTier: { findFirst: jest.fn().mockResolvedValue(TIER) },
    work: {
      findFirst: jest.fn().mockResolvedValue(WORK),
      findMany: jest.fn().mockResolvedValue([{ id: 'work-1', title: 'Lames de Brume', slug: 'lames-de-brume' }]),
    },
    account: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    subscription: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(SUB_ROW),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const provider = {
    simulated,
    createSubscriptionCheckout: jest
      .fn()
      .mockResolvedValue({ url: 'http://localhost:3000/soutenir/paiement-simule?session=cs_new', sessionId: 'cs_new' }),
    expireCheckout: jest.fn().mockResolvedValue(undefined),
    signEvent: jest.fn().mockReturnValue('t=1,v1=sig'),
    cancelSubscription: jest.fn().mockResolvedValue(undefined),
    resumeSubscription: jest.fn().mockResolvedValue(undefined),
    changeSubscriptionTier: jest.fn().mockResolvedValue(undefined),
  };
  const events = { ingest: jest.fn().mockResolvedValue(undefined) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const blocks = { hiddenContent: jest.fn().mockResolvedValue(null) };
  const service = new SubscriptionsService(prisma as never, provider as never, events as never, ageGate as never, blocks as never);
  return { prisma, provider, events, ageGate, blocks, service };
}

describe('SubscriptionsService', () => {
  const OLD_ORIGIN = process.env['WEB_ORIGIN'];
  beforeAll(() => {
    process.env['WEB_ORIGIN'] = 'http://localhost:3000';
  });
  afterAll(() => {
    process.env['WEB_ORIGIN'] = OLD_ORIGIN;
  });

  describe('create (POST /subscriptions)', () => {
    it('400 when the tier does not belong to the named scope', async () => {
      const { service, prisma } = makeDeps();
      prisma.supportTier.findFirst.mockResolvedValue(null);
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.supportTier.findFirst).toHaveBeenCalledWith({
        where: { id: 'tier-1', scope: 'project', scopeId: 'work-1', deletedAt: null },
      });
    });

    it('visibility gates: only a PUBLISHED work is subscribable; 18+ age gate; a blocked pair gets the same 404', async () => {
      const { service, prisma, ageGate, blocks } = makeDeps();
      prisma.work.findFirst.mockResolvedValueOnce(null); // unpublished or unknown
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'work-1', ...PUBLIC_CONTENT } }));

      prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, audienceRating: '18+' });
      ageGate.assertMayView18Plus.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(service.create('acc-fan', DTO, true)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith('acc-fan', true);

      blocks.hiddenContent.mockResolvedValueOnce({ accountIds: new Set(), workIds: new Set(['work-1']), workSlugs: new Set(), illustrationIds: new Set() });
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });

    it('403 on self-subscription: the scope owner cannot support themselves', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.create('acc-owner', DTO)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });

    it('409 when the supporter already holds an active subscription on this scope (tier change is MR-4)', async () => {
      const { service, prisma } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([{ ...SUB_ROW, status: 'active' }]);
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(ConflictException);
    });

    it('MR-4: a failing (past_due) or cancelled-but-still-running subscription also holds the scope: 409 pointing to « Mes abonnements »', async () => {
      const { service, prisma } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([{ ...SUB_ROW, status: 'past_due' }]);
      await expect(service.create('acc-fan', DTO)).rejects.toThrow(/Mes abonnements/);
      prisma.subscription.findMany.mockResolvedValue([{ ...SUB_ROW, status: 'cancelled' }]);
      await expect(service.create('acc-fan', DTO)).rejects.toThrow('Votre abonnement annulé court encore : reprenez-le dans « Mes abonnements ».');
      expect(prisma.subscription.findMany).toHaveBeenCalledWith({
        where: {
          supporterId: 'acc-fan',
          scope: 'project',
          scopeId: 'work-1',
          OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } }],
        },
      });
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });

    it('MR-4 carry: with the fake (no renewals), a lapsed subscription is ended first, so it never blocks a new one with a 409', async () => {
      const { service, prisma } = makeDeps();
      const order: string[] = [];
      prisma.subscription.updateMany.mockImplementation(async (a: { data: { status?: string } }) => {
        if (a.data.status === 'cancelled') order.push('end lapsed');
        return { count: 1 };
      });
      prisma.subscription.findMany.mockImplementation(async () => (order.push('find held'), []));
      await service.create('acc-fan', DTO);
      expect(order.slice(0, 2)).toEqual(['end lapsed', 'find held']);
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', status: { in: ['active', 'past_due'] }, currentPeriodEnd: { lte: expect.any(Date) } },
        data: { status: 'cancelled', cancelledAt: expect.any(Date) },
      });
    });

    it('…but with a real provider a lapsed row may be a renewal in flight: never ended here (the provider\'s events do it)', async () => {
      const { service, prisma } = makeDeps(false);
      await service.create('acc-fan', DTO);
      expect(prisma.subscription.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'cancelled' }) }));
    });

    it('creates a pending row, opens a checkout tagged with the TIER, records the session, server-built return URLs', async () => {
      const { service, prisma, provider } = makeDeps();
      const res = await service.create('acc-fan', DTO);

      expect(prisma.subscription.create).toHaveBeenCalledWith({
        data: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', tierId: 'tier-1' },
      });
      expect(provider.expireCheckout).not.toHaveBeenCalled(); // nothing open yet
      expect(provider.createSubscriptionCheckout).toHaveBeenCalledWith({
        subscriptionId: 'sub-1',
        tierId: 'tier-1',
        amountCents: 1200,
        label: 'Mécène (Lames de Brume)',
        successUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=ok',
        cancelUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=annule',
      });
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub-1', status: 'pending', checkoutRef: null },
        data: { checkoutRef: 'cs_new', tierId: 'tier-1' },
      });
      expect(res).toEqual({
        subscription: { id: 'sub-1', scope: 'project', scopeId: 'work-1', tierId: 'tier-1', status: 'pending', startedAt: null, currentPeriodEnd: null },
        checkoutUrl: 'http://localhost:3000/soutenir/paiement-simule?session=cs_new',
      });
    });

    it('reusing an abandoned pending row EXPIRES its open checkout before opening the new one', async () => {
      const { service, prisma, provider } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([{ ...SUB_ROW, checkoutRef: 'cs_old' }]);
      const order: string[] = [];
      provider.expireCheckout.mockImplementation(async (id: string) => void order.push(`expire ${id}`));
      provider.createSubscriptionCheckout.mockImplementation(async () => {
        order.push('open');
        return { url: 'u', sessionId: 'cs_new' };
      });

      await service.create('acc-fan', { ...DTO, tierId: 'tier-2' });

      expect(prisma.subscription.create).not.toHaveBeenCalled();
      expect(order).toEqual(['expire cs_old', 'open']);
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub-1', status: 'pending', checkoutRef: 'cs_old' },
        data: { checkoutRef: 'cs_new', tierId: 'tier-2' },
      });
    });

    it('the previous checkout was already PAID: 409, no new payment page', async () => {
      const { service, prisma, provider } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([{ ...SUB_ROW, checkoutRef: 'cs_old' }]);
      provider.expireCheckout.mockRejectedValue(new ConflictException('Un paiement est déjà en cours de confirmation pour ce soutien.'));
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(ConflictException);
      expect(provider.createSubscriptionCheckout).not.toHaveBeenCalled();
    });

    it('two concurrent POSTs: the one that loses the compare-and-swap closes its page and answers 409', async () => {
      const { service, prisma, provider } = makeDeps();
      prisma.subscription.updateMany.mockResolvedValue({ count: 0 }); // another request swapped first
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(ConflictException);
      expect(provider.expireCheckout).toHaveBeenCalledWith('cs_new');
    });

    it('two concurrent first POSTs: the second create hits the one-pending index and reuses the first row', async () => {
      const { service, prisma } = makeDeps();
      prisma.subscription.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...SUB_ROW, id: 'sub-first' }]);
      prisma.subscription.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
      await service.create('acc-fan', DTO);
      expect(prisma.subscription.create).toHaveBeenCalledTimes(1);
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'sub-first' }) }));
    });

    it('profile scope: returns to the creator\'s support page', async () => {
      const { service, prisma, provider } = makeDeps();
      prisma.supportTier.findFirst.mockResolvedValue({ ...TIER, scope: 'profile', scopeId: 'acc-yuki', name: 'Atelier' });
      prisma.account.findFirst.mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau' });
      await service.create('acc-fan', { scope: 'profile', scopeId: 'acc-yuki', tierId: 'tier-1' });
      expect(provider.createSubscriptionCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          label: 'Atelier (Yuki Moreau)',
          successUrl: 'http://localhost:3000/soutenir/profil/yuki-moreau?paiement=ok',
        }),
      );
    });

    it('a provider failure is a French 502, never a raw error', async () => {
      const { service, provider } = makeDeps();
      provider.createSubscriptionCheckout.mockRejectedValue(new Error('Stripe API unreachable'));
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  describe('paySimulated (the « paiement simulé » confirm, fake provider only)', () => {
    it('404 when a real provider is configured', async () => {
      const { service, events } = makeDeps(false);
      await expect(service.paySimulated('acc-fan', 'cs_sim_1')).rejects.toBeInstanceOf(NotFoundException);
      expect(events.ingest).not.toHaveBeenCalled();
    });

    it('pays only the row\'s CURRENT checkout of the caller (a replaced page is gone); 409 once not pending', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.paySimulated('acc-fan', 'cs_old')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
        where: { checkoutRef: 'cs_old', supporterId: 'acc-fan' },
        include: { tier: { select: { priceCents: true } } },
      });
      prisma.subscription.findFirst.mockResolvedValue({ ...SUB_ROW, status: 'active', tier: { priceCents: 1200 } });
      await expect(service.paySimulated('acc-fan', 'cs_new')).rejects.toBeInstanceOf(ConflictException);
    });

    it('walks the real webhook path: a signed invoice.paid for the tier price, tagged with subscription AND tier', async () => {
      const { service, prisma, provider, events } = makeDeps();
      prisma.subscription.findFirst.mockResolvedValue({ ...SUB_ROW, tierId: 'tier-2', checkoutRef: 'cs_new', tier: { priceCents: 1200 } });

      await service.paySimulated('acc-fan', 'cs_new');

      const payload = provider.signEvent.mock.calls[0][0] as string;
      const event = JSON.parse(payload);
      expect(event.type).toBe('invoice.paid');
      expect(event.id).toMatch(/^evt_sim_/);
      expect(event.data.object).toMatchObject({
        amount_paid: 1200,
        currency: 'eur',
        parent: { subscription_details: { metadata: { subscriptionId: 'sub-1', tierId: 'tier-2' } } },
      });
      expect(event.data.object.lines.data[0].period.end).toBeGreaterThan(event.created);
      expect(events.ingest).toHaveBeenCalledWith(Buffer.from(payload), 't=1,v1=sig');
    });
  });
  describe('MR-4 « Mes abonnements » (the supporter manages their own)', () => {
    const DAY = 24 * 3600 * 1000;
    const TIER_ROW = { id: 'tier-1', name: 'Lecture', priceCents: 300 };
    const ACTIVE = {
      id: 'sub-1',
      supporterId: 'acc-fan',
      scope: 'project',
      scopeId: 'work-1',
      tierId: 'tier-1',
      status: 'active',
      providerRef: 'sub_stripe_1',
      startedAt: new Date('2026-10-01T00:00:00Z'),
      currentPeriodEnd: new Date(Date.now() + 15 * DAY),
      cancelledAt: null as Date | null,
      tier: TIER_ROW,
    };
    const OWNED = { where: { id: 'sub-1', supporterId: 'acc-fan' }, include: { tier: { select: { id: true, name: true, priceCents: true } } } };

    describe('GET /me/subscriptions', () => {
      it('the caller\'s own subscriptions, current and past (never a checkout still open), newest first, paginated', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findMany.mockResolvedValue([
          ACTIVE,
          { ...ACTIVE, id: 'sub-2', scope: 'profile', scopeId: 'acc-yuki', status: 'cancelled', cancelledAt: new Date('2026-12-01T00:00:00Z'), tier: { id: 't-y', name: 'Atelier', priceCents: 800 } },
        ]);
        prisma.account.findMany.mockResolvedValue([{ id: 'acc-yuki', displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau' }]);

        const res = await service.listMine('acc-fan');

        expect(prisma.subscription.findMany).toHaveBeenCalledWith({
          where: { supporterId: 'acc-fan', status: { not: 'pending' } },
          orderBy: { id: 'desc' },
          take: 20,
          include: { tier: { select: { id: true, name: true, priceCents: true } } },
        });
        // Titles in one query per scope kind (no N+1).
        expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { id: { in: ['work-1'] } }, select: { id: true, title: true, slug: true } });
        expect(prisma.account.findMany).toHaveBeenCalledWith({ where: { id: { in: ['acc-yuki'] } }, select: { id: true, displayName: true, profileSlug: true } });
        expect(res).toEqual({
          items: [
            {
              id: 'sub-1',
              scope: 'project',
              scopeId: 'work-1',
              scopeTitle: 'Lames de Brume',
              scopePath: '/soutenir/oeuvre/lames-de-brume',
              tier: TIER_ROW,
              status: 'active',
              startedAt: '2026-10-01T00:00:00.000Z',
              currentPeriodEnd: ACTIVE.currentPeriodEnd.toISOString(),
              cancelledAt: null,
            },
            expect.objectContaining({ id: 'sub-2', scopeTitle: 'Yuki Moreau', scopePath: '/soutenir/profil/yuki-moreau', status: 'cancelled', cancelledAt: '2026-12-01T00:00:00.000Z' }),
          ],
          nextCursor: null,
        });
      });

      it('pages on with the cursor; a full page hands the next one', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findMany.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ ...ACTIVE, id: `sub-${i}` })));
        const res = await service.listMine('acc-fan', 'sub-x');
        expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ cursor: { id: 'sub-x' }, skip: 1 }));
        expect(res.nextCursor).toBe('sub-19');
      });

      it('a work that is gone still lists the subscription (the supporter must be able to cancel it), without a link', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findMany.mockResolvedValue([ACTIVE]);
        prisma.work.findMany.mockResolvedValue([]);
        const res = await service.listMine('acc-fan');
        expect(res.items[0]).toMatchObject({ scopeTitle: 'Œuvre retirée', scopePath: null });
      });

      it('with the fake, the caller\'s lapsed subscriptions are ended before listing (they show as over, not active)', async () => {
        const { service, prisma } = makeDeps();
        await service.listMine('acc-fan');
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ supporterId: 'acc-fan', status: { in: ['active', 'past_due'] } }) }),
        );
      });
    });

    describe('PATCH /subscriptions/:id (change tier)', () => {
      const MECENE = { id: 'tier-3', scope: 'project', scopeId: 'work-1', name: 'Mécène', priceCents: 1200 };

      it('only the subscription\'s owner: anyone else gets the same 404 as an unknown id', async () => {
        const { service, prisma, provider } = makeDeps();
        await expect(service.changeTier('acc-other', 'sub-1', 'tier-3')).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.subscription.findFirst).toHaveBeenCalledWith({ ...OWNED, where: { id: 'sub-1', supporterId: 'acc-other' } });
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('only a running, renewing subscription changes tier (409 otherwise)', async () => {
        const { service, prisma } = makeDeps();
        for (const row of [
          { ...ACTIVE, status: 'cancelled' },
          { ...ACTIVE, status: 'past_due' },
          { ...ACTIVE, status: 'pending' },
          { ...ACTIVE, currentPeriodEnd: new Date(Date.now() - DAY) },
        ]) {
          prisma.subscription.findFirst.mockResolvedValueOnce(row);
          await expect(service.changeTier('acc-fan', 'sub-1', 'tier-3')).rejects.toBeInstanceOf(ConflictException);
        }
      });

      it('the new tier must be a live tier of the SAME scope (400)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(null);
        await expect(service.changeTier('acc-fan', 'sub-1', 'tier-9')).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.supportTier.findFirst).toHaveBeenCalledWith({ where: { id: 'tier-9', scope: 'project', scopeId: 'work-1', deletedAt: null } });
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('UPGRADE: the provider charges the difference pro rata now; the fake sends that charge through the webhook path; the row moves to the tier', async () => {
        const { service, prisma, provider, events } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce({ ...ACTIVE, tierId: 'tier-3', tier: { id: 'tier-3', name: 'Mécène', priceCents: 1200 } });
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);

        const item = await service.changeTier('acc-fan', 'sub-1', 'tier-3');

        expect(provider.changeSubscriptionTier).toHaveBeenCalledWith({
          providerRef: 'sub_stripe_1',
          subscriptionId: 'sub-1',
          tierId: 'tier-3',
          amountCents: 1200,
          label: 'Mécène (Lames de Brume)',
          prorate: true,
        });
        const event = JSON.parse(provider.signEvent.mock.calls[0][0] as string);
        expect(event.type).toBe('invoice.paid');
        // (12 € - 3 €) for the half month left of the paid period.
        expect(event.data.object.amount_paid).toBe(450);
        expect(event.data.object.parent.subscription_details).toEqual({ subscription: 'sub_stripe_1', metadata: { subscriptionId: 'sub-1', tierId: 'tier-3' } });
        // The paid period does not move.
        expect(event.data.object.lines.data[0].period.end).toBe(Math.floor(ACTIVE.currentPeriodEnd.getTime() / 1000));
        expect(events.ingest).toHaveBeenCalled();
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active', tierId: 'tier-1' }, data: { tierId: 'tier-3' } });
        expect(item).toMatchObject({ id: 'sub-1', tier: { id: 'tier-3', name: 'Mécène', priceCents: 1200 } });
      });

      it('DOWNGRADE: applies at once, not prorated (the paid month is neither refunded nor credited); nothing is charged', async () => {
        const { service, prisma, provider, events } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: { id: 'tier-3', name: 'Mécène', priceCents: 1200 } });
        prisma.supportTier.findFirst.mockResolvedValue({ ...MECENE, id: 'tier-1', name: 'Lecture', priceCents: 300 });
        await service.changeTier('acc-fan', 'sub-1', 'tier-1');
        expect(provider.changeSubscriptionTier).toHaveBeenCalledWith(expect.objectContaining({ tierId: 'tier-1', amountCents: 300, prorate: false }));
        expect(events.ingest).not.toHaveBeenCalled();
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active', tierId: 'tier-3' }, data: { tierId: 'tier-1' } });
      });

      it('with a real provider, the provider itself sends the proration charge: nothing simulated', async () => {
        const { service, prisma, events } = makeDeps(false);
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        await service.changeTier('acc-fan', 'sub-1', 'tier-3');
        expect(events.ingest).not.toHaveBeenCalled();
      });

      it('the same tier is a no-op', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        await service.changeTier('acc-fan', 'sub-1', 'tier-1');
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
      });

      it('a refused card keeps the tier (the provider\'s 402 goes through as is); an outage is a French 502', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        provider.changeSubscriptionTier.mockRejectedValueOnce(new HttpException('Le paiement du complément a été refusé : votre palier ne change pas.', 402));
        await expect(service.changeTier('acc-fan', 'sub-1', 'tier-3')).rejects.toMatchObject({ status: 402 });
        provider.changeSubscriptionTier.mockRejectedValueOnce(new Error('ECONNRESET'));
        await expect(service.changeTier('acc-fan', 'sub-1', 'tier-3')).rejects.toBeInstanceOf(BadGatewayException);
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
      });

      it('a revoked or hidden scope takes no upgrade (the same 404 as subscribing)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        prisma.work.findFirst.mockResolvedValueOnce(null);
        await expect(service.changeTier('acc-fan', 'sub-1', 'tier-3')).rejects.toBeInstanceOf(NotFoundException);
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });
    });

    describe('POST /subscriptions/:id/cancel', () => {
      it('an active subscription stops renewing at the end of the paid period: access runs until then, nothing is refunded', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce({ ...ACTIVE, status: 'cancelled', cancelledAt: new Date() });
        const item = await service.cancel('acc-fan', 'sub-1');
        expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: true });
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active' }, data: { status: 'cancelled', cancelledAt: expect.any(Date) } });
        expect(item).toMatchObject({ status: 'cancelled', currentPeriodEnd: ACTIVE.currentPeriodEnd.toISOString() });
      });

      it('a failing (past_due) one ends now: nothing paid is left to run, and the provider stops retrying the card', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, status: 'past_due' });
        await service.cancel('acc-fan', 'sub-1');
        expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: false });
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'past_due' }, data: { status: 'cancelled', cancelledAt: expect.any(Date) } });
      });

      it('idempotent once cancelled; 409 for a checkout never paid; 404 for anyone else\'s', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce({ ...ACTIVE, status: 'cancelled', cancelledAt: new Date() });
        await expect(service.cancel('acc-fan', 'sub-1')).resolves.toMatchObject({ status: 'cancelled' });
        prisma.subscription.findFirst.mockResolvedValueOnce({ ...ACTIVE, status: 'pending' });
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        prisma.subscription.findFirst.mockResolvedValueOnce(null);
        await expect(service.cancel('acc-other', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
        expect(provider.cancelSubscription).not.toHaveBeenCalled();
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
      });

      it('a provider failure cancels nothing here (French 502)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        provider.cancelSubscription.mockRejectedValue(new Error('timeout'));
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(BadGatewayException);
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
      });
    });

    describe('POST /subscriptions/:id/resume', () => {
      const CANCELLED = { ...ACTIVE, status: 'cancelled', cancelledAt: new Date() };

      it('a cancelled subscription whose period still runs renews again', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(CANCELLED).mockResolvedValueOnce(ACTIVE);
        const item = await service.resume('acc-fan', 'sub-1');
        expect(provider.resumeSubscription).toHaveBeenCalledWith('sub_stripe_1');
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'cancelled' }, data: { status: 'active', cancelledAt: null } });
        expect(item).toMatchObject({ status: 'active', cancelledAt: null });
      });

      it('an ended subscription cannot be resumed (subscribe again instead): 409', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...CANCELLED, currentPeriodEnd: new Date(Date.now() - DAY) });
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        expect(provider.resumeSubscription).not.toHaveBeenCalled();
      });

      it('another subscription already active on the scope: 409 (the one-active index), never two renewing', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(CANCELLED);
        prisma.subscription.updateMany.mockRejectedValue(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
      });
    });
  });
});
