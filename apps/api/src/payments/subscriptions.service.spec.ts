import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';

const TIER = { id: 'tier-1', scope: 'project', scopeId: 'work-1', name: 'Mécène', priceCents: 1200 };
const DTO = { scope: 'project' as const, scopeId: 'work-1', tierId: 'tier-1' };
const SUB_ROW = {
  id: 'sub-1',
  scope: 'project',
  scopeId: 'work-1',
  tierId: 'tier-1',
  status: 'pending',
  startedAt: null,
  currentPeriodEnd: null,
};

function makeDeps(simulated = true) {
  const prisma = {
    supportTier: { findFirst: jest.fn().mockResolvedValue(TIER) },
    work: {
      findUnique: jest.fn().mockResolvedValue({ slug: 'lames-de-brume', title: 'Lames de Brume', project: { ownerId: 'acc-owner' } }),
    },
    account: { findFirst: jest.fn() },
    subscription: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(SUB_ROW),
      update: jest.fn().mockResolvedValue(SUB_ROW),
    },
  };
  const provider = {
    simulated,
    createSubscriptionCheckout: jest.fn().mockResolvedValue('http://localhost:3000/soutenir/paiement-simule?session=sub-1'),
    signEvent: jest.fn().mockReturnValue('t=1,v1=sig'),
  };
  const events = { ingest: jest.fn().mockResolvedValue(undefined) };
  const service = new SubscriptionsService(prisma as never, provider as never, events as never);
  return { prisma, provider, events, service };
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

    it('creates a pending subscription and returns the checkout with SERVER-built return URLs', async () => {
      const { service, prisma, provider } = makeDeps();
      const res = await service.create('acc-fan', DTO);

      expect(prisma.subscription.create).toHaveBeenCalledWith({
        data: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', tierId: 'tier-1' },
      });
      expect(provider.createSubscriptionCheckout).toHaveBeenCalledWith({
        subscriptionId: 'sub-1',
        amountCents: 1200,
        label: 'Mécène (Lames de Brume)',
        successUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=ok',
        cancelUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?paiement=annule',
      });
      expect(res).toEqual({
        subscription: { id: 'sub-1', scope: 'project', scopeId: 'work-1', tierId: 'tier-1', status: 'pending', startedAt: null, currentPeriodEnd: null },
        checkoutUrl: 'http://localhost:3000/soutenir/paiement-simule?session=sub-1',
      });
    });

    it('reuses an abandoned pending checkout on the same scope instead of piling up rows', async () => {
      const { service, prisma } = makeDeps();
      prisma.subscription.findMany.mockResolvedValue([SUB_ROW]);
      await service.create('acc-fan', { ...DTO, tierId: 'tier-2' });
      expect(prisma.subscription.create).not.toHaveBeenCalled();
      expect(prisma.subscription.update).toHaveBeenCalledWith({ where: { id: 'sub-1' }, data: { tierId: 'tier-2' } });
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
      await expect(service.paySimulated('acc-fan', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(events.ingest).not.toHaveBeenCalled();
    });

    it('404 for someone else\'s subscription; 409 once it is no longer pending', async () => {
      const { service, prisma } = makeDeps();
      await expect(service.paySimulated('acc-fan', 'sub-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
        where: { id: 'sub-1', supporterId: 'acc-fan' },
        include: { tier: { select: { priceCents: true } } },
      });
      prisma.subscription.findFirst.mockResolvedValue({ ...SUB_ROW, status: 'active', tier: { priceCents: 1200 } });
      await expect(service.paySimulated('acc-fan', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('walks the real webhook path: a signed invoice.paid for the tier price goes through ingest()', async () => {
      const { service, prisma, provider, events } = makeDeps();
      prisma.subscription.findFirst.mockResolvedValue({ ...SUB_ROW, tier: { priceCents: 1200 } });

      await service.paySimulated('acc-fan', 'sub-1');

      const payload = provider.signEvent.mock.calls[0][0] as string;
      const event = JSON.parse(payload);
      expect(event.type).toBe('invoice.paid');
      expect(event.id).toMatch(/^evt_sim_/);
      expect(event.data.object).toMatchObject({
        amount_paid: 1200,
        currency: 'eur',
        parent: { subscription_details: { metadata: { subscriptionId: 'sub-1' } } },
      });
      expect(event.data.object.lines.data[0].period.end).toBeGreaterThan(event.created);
      expect(events.ingest).toHaveBeenCalledWith(Buffer.from(payload), 't=1,v1=sig');
    });
  });
});
