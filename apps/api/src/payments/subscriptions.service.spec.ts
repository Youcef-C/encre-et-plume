import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
    work: { findFirst: jest.fn().mockResolvedValue(WORK) },
    account: { findFirst: jest.fn() },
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
});
