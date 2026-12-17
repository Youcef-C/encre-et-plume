import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { renewLapsedSimulated } from './ledger';
import { requestContext } from '../observability/request-context';

// The fake's renewals are ledger.ts's (tested with the stripe-events processor); here only that they run.
jest.mock('./ledger', () => ({ ...jest.requireActual('./ledger'), renewLapsedSimulated: jest.fn().mockResolvedValue(0) }));

const TIER = { id: 'tier-1', scope: 'project', scopeId: 'work-1', name: 'Mécène', priceCents: 1200 };
const DTO = { scope: 'project' as const, scopeId: 'work-1', tierId: 'tier-1', withdrawalWaiver: true as const };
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
      count: jest.fn().mockResolvedValue(0),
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
    previewTierChange: jest.fn().mockResolvedValue({ amountDueCents: 450 }),
    changeSubscriptionTier: jest.fn().mockResolvedValue({ status: 'applied' }),
  };
  const events = { ingest: jest.fn().mockResolvedValue(undefined) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const blocks = { hiddenContent: jest.fn().mockResolvedValue(null) };
  const redis = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    setNx: jest.fn().mockResolvedValue(true), // the change mutex is free
    delIfEquals: jest.fn().mockResolvedValue(undefined),
  };
  const actionLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new SubscriptionsService(prisma as never, provider as never, events as never, ageGate as never, blocks as never, redis as never, actionLog as never);
  return { prisma, provider, events, ageGate, blocks, redis, actionLog, service };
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

    it('MR-4 carry: with the fake (it charges no card), the supporter\'s due renewal on this scope happens first: renewed, never a lapsed row 409ing while access is closed', async () => {
      const { service, prisma } = makeDeps();
      const order: string[] = [];
      jest.mocked(renewLapsedSimulated).mockImplementationOnce(async () => (order.push('renew'), 0));
      prisma.subscription.findMany.mockImplementation(async () => (order.push('find held'), []));
      await service.create('acc-fan', DTO);
      expect(order.slice(0, 2)).toEqual(['renew', 'find held']);
      expect(renewLapsedSimulated).toHaveBeenCalledWith(prisma, { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1' });
    });

    it('…but with a real provider nothing renews here (its own renewal events do it)', async () => {
      jest.mocked(renewLapsedSimulated).mockClear();
      const { service } = makeDeps(false);
      await service.create('acc-fan', DTO);
      expect(renewLapsedSimulated).not.toHaveBeenCalled();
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
        data: { checkoutRef: 'cs_new', tierId: 'tier-1', withdrawalWaivedAt: expect.any(Date) }, // MR-7: the waiver, with its checkout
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
        data: { checkoutRef: 'cs_new', tierId: 'tier-2', withdrawalWaivedAt: expect.any(Date) },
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
      await service.create('acc-fan', { scope: 'profile', scopeId: 'acc-yuki', tierId: 'tier-1', withdrawalWaiver: true });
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
    const MECENE_ROW = { id: 'tier-3', name: 'Mécène', priceCents: 1200 };
    const ACTIVE = {
      id: 'sub-1',
      supporterId: 'acc-fan',
      scope: 'project',
      scopeId: 'work-1',
      tierId: 'tier-1',
      nextTierId: null as string | null,
      status: 'active',
      providerRef: 'sub_stripe_1',
      startedAt: new Date('2026-10-01T00:00:00Z'),
      currentPeriodEnd: new Date(Date.now() + 15 * DAY),
      cancelledAt: null as Date | null,
      tier: TIER_ROW,
      nextTier: null as typeof TIER_ROW | null,
    };
    const INCLUDE = { tier: { select: { id: true, name: true, priceCents: true } }, nextTier: { select: { id: true, name: true, priceCents: true } } };
    const OWNED = { where: { id: 'sub-1', supporterId: 'acc-fan' }, include: INCLUDE };
    const MECENE = { ...MECENE_ROW };
    const now = () => Math.floor(Date.now() / 1000);
    /** The PATCH body: the preview the supporter saw (instant, amount now, new monthly price). */
    const PRICES: Record<string, number> = { 'tier-0': 100, 'tier-1': 300, 'tier-3': 1200, 'tier-9': 900 };
    const req = (tierId: string, over: Partial<{ prorationDate: number; expectedAmountCents: number; expectedPriceCents: number; withdrawalWaiver: true }> = {}) => ({
      tierId,
      prorationDate: now(),
      expectedAmountCents: tierId === 'tier-3' ? 450 : 0,
      expectedPriceCents: PRICES[tierId],
      // MR-7 fix round 2: an upgrade charged at once comes with the waiver (L221-28 13°).
      ...(tierId === 'tier-3' && { withdrawalWaiver: true as const }),
      ...over,
    });

    describe('GET /me/subscriptions', () => {
      it('the caller\'s own subscriptions, current and past (never a checkout still open), newest first, paginated, with the creator\'s avatar', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findMany.mockResolvedValue([
          { ...ACTIVE, nextTierId: 'tier-0', nextTier: { id: 'tier-0', name: 'Soutien', priceCents: 100 } },
          { ...ACTIVE, id: 'sub-2', scope: 'profile', scopeId: 'acc-yuki', status: 'cancelled', cancelledAt: new Date('2026-12-01T00:00:00Z'), tier: { id: 't-y', name: 'Atelier', priceCents: 800 } },
        ]);
        prisma.account.findMany.mockResolvedValue([{ id: 'acc-yuki', displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau', avatar: 'https://cdn/yuki.png' }]);

        const res = await service.listMine('acc-fan');

        expect(prisma.subscription.findMany).toHaveBeenCalledWith({
          where: { supporterId: 'acc-fan', status: { not: 'pending' } },
          orderBy: { id: 'desc' },
          take: 20,
          include: INCLUDE,
        });
        // Titles in one query per scope kind (no N+1).
        expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { id: { in: ['work-1'] } }, select: { id: true, title: true, slug: true } });
        expect(prisma.account.findMany).toHaveBeenCalledWith({ where: { id: { in: ['acc-yuki'] } }, select: { id: true, displayName: true, profileSlug: true, avatar: true } });
        expect(res).toEqual({
          items: [
            {
              id: 'sub-1',
              scope: 'project',
              scopeId: 'work-1',
              scopeTitle: 'Lames de Brume',
              scopePath: '/soutenir/oeuvre/lames-de-brume',
              tier: TIER_ROW,
              nextTier: { id: 'tier-0', name: 'Soutien', priceCents: 100 },
              avatar: null,
              status: 'active',
              startedAt: '2026-10-01T00:00:00.000Z',
              currentPeriodEnd: ACTIVE.currentPeriodEnd.toISOString(),
              cancelledAt: null,
            },
            expect.objectContaining({ id: 'sub-2', scopeTitle: 'Yuki Moreau', scopePath: '/soutenir/profil/yuki-moreau', avatar: 'https://cdn/yuki.png', status: 'cancelled' }),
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

      it('with the fake, the caller\'s due renewals happen before listing (never a next charge already past)', async () => {
        const { service, prisma } = makeDeps();
        jest.mocked(renewLapsedSimulated).mockClear();
        await service.listMine('acc-fan');
        expect(renewLapsedSimulated).toHaveBeenCalledWith(prisma, { supporterId: 'acc-fan' });
      });

      it('Task 25: an admin viewing the site as the supporter triggers no renewal (no money moves on a read)', async () => {
        const { service } = makeDeps();
        jest.mocked(renewLapsedSimulated).mockClear();
        await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'acc-fan' } }, () => service.listMine('acc-fan'));
        expect(renewLapsedSimulated).not.toHaveBeenCalled();
      });
    });

    describe('GET /subscriptions/:id/tier-change (the price BEFORE committing, C. conso L221-5)', () => {
      it('an upgrade: the provider\'s own amount for the rest of the paid period, and the instant it is computed at', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        const preview = await service.previewTierChange('acc-fan', 'sub-1', 'tier-3');
        expect(preview).toEqual({ tier: MECENE_ROW, when: 'now', amountDueCents: 450, effectiveAt: null, prorationDate: expect.any(Number) });
        expect(Math.abs(preview.prorationDate - now())).toBeLessThanOrEqual(1);
        expect(provider.previewTierChange).toHaveBeenCalledWith({
          providerRef: 'sub_stripe_1',
          subscriptionId: 'sub-1',
          tierId: 'tier-3',
          amountCents: 1200,
          label: 'Mécène (Lames de Brume)',
          prorate: true,
          prorationDate: preview.prorationDate,
          currentAmountCents: 300,
          periodEnd: Math.floor(ACTIVE.currentPeriodEnd.getTime() / 1000),
          returnPath: '/mes-abonnements',
        });
      });

      it('a downgrade: nothing now, from the renewal; the current tier while one is scheduled: « keep »', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        prisma.supportTier.findFirst.mockResolvedValue({ ...TIER_ROW, scope: 'project', scopeId: 'work-1' });
        await expect(service.previewTierChange('acc-fan', 'sub-1', 'tier-1')).resolves.toMatchObject({
          when: 'renewal',
          amountDueCents: 0,
          effectiveAt: ACTIVE.currentPeriodEnd.toISOString(),
        });
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW, nextTierId: 'tier-1', nextTier: TIER_ROW });
        await expect(service.previewTierChange('acc-fan', 'sub-1', 'tier-3')).resolves.toMatchObject({ when: 'keep', amountDueCents: 0, tier: MECENE_ROW });
        expect(provider.previewTierChange).not.toHaveBeenCalled();
      });
    });

    describe('PATCH /subscriptions/:id (change tier)', () => {
      it('only the subscription\'s owner: anyone else gets the same 404 as an unknown id, and never touches the change mutex', async () => {
        const { service, prisma, provider, redis } = makeDeps();
        await expect(service.changeTier('acc-other', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(NotFoundException);
        expect(redis.setNx).not.toHaveBeenCalled();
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
          prisma.subscription.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce(row);
          await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(ConflictException);
        }
      });

      it('the new tier must be a live tier of the SAME scope (400); the current tier without a schedule is 400 too', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(null);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-9', { prorationDate: now() }))).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.supportTier.findFirst).toHaveBeenCalledWith({
          where: { id: 'tier-9', scope: 'project', scopeId: 'work-1', deletedAt: null },
          select: { id: true, name: true, priceCents: true },
        });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-1', { prorationDate: now() }))).rejects.toBeInstanceOf(BadRequestException);
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('MR-7 fix round 2: an upgrade charged at once needs the waiver of withdrawal (400 before any provider call), recorded with its time', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        const { withdrawalWaiver: _, ...without } = req('tier-3', { prorationDate: now() - 30 });
        await expect(service.changeTier('acc-fan', 'sub-1', without as never)).rejects.toThrow("Cochez la case : vous demandez l'accès immédiat et renoncez à votre droit de rétractation.");
        expect(provider.previewTierChange).not.toHaveBeenCalled();
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();

        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        await service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() - 30 }));
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1' }, data: { withdrawalWaivedAt: expect.any(Date) } });
        // A downgrade charges nothing now: nothing to waive.
        expect(req('tier-1')).not.toHaveProperty('withdrawalWaiver');
      });

      it('the waiver is recorded only once the provider preview answered the amount shown (a stale amount or an outage records nothing)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        provider.previewTierChange.mockResolvedValueOnce({ amountDueCents: 999 });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() - 30 }))).rejects.toBeInstanceOf(ConflictException);
        provider.previewTierChange.mockRejectedValueOnce(new Error('ECONNRESET'));
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() - 30 }))).rejects.toBeInstanceOf(BadGatewayException);
        error.mockRestore();
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('UPGRADE: charged now at the PREVIEWED instant (required, recent); the fake sends that charge, tagged with the tier, through the webhook path', async () => {
        const { service, prisma, provider, events } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        const at = now() - 30;

        const res = await service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: at }));

        // The amount is recomputed by the provider at the previewed instant and must be the one shown.
        expect(provider.previewTierChange).toHaveBeenCalledWith(expect.objectContaining({ tierId: 'tier-3', prorate: true, prorationDate: at }));
        expect(provider.changeSubscriptionTier).toHaveBeenCalledWith(expect.objectContaining({ tierId: 'tier-3', amountCents: 1200, prorate: true, prorationDate: at }));
        const event = JSON.parse(provider.signEvent.mock.calls[0][0] as string);
        expect(event.type).toBe('invoice.paid');
        expect(event.data.object.amount_paid).toBe(450); // the amount shown
        expect(event.data.object.parent.subscription_details).toEqual({ subscription: 'sub_stripe_1', metadata: { subscriptionId: 'sub-1', tierId: 'tier-1', upgradeTierId: 'tier-3' } });
        expect(event.data.object.lines.data[0].period.end).toBe(Math.floor(ACTIVE.currentPeriodEnd.getTime() / 1000)); // the paid period does not move
        expect(events.ingest).toHaveBeenCalled();
        // Moves it only from the tier it had: the count says who moved it (this call, or the charge's invoice first).
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active', tierId: 'tier-1' }, data: { tierId: 'tier-3' } });
        expect(res).toMatchObject({ confirmUrl: null, subscription: { id: 'sub-1', tier: MECENE_ROW } });
      });

      it('the amount charged is always the one shown: a stale instant, a price edited or an amount that moved (a renewal in between) is a 409', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() - 3600 }))).rejects.toThrow('Le montant affiché a expiré : vérifiez-le à nouveau.');
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { expectedPriceCents: 1000 }))).rejects.toThrow(
          'Le montant a changé depuis votre vérification : vérifiez-le à nouveau.',
        );
        provider.previewTierChange.mockResolvedValueOnce({ amountDueCents: 380 });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3'))).rejects.toThrow('Le montant a changé depuis votre vérification : vérifiez-le à nouveau.');
        // A downgrade charges nothing: it must have been shown as nothing.
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        prisma.supportTier.findFirst.mockResolvedValue({ ...TIER_ROW });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-1', { expectedAmountCents: 120 }))).rejects.toBeInstanceOf(ConflictException);
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('one change at a time: a change already running holds the mutex (French 409); the mutex is released, token-checked, after success or failure', async () => {
        const { service, prisma, provider, redis } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        redis.setNx.mockResolvedValueOnce(false);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3'))).rejects.toThrow('Une modification de cet abonnement est déjà en cours. Réessayez dans un instant.');
        await expect(service.cancel('acc-fan', 'sub-1').catch((e) => e)).resolves.toBeDefined();
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
        expect(redis.delIfEquals).toHaveBeenCalledTimes(1); // only the cancel, which held it
        const [key, token] = redis.setNx.mock.calls[1];
        expect(key).toBe('sub-change:sub-1');
        expect(redis.setNx.mock.calls[1][2]).toBeGreaterThanOrEqual(7 * 2 * 15); // outlives an upgrade's 7 provider calls x (1 + 1 retry) x 15 s
        expect(redis.delIfEquals).toHaveBeenCalledWith(key, token);

        redis.delIfEquals.mockClear();
        provider.cancelSubscription.mockRejectedValueOnce(new Error('timeout'));
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(BadGatewayException);
        expect(redis.delIfEquals).toHaveBeenCalledTimes(1); // released on failure too
      });

      it('RACE: the charge\'s invoice.paid moved the tier first: the change still succeeds (never an error after the money moved)', async () => {
        const { service, prisma, actionLog } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).resolves.toMatchObject({ subscription: { tier: MECENE_ROW } });
        // AD-10: the ledger moved it, so the ledger logged it (in the event's transaction): never twice.
        expect(actionLog.record).not.toHaveBeenCalled();
      });

      it('…whereas a row that moved elsewhere is a 409 (logged for reconciliation)', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue({ ...ACTIVE, status: 'cancelled' });
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(ConflictException);
        expect(error).toHaveBeenCalledWith(expect.stringMatching(/sub-1.*reconciliation/));
        error.mockRestore();
      });

      it('DSP2: the bank asks for a confirmation: nothing moves, the supporter is sent to confirm; the fake keeps what its page will pay', async () => {
        const { service, prisma, provider, events, redis } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        provider.changeSubscriptionTier.mockResolvedValue({
          status: 'requires_confirmation',
          confirmUrl: 'http://localhost:3000/soutenir/paiement-simule?session=cs_sim_x',
          sessionId: 'cs_sim_x',
        });
        const res = await service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }));
        expect(res.confirmUrl).toBe('http://localhost:3000/soutenir/paiement-simule?session=cs_sim_x');
        expect(res.subscription.tier).toEqual(TIER_ROW); // unchanged until paid
        expect(prisma.subscription.updateMany.mock.calls.every(([q]: [{ data: object }]) => Object.keys(q.data).join() === 'withdrawalWaivedAt')).toBe(true); // the waiver only
        expect(events.ingest).not.toHaveBeenCalled();
        expect(redis.set).toHaveBeenCalledWith(
          'sim:tier-change:cs_sim_x',
          JSON.stringify({
            subscriptionId: 'sub-1',
            supporterId: 'acc-fan',
            tierId: 'tier-3',
            amountCents: 450,
            fromTierId: 'tier-1',
            periodEnd: ACTIVE.currentPeriodEnd.toISOString(),
          }),
          'EX',
          3600,
        );
      });

      it('…its « paiement simulé » confirm pays THAT charge, once, through the webhook path (the invoice moves the tier)', async () => {
        const { service, prisma, provider, events, redis } = makeDeps();
        const pending = { subscriptionId: 'sub-1', supporterId: 'acc-fan', tierId: 'tier-3', amountCents: 4500, fromTierId: 'tier-1', periodEnd: ACTIVE.currentPeriodEnd.toISOString() };
        redis.get.mockResolvedValue(JSON.stringify(pending));
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        await service.paySimulated('acc-fan', 'cs_sim_x');
        const event = JSON.parse(provider.signEvent.mock.calls[0][0] as string);
        expect(event).toMatchObject({ id: 'evt_sim_cs_sim_x', type: 'invoice.paid' });
        expect(event.data.object).toMatchObject({ id: 'in_sim_cs_sim_x', amount_paid: 4500 });
        expect(event.data.object.parent.subscription_details.metadata.upgradeTierId).toBe('tier-3');
        expect(events.ingest).toHaveBeenCalled();
        expect(redis.del).toHaveBeenCalledWith('sim:tier-change:cs_sim_x');

        // Someone else's confirmation page: the same 404 as an unknown one.
        await expect(service.paySimulated('acc-other', 'cs_sim_x')).rejects.toBeInstanceOf(NotFoundException);
      });

      it('…a later change voids that confirmation (as the provider voids its invoice): a downgrade scheduled, another tier, a renewal', async () => {
        const { service, prisma, events, redis } = makeDeps();
        const pending = { subscriptionId: 'sub-1', supporterId: 'acc-fan', tierId: 'tier-3', amountCents: 4500, fromTierId: 'tier-1', periodEnd: ACTIVE.currentPeriodEnd.toISOString() };
        redis.get.mockResolvedValue(JSON.stringify(pending));
        for (const changed of [
          { ...ACTIVE, nextTierId: 'tier-0' },
          { ...ACTIVE, tierId: 'tier-2' },
          { ...ACTIVE, currentPeriodEnd: new Date(ACTIVE.currentPeriodEnd.getTime() + 30 * DAY) },
          { ...ACTIVE, status: 'cancelled' },
        ]) {
          prisma.subscription.findFirst.mockResolvedValueOnce(changed);
          await expect(service.paySimulated('acc-fan', 'cs_sim_x')).rejects.toThrow("Ce paiement n'est plus valable : votre abonnement a changé depuis.");
        }
        expect(events.ingest).not.toHaveBeenCalled();
        expect(redis.del).toHaveBeenCalledWith('sim:tier-change:cs_sim_x');
      });

      it('DOWNGRADE (at the PERIOD END): nothing charged, the row keeps its tier and records the next one; the provider bills it from the renewal', async () => {
        const { service, prisma, provider, events } = makeDeps();
        const mecene = { ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW };
        prisma.subscription.findFirst.mockResolvedValueOnce(mecene).mockResolvedValueOnce(mecene).mockResolvedValue({ ...mecene, nextTierId: 'tier-1', nextTier: TIER_ROW });
        prisma.supportTier.findFirst.mockResolvedValue({ ...TIER_ROW });
        const res = await service.changeTier('acc-fan', 'sub-1', req('tier-1'));
        expect(provider.changeSubscriptionTier).toHaveBeenCalledWith(expect.objectContaining({ tierId: 'tier-1', amountCents: 300, prorate: false }));
        expect(events.ingest).not.toHaveBeenCalled();
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active', nextTierId: null }, data: { nextTierId: 'tier-1' } });
        expect(res.subscription).toMatchObject({ tier: MECENE_ROW, nextTier: TIER_ROW });
      });

      it('cancelling the scheduled downgrade: the current tier again puts the provider back on it and clears the schedule', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW, nextTierId: 'tier-1', nextTier: TIER_ROW });
        await service.changeTier('acc-fan', 'sub-1', req('tier-3', { expectedAmountCents: 0 }));
        expect(provider.changeSubscriptionTier).toHaveBeenCalledWith(expect.objectContaining({ tierId: 'tier-3', amountCents: 1200, prorate: false }));
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active', nextTierId: 'tier-1' }, data: { nextTierId: null } });
      });

      it('while a downgrade is scheduled, an upgrade waits (409: keep the current tier first); re-choosing the scheduled tier is a no-op', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, nextTierId: 'tier-0', nextTier: { id: 'tier-0', name: 'Soutien', priceCents: 100 } });
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toThrow(/gardez d'abord votre palier actuel/);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-0'))).resolves.toMatchObject({ confirmUrl: null });
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });

      it('with a real provider, it sends the upgrade charge itself (nothing simulated); a row it does not know fails closed', async () => {
        const { service, prisma, provider, events } = makeDeps(false);
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        await service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }));
        expect(events.ingest).not.toHaveBeenCalled();

        provider.changeSubscriptionTier.mockClear();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, providerRef: null });
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(ConflictException);
        await expect(service.previewTierChange('acc-fan', 'sub-1', 'tier-3')).rejects.toBeInstanceOf(ConflictException);
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
        error.mockRestore();
      });

      it('a refused card keeps the tier (the provider\'s 402 goes through as is); an outage is a French 502', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        provider.changeSubscriptionTier.mockRejectedValueOnce(new HttpException('Le paiement du complément a été refusé : votre palier ne change pas.', 402));
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toMatchObject({ status: 402 });
        provider.changeSubscriptionTier.mockRejectedValueOnce(new Error('ECONNRESET'));
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(BadGatewayException);
        // Only the waiver was recorded (given before the charge); the tier never moved.
        expect(prisma.subscription.updateMany.mock.calls.every(([q]: [{ data: object }]) => Object.keys(q.data).join() === 'withdrawalWaivedAt')).toBe(true);
      });

      it('a revoked or hidden scope takes no change (the same 404 as subscribing)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        prisma.work.findFirst.mockResolvedValueOnce(null);
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3', { prorationDate: now() }))).rejects.toBeInstanceOf(NotFoundException);
        expect(provider.changeSubscriptionTier).not.toHaveBeenCalled();
      });
    });

    describe('POST /subscriptions/:id/cancel', () => {
      it('an active subscription stops renewing at the end of the paid period: access runs until then, nothing is refunded', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce({ ...ACTIVE, status: 'cancelled', cancelledAt: new Date() });
        const item = await service.cancel('acc-fan', 'sub-1');
        expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: true });
        // Guarded update, no transaction held across the provider call: still running → cancelled.
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
          where: { id: 'sub-1', status: { in: ['active', 'past_due'] } },
          data: { status: 'cancelled', cancelledAt: expect.any(Date) },
        });
        expect(item).toMatchObject({ status: 'cancelled', currentPeriodEnd: ACTIVE.currentPeriodEnd.toISOString() });
      });

      it('AD-12: an admin cancels on the supporter\'s behalf: the same provider cancel, its audit row in the cancel\'s transaction, never logged as the supporter; twice is a 409', async () => {
        const { service, prisma, provider, actionLog } = makeDeps();
        const audit = { create: jest.fn().mockResolvedValue({}) };
        const tx = { subscription: prisma.subscription, financeAudit: audit };
        Object.assign(prisma, { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) });
        prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce({ ...ACTIVE, status: 'cancelled', cancelledAt: new Date() });
        await service.cancel('acc-fan', 'sub-1', { adminId: 'acc-admin', reason: "Perte d'accès au compte", idempotencyKey: 'k-1' });
        expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: true });
        expect(audit.create).toHaveBeenCalledWith({
          data: { actorId: 'acc-admin', action: 'subscription_cancelled_by_staff', targetType: 'subscription', targetId: 'sub-1', reason: "Perte d'accès au compte", idempotencyKey: 'k-1', amountCents: null },
        });
        expect(actionLog.record).not.toHaveBeenCalled();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, status: 'cancelled', cancelledAt: new Date() });
        await expect(service.cancel('acc-fan', 'sub-1', { adminId: 'acc-admin', reason: 'Encore', idempotencyKey: 'k-2' })).rejects.toBeInstanceOf(ConflictException);
      });

      it('a failing (past_due) one ends now: nothing paid is left to run, and the provider stops retrying the card', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, status: 'past_due' });
        await service.cancel('acc-fan', 'sub-1');
        expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: false });
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
          where: { id: 'sub-1', status: { in: ['active', 'past_due'] } },
          data: { status: 'cancelled', cancelledAt: expect.any(Date) },
        });
      });

      it('the row update is checked: a row that moved under the provider\'s cancel is a 409, logged for reconciliation', async () => {
        const { service, prisma } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        expect(error).toHaveBeenCalledWith(expect.stringMatching(/sub-1.*reconciliation/));
        error.mockRestore();
      });

      it('idempotent once cancelled; 409 for a checkout never paid; 404 for anyone else\'s; fails closed on a row the real provider does not know', async () => {
        const { service, prisma, provider } = makeDeps();
        const done = { ...ACTIVE, status: 'cancelled', cancelledAt: new Date() };
        prisma.subscription.findFirst.mockResolvedValueOnce(done).mockResolvedValueOnce(done);
        await expect(service.cancel('acc-fan', 'sub-1')).resolves.toMatchObject({ status: 'cancelled' });
        prisma.subscription.findFirst.mockResolvedValueOnce({ ...ACTIVE, status: 'pending' }).mockResolvedValueOnce({ ...ACTIVE, status: 'pending' });
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        prisma.subscription.findFirst.mockResolvedValueOnce(null);
        await expect(service.cancel('acc-other', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
        expect(provider.cancelSubscription).not.toHaveBeenCalled();
        expect(prisma.subscription.updateMany).not.toHaveBeenCalled();

        const real = makeDeps(false);
        real.prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, providerRef: null });
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(real.service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        expect(real.prisma.subscription.updateMany).not.toHaveBeenCalled();
        error.mockRestore();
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
        prisma.subscription.findFirst.mockResolvedValueOnce(CANCELLED).mockResolvedValueOnce(CANCELLED).mockResolvedValueOnce(ACTIVE);
        const item = await service.resume('acc-fan', 'sub-1');
        expect(provider.resumeSubscription).toHaveBeenCalledWith('sub_stripe_1');
        expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
          where: { id: 'sub-1', status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } },
          data: { status: 'active', cancelledAt: null },
        });
        expect(item).toMatchObject({ status: 'active', cancelledAt: null });
      });

      it('gated like subscribing: a revoked work, a blocked pair or an 18+ refusal stops it before the provider renews anything', async () => {
        const { service, prisma, provider, blocks, ageGate } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(CANCELLED);
        prisma.work.findFirst.mockResolvedValueOnce(null); // revoked / unpublished
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'work-1', ...PUBLIC_CONTENT } }));
        blocks.hiddenContent.mockResolvedValueOnce({ accountIds: new Set(), workIds: new Set(['work-1']), workSlugs: new Set(), illustrationIds: new Set() });
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
        prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, audienceRating: '18+' });
        ageGate.assertMayView18Plus.mockRejectedValueOnce(new ServiceUnavailableException());
        await expect(service.resume('acc-fan', 'sub-1', true)).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(provider.resumeSubscription).not.toHaveBeenCalled();
      });

      it('another subscription already active on the scope: 409 checked BEFORE the provider (never two renewing)', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(CANCELLED);
        prisma.subscription.count.mockResolvedValue(1);
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toThrow('Un autre abonnement est déjà actif sur ce soutien.');
        expect(prisma.subscription.count).toHaveBeenCalledWith({ where: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', status: 'active', id: { not: 'sub-1' } } });
        expect(provider.resumeSubscription).not.toHaveBeenCalled();
      });

      it('an ended subscription cannot be resumed (subscribe again instead): 409', async () => {
        const { service, prisma, provider } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...CANCELLED, currentPeriodEnd: new Date(Date.now() - DAY) });
        await expect(service.resume('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
        expect(provider.resumeSubscription).not.toHaveBeenCalled();
      });
    });

    // AD-10 x MR-4: the supporter's action log holds only a change that happened, on the supported scope.
    describe('action log', () => {
      const ON_WORK = (action: string) => ({ actorId: 'acc-fan', action, targetType: 'work', targetId: 'work-1' });
      const CANCELLED = { ...ACTIVE, status: 'cancelled', cancelledAt: new Date() };

      it('an applied upgrade, a scheduled downgrade, a cancel and a resume are each logged once', async () => {
        const up = makeDeps();
        up.prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue({ ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW });
        up.prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        await up.service.changeTier('acc-fan', 'sub-1', req('tier-3'));
        expect(up.actionLog.record.mock.calls).toEqual([[ON_WORK('subscription_change')]]);

        const down = makeDeps();
        const mecene = { ...ACTIVE, tierId: 'tier-3', tier: MECENE_ROW };
        down.prisma.subscription.findFirst.mockResolvedValue(mecene);
        down.prisma.supportTier.findFirst.mockResolvedValue({ ...TIER_ROW });
        await down.service.changeTier('acc-fan', 'sub-1', req('tier-1'));
        expect(down.actionLog.record.mock.calls).toEqual([[ON_WORK('subscription_change')]]);

        const cancel = makeDeps();
        cancel.prisma.subscription.findFirst.mockResolvedValueOnce(ACTIVE).mockResolvedValueOnce(ACTIVE).mockResolvedValue(CANCELLED); // owned() twice: before and inside the mutex
        await cancel.service.cancel('acc-fan', 'sub-1');
        expect(cancel.actionLog.record.mock.calls).toEqual([[ON_WORK('subscription_cancel')]]);

        const resume = makeDeps();
        resume.prisma.subscription.findFirst.mockResolvedValueOnce(CANCELLED).mockResolvedValueOnce(CANCELLED).mockResolvedValue(ACTIVE);
        await resume.service.resume('acc-fan', 'sub-1');
        expect(resume.actionLog.record.mock.calls).toEqual([[ON_WORK('subscription_resume')]]);
      });

      it('nothing is logged for a no-op (the scheduled tier again, already cancelled, already active) or an upgrade waiting for the bank', async () => {
        const { service, prisma, provider, actionLog } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue({ ...ACTIVE, nextTierId: 'tier-0', nextTier: { id: 'tier-0', name: 'Soutien', priceCents: 100 } });
        await service.changeTier('acc-fan', 'sub-1', req('tier-0'));
        prisma.subscription.findFirst.mockResolvedValue(CANCELLED);
        await service.cancel('acc-fan', 'sub-1');
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        await service.resume('acc-fan', 'sub-1');
        prisma.supportTier.findFirst.mockResolvedValue(MECENE);
        provider.changeSubscriptionTier.mockResolvedValue({ status: 'requires_confirmation', confirmUrl: 'http://localhost:3000/soutenir/paiement-simule?session=cs_sim_y', sessionId: 'cs_sim_y' });
        await expect(service.changeTier('acc-fan', 'sub-1', req('tier-3'))).resolves.toMatchObject({ confirmUrl: expect.any(String) });
        expect(actionLog.record).not.toHaveBeenCalled();
      });

      it('a refused change logs nothing', async () => {
        const { service, prisma, provider, actionLog } = makeDeps();
        prisma.subscription.findFirst.mockResolvedValue(ACTIVE);
        provider.cancelSubscription.mockRejectedValue(new Error('timeout'));
        await expect(service.cancel('acc-fan', 'sub-1')).rejects.toBeInstanceOf(BadGatewayException);
        expect(actionLog.record).not.toHaveBeenCalled();
      });
    });
  });
});
