import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DonationsService, monthStart } from './donations.service';

const WORK = { slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-owner' } };
const DTO = { scope: 'project' as const, scopeId: 'work-1', amountCents: 2000, message: '  La planche de la pluie est sublime !  ' };
const DONOR = { id: 'acc-fan', displayName: 'Mira Kato', profileSlug: 'mira-k', avatar: null, deletedAt: null };
const PAID = {
  id: 'don-1',
  donorId: 'acc-fan',
  scope: 'project',
  scopeId: 'work-1',
  amountCents: 2000,
  message: 'Continue !',
  status: 'paid',
  paidAt: new Date('2026-12-10T10:00:00Z'),
  thankedAt: null as Date | null,
  donor: DONOR,
};

function makeDeps(simulated = true) {
  const prisma = {
    work: {
      findFirst: jest.fn().mockResolvedValue(WORK),
      // The works whose project the viewer owns: only acc-owner owns one.
      findMany: jest.fn().mockImplementation(({ where }: { where: { project: { ownerId: string } } }) =>
        Promise.resolve(where.project.ownerId === 'acc-owner' ? [{ id: 'work-1', title: 'Lames de Brume' }] : []),
      ),
    },
    account: { findFirst: jest.fn().mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'dr1-yuki-moreau' }) },
    donation: {
      create: jest.fn().mockResolvedValue({ id: 'don-1', status: 'pending', amountCents: 2000 }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(PAID),
      findMany: jest.fn().mockResolvedValue([PAID]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 16800 }, _count: { _all: 14 }, _avg: { amountCents: 1200 }, _max: { amountCents: 5000 } }),
    },
  };
  const provider = {
    simulated,
    createDonationCheckout: jest.fn().mockResolvedValue({ url: 'http://localhost:3000/soutenir/paiement-simule?session=cs_d', sessionId: 'cs_d' }),
    signEvent: jest.fn().mockReturnValue('t=1,v1=sig'),
  };
  const events = { ingest: jest.fn().mockResolvedValue(undefined) };
  const ageGate = { assertMayView18Plus: jest.fn().mockResolvedValue(undefined) };
  const blocks = { hiddenContent: jest.fn().mockResolvedValue(null), hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) };
  const messages = {
    createConversation: jest.fn().mockResolvedValue({ id: 'conv-1' }),
    sendMessage: jest.fn().mockResolvedValue({ id: 'msg-1' }),
  };
  const redis = { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn().mockResolvedValue(1) };
  const service = new DonationsService(prisma as never, provider as never, events as never, ageGate as never, blocks as never, messages as never, redis as never);
  return { prisma, provider, events, ageGate, blocks, messages, redis, service };
}

describe('DonationsService', () => {
  const OLD_ORIGIN = process.env['WEB_ORIGIN'];
  beforeAll(() => {
    process.env['WEB_ORIGIN'] = 'http://localhost:3000';
  });
  afterAll(() => {
    process.env['WEB_ORIGIN'] = OLD_ORIGIN;
  });

  describe('create (POST /donations)', () => {
    it('writes a pending donation (trimmed message), opens a ONE-OFF checkout with server-built return URLs, records the session', async () => {
      const { service, prisma, provider } = makeDeps();
      const res = await service.create('acc-fan', DTO);
      expect(prisma.donation.create).toHaveBeenCalledWith({
        data: { donorId: 'acc-fan', scope: 'project', scopeId: 'work-1', amountCents: 2000, message: 'La planche de la pluie est sublime !' },
      });
      expect(provider.createDonationCheckout).toHaveBeenCalledWith({
        donationId: 'don-1',
        amountCents: 2000,
        label: 'Soutien libre (Lames de Brume)',
        successUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?don=ok',
        cancelUrl: 'http://localhost:3000/soutenir/oeuvre/lames-de-brume?don=annule',
      });
      expect(prisma.donation.update).toHaveBeenCalledWith({ where: { id: 'don-1' }, data: { checkoutRef: 'cs_d' } });
      expect(res).toEqual({
        donation: { id: 'don-1', status: 'pending', amountCents: 2000 },
        checkoutUrl: 'http://localhost:3000/soutenir/paiement-simule?session=cs_d',
      });
    });

    it('an empty message is stored as none; a creator profile is a scope too', async () => {
      const { service, prisma, provider } = makeDeps();
      await service.create('acc-fan', { scope: 'profile', scopeId: 'acc-yuki', amountCents: 500, message: '   ' });
      expect(prisma.donation.create).toHaveBeenCalledWith({
        data: { donorId: 'acc-fan', scope: 'profile', scopeId: 'acc-yuki', amountCents: 500, message: null },
      });
      expect(provider.createDonationCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ label: 'Soutien libre (Yuki Moreau)', successUrl: 'http://localhost:3000/soutenir/profil/dr1-yuki-moreau?don=ok' }),
      );
    });

    it('visibility gates: unpublished / unknown → 404; 18+ age gate; a blocked pair → the same 404; nothing written', async () => {
      const { service, prisma, ageGate, blocks } = makeDeps();
      prisma.work.findFirst.mockResolvedValueOnce(null);
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(NotFoundException);

      prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, audienceRating: '18+' });
      ageGate.assertMayView18Plus.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(service.create('acc-fan', DTO, true)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(ageGate.assertMayView18Plus).toHaveBeenCalledWith('acc-fan', true);

      blocks.hiddenContent.mockResolvedValueOnce({ accountIds: new Set(), workIds: new Set(['work-1']), workSlugs: new Set(), illustrationIds: new Set() });
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('a work with nobody to receive it (no project) → 404; the owner cannot donate to themselves → 403', async () => {
      const { service, prisma } = makeDeps();
      prisma.work.findFirst.mockResolvedValueOnce({ ...WORK, project: null });
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.create('acc-owner', DTO)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('rate-limited per donor (each attempt opens a provider checkout): 429 past the window\'s budget, fail-closed', async () => {
      const { service, prisma, redis } = makeDeps();
      await service.create('acc-fan', DTO);
      expect(redis.incrOrThrow).toHaveBeenCalledWith('rl:donation:acc-fan');
      expect(redis.expire).toHaveBeenCalledWith('rl:donation:acc-fan', 3600);
      redis.incrOrThrow.mockResolvedValueOnce(11);
      await expect(service.create('acc-fan', DTO)).rejects.toMatchObject({ status: 429 });
      redis.incrOrThrow.mockRejectedValueOnce(new Error('redis down'));
      await expect(service.create('acc-fan', DTO)).rejects.toMatchObject({ status: 429 });
      expect(prisma.donation.create).toHaveBeenCalledTimes(1);
    });

    it('a provider failure answers a French 502 and retires the pending row (it can never be paid)', async () => {
      const { service, prisma, provider } = makeDeps();
      provider.createDonationCheckout.mockRejectedValue(new Error('stripe down'));
      await expect(service.create('acc-fan', DTO)).rejects.toBeInstanceOf(BadGatewayException);
      expect(prisma.donation.update).toHaveBeenCalledWith({ where: { id: 'don-1' }, data: { status: 'failed' } });
    });
  });

  describe('list (GET /donations)', () => {
    it('covers every scope the viewer owns (their profile + the works whose project they own), PAID only, newest first, paginated', async () => {
      const { service, prisma } = makeDeps();
      const res = await service.list('acc-owner', {});
      expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { project: { ownerId: 'acc-owner' } }, select: { id: true, title: true } });
      const where = {
        status: 'paid',
        OR: [
          { scope: 'profile', scopeId: 'acc-owner' },
          { scope: 'project', scopeId: 'work-1' },
        ],
      };
      expect(prisma.donation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where, orderBy: [{ paidAt: 'desc' }, { id: 'desc' }], take: 20 }),
      );
      expect(res.items).toEqual([
        {
          id: 'don-1',
          scope: 'project',
          scopeId: 'work-1',
          scopeTitle: 'Lames de Brume',
          amountCents: 2000,
          message: 'Continue !',
          paidAt: '2026-12-10T10:00:00.000Z',
          thankedAt: null,
          donor: { id: 'acc-fan', displayName: 'Mira Kato', slug: 'mira-k', avatar: null },
        },
      ]);
      expect(res.nextCursor).toBeNull();
    });

    it('aggregates over the CURRENT CALENDAR MONTH of paid donations: total, count, average, largest', async () => {
      const { service, prisma } = makeDeps();
      const res = await service.list('acc-owner', {});
      expect(prisma.donation.aggregate).toHaveBeenCalledWith({
        where: { status: 'paid', OR: expect.any(Array), paidAt: { gte: monthStart() } },
        _sum: { amountCents: true },
        _count: { _all: true },
        _avg: { amountCents: true },
        _max: { amountCents: true },
      });
      expect(res.stats).toEqual({ thisMonthTotalCents: 16800, count: 14, averageCents: 1200, largestCents: 5000 });

      prisma.donation.aggregate.mockResolvedValue({ _sum: { amountCents: null }, _count: { _all: 0 }, _avg: { amountCents: null }, _max: { amountCents: null } });
      expect((await service.list('acc-owner', {})).stats).toEqual({ thisMonthTotalCents: 0, count: 0, averageCents: 0, largestCents: 0 });
    });

    it('the month starts on the 1st at midnight UTC', () => {
      expect(monthStart(new Date('2026-12-14T15:00:00Z'))).toEqual(new Date('2026-12-01T00:00:00Z'));
    });

    it('one scope on request; a scope the viewer does not own → 403', async () => {
      const { service, prisma } = makeDeps();
      await service.list('acc-owner', { scope: 'project', id: 'work-1' });
      expect(prisma.donation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'paid', OR: [{ scope: 'project', scopeId: 'work-1' }] } }));
      await expect(service.list('acc-owner', { scope: 'project', id: 'work-other' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.list('acc-owner', { scope: 'profile', id: 'acc-yuki' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a full page carries the cursor of its last row; the cursor resumes after it', async () => {
      const { service, prisma } = makeDeps();
      prisma.donation.findMany.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ ...PAID, id: `don-${i}` })));
      expect((await service.list('acc-owner', {})).nextCursor).toBe('don-19');
      await service.list('acc-owner', { cursor: 'don-19' });
      expect(prisma.donation.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { id: 'don-19' }, skip: 1 }));
    });

    it('a deleted account, or a donor the owner blocked / muted / is blocked by, is served as « Anonyme »: no identity, no message', async () => {
      const { service, prisma, blocks } = makeDeps();
      blocks.hiddenAuthorIds.mockResolvedValue(new Set(['acc-blocked']));
      prisma.donation.findMany.mockResolvedValue([
        { ...PAID, id: 'don-gone', donor: { ...DONOR, deletedAt: new Date() } },
        { ...PAID, id: 'don-blocked', donorId: 'acc-blocked', donor: { ...DONOR, id: 'acc-blocked' } },
      ]);
      const { items } = await service.list('acc-owner', {});
      expect(blocks.hiddenAuthorIds).toHaveBeenCalledWith('acc-owner');
      for (const item of items) {
        expect(item.donor).toBeNull();
        expect(item.message).toBeNull();
        expect(item.amountCents).toBe(2000); // the money stays on the record
      }
    });
  });

  describe('thank (POST /donations/:id/thank)', () => {
    it('sends the message to the donor through MC-9 messaging (DM get-or-create, then send) and marks the donation thanked', async () => {
      const { service, prisma, messages } = makeDeps();
      const res = await service.thank('acc-owner', 'don-1', '  Merci beaucoup Mira !  ');
      expect(prisma.donation.updateMany).toHaveBeenCalledWith({ where: { id: 'don-1', thankedAt: null }, data: { thankedAt: expect.any(Date) } });
      expect(messages.createConversation).toHaveBeenCalledWith('acc-owner', { participantId: 'acc-fan' });
      expect(messages.sendMessage).toHaveBeenCalledWith('acc-owner', 'conv-1', { body: 'Merci beaucoup Mira !' });
      expect(res.thankedAt).toEqual(expect.any(String));
    });

    it('only the scope owner: another account gets the same 404 as an unknown or unpaid donation', async () => {
      const { service, prisma, messages } = makeDeps();
      await expect(service.thank('acc-stranger', 'don-1', 'Merci')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.donation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'don-1', status: 'paid' } }));
      prisma.donation.findFirst.mockResolvedValue(null);
      await expect(service.thank('acc-owner', 'don-1', 'Merci')).rejects.toBeInstanceOf(NotFoundException);
      expect(messages.sendMessage).not.toHaveBeenCalled();
    });

    it('once per donation: already thanked (or a concurrent thank won the claim) → 409, nothing sent', async () => {
      const { service, prisma, messages } = makeDeps();
      prisma.donation.findFirst.mockResolvedValueOnce({ ...PAID, thankedAt: new Date() });
      await expect(service.thank('acc-owner', 'don-1', 'Merci')).rejects.toBeInstanceOf(ConflictException);
      prisma.donation.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.thank('acc-owner', 'don-1', 'Merci')).rejects.toBeInstanceOf(ConflictException);
      expect(messages.sendMessage).not.toHaveBeenCalled();
    });

    it('a message that cannot be sent (DM policy, block) releases the claim and surfaces the messaging error', async () => {
      const { service, prisma, messages } = makeDeps();
      messages.createConversation.mockRejectedValue(new Error("Ce membre n'accepte que les messages de ses contacts."));
      await expect(service.thank('acc-owner', 'don-1', 'Merci')).rejects.toThrow("Ce membre n'accepte que les messages de ses contacts.");
      const claimedAt = prisma.donation.updateMany.mock.calls[0][0].data.thankedAt;
      expect(prisma.donation.updateMany).toHaveBeenLastCalledWith({ where: { id: 'don-1', thankedAt: claimedAt }, data: { thankedAt: null } });
    });
  });

  describe('paySimulated (the « paiement simulé » confirm)', () => {
    it('pushes the provider-shaped paid one-off checkout through the real webhook path', async () => {
      const { service, prisma, events, provider } = makeDeps();
      prisma.donation.findFirst.mockResolvedValue({ id: 'don-1', status: 'pending', amountCents: 2000 });
      await expect(service.paySimulated('acc-fan', 'cs_sim_x')).resolves.toBe(true);
      expect(prisma.donation.findFirst).toHaveBeenCalledWith({ where: { checkoutRef: 'cs_sim_x', donorId: 'acc-fan' } });
      const [raw, sig] = events.ingest.mock.calls[0];
      const event = JSON.parse(raw.toString());
      expect(event).toMatchObject({
        type: 'checkout.session.completed',
        data: { object: { id: 'cs_sim_x', mode: 'payment', payment_status: 'paid', amount_total: 2000, currency: 'eur', metadata: { donationId: 'don-1' } } },
      });
      expect(sig).toBe('t=1,v1=sig');
      expect(provider.signEvent).toHaveBeenCalledWith(raw.toString());
    });

    it('not one of this donor\'s donation sessions → false (the subscription path tries it); already paid → 409; never with a real provider', async () => {
      const { service, prisma } = makeDeps();
      prisma.donation.findFirst.mockResolvedValueOnce(null);
      await expect(service.paySimulated('acc-fan', 'cs_sim_x')).resolves.toBe(false);
      prisma.donation.findFirst.mockResolvedValueOnce({ id: 'don-1', status: 'paid', amountCents: 2000 });
      await expect(service.paySimulated('acc-fan', 'cs_sim_x')).rejects.toBeInstanceOf(ConflictException);
      await expect(makeDeps(false).service.paySimulated('acc-fan', 'cs_sim_x')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
