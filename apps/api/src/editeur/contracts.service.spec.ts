import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ContractsService, proposalMessage } from './contracts.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TalentsService } from './talents.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { MessagesService } from '../messaging/messages.service';

const ED = 'ed-1';
const TA = 'ta-1';
const party = (id: string, name: string, over = {}) => ({ id, displayName: name, profileSlug: name.toLowerCase(), avatar: null, deletedAt: null, ...over });
const row = (over: Record<string, unknown> = {}) => ({
  id: 'c1', editorId: ED, talentId: TA, houseName: 'Maison Kodama', scope: 'Les Marées, tomes 1 à 3', contractType: 'edition',
  amountCents: 300000, royaltyBps: 850, currency: 'eur', message: 'Votre trait nous parle.', status: 'proposed',
  createdAt: new Date('2026-12-01T10:00:00Z'), updatedAt: new Date('2026-12-01T10:00:00Z'), signedAt: null,
  editor: { ...party(ED, 'Kana'), role: 'editor', verified: true },
  talent: party(TA, 'Yuki'),
  events: [{ status: 'proposed', at: new Date('2026-12-01T10:00:00Z'), actorId: ED }],
  ...over,
});
const terms = (over = {}) => ({ scope: '  Les Marées, tomes 1 à 3 ', contractType: 'edition' as const, amountCents: 300000, royaltyPct: 8.5, message: ' Votre trait nous parle. ', ...over });

function build(found: ReturnType<typeof row> | null = row()) {
  const tx = {
    contractProposal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    contractEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    contractProposal: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(found),
      findMany: jest.fn().mockResolvedValue([row()]),
      count: jest.fn().mockResolvedValue(1),
    },
    editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue({ houseName: 'Maison Kodama' }) },
    userBlock: { findFirst: jest.fn().mockResolvedValue(null) },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Kana' }) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const talents = { assertEligible: jest.fn().mockResolvedValue(undefined) };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const messages = {
    createConversation: jest.fn().mockResolvedValue({ id: 'conv-1' }),
    sendMessage: jest.fn().mockResolvedValue({}),
  };
  const service = new ContractsService(
    prisma as unknown as PrismaService,
    talents as unknown as TalentsService,
    notifications as unknown as NotificationsService,
    messages as unknown as MessagesService,
  );
  return { prisma, tx, talents, notifications, messages, service };
}

describe('ContractsService.propose (PE-4)', () => {
  it('creates the proposal with its first history entry, notifies the talent and posts it in their conversation', async () => {
    const { service, prisma, talents, notifications, messages } = build();
    const r = await service.propose(ED, { talentId: TA, terms: terms() });
    expect(talents.assertEligible).toHaveBeenCalledWith(ED, TA);
    expect(prisma.editorVerificationRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accountId: ED, status: 'approved' } }),
    );
    expect(prisma.contractProposal.create.mock.calls[0][0].data).toEqual({
      editorId: ED, talentId: TA, houseName: 'Maison Kodama', scope: 'Les Marées, tomes 1 à 3', contractType: 'edition',
      amountCents: 300000, royaltyBps: 850, message: 'Votre trait nous parle.',
      events: { create: { status: 'proposed', actorId: ED } },
    });
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: TA, type: 'contract', refId: 'c1', sourceUserId: ED, message: 'Maison Kodama vous propose un contrat',
    });
    expect(messages.createConversation).toHaveBeenCalledWith(ED, { participantId: TA });
    expect(messages.sendMessage).toHaveBeenCalledWith(ED, 'conv-1', { body: expect.stringContaining("Contrat d'édition") });
    expect(r).toMatchObject({ id: 'c1', status: 'proposed', conversationId: 'conv-1', terms: { royaltyPct: 8.5, amountCents: 300000 } });
  });

  it('needs a guaranteed amount or a royalty rate, checked before anything else', async () => {
    const { service, prisma, talents } = build();
    await expect(service.propose(ED, { talentId: TA, terms: terms({ amountCents: null, royaltyPct: 0 }) })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.propose(ED, { talentId: TA, terms: terms({ scope: '   ' }) })).rejects.toBeInstanceOf(BadRequestException);
    expect(talents.assertEligible).not.toHaveBeenCalled();
    expect(prisma.contractProposal.create).not.toHaveBeenCalled();
  });

  it('only a talent the radar would show this editor can receive one (404, nothing written)', async () => {
    const { service, prisma, talents, notifications } = build();
    talents.assertEligible.mockRejectedValue(new NotFoundException('Talent introuvable.'));
    await expect(service.propose(ED, { talentId: TA, terms: terms() })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contractProposal.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('falls back to the editor name when no approved verification names the house', async () => {
    const { service, prisma } = build();
    prisma.editorVerificationRequest.findFirst.mockResolvedValue(null);
    await service.propose(ED, { talentId: TA, terms: terms() });
    expect(prisma.contractProposal.create.mock.calls[0][0].data.houseName).toBe('Kana');
  });

  it('a second open proposal to the same talent is a 409 (the partial unique index)', async () => {
    const { service, prisma, notifications } = build();
    prisma.contractProposal.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(service.propose(ED, { talentId: TA, terms: terms() })).rejects.toBeInstanceOf(ConflictException);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('a conversation the talent refuses does not undo the proposal: the notification is the channel', async () => {
    const { service, notifications, messages } = build();
    messages.createConversation.mockRejectedValue(new BadRequestException("Ce membre n'accepte que les messages de ses contacts."));
    const r = await service.propose(ED, { talentId: TA, terms: terms() });
    expect(r).toMatchObject({ id: 'c1', conversationId: null });
    expect(notifications.create).toHaveBeenCalled();
  });
});

describe('ContractsService.transition (PE-4)', () => {
  it('scopes the lookup to the caller side: someone else gets the same 404', async () => {
    const { service, prisma } = build(null);
    await expect(service.transition('c1', 'stranger', 'talent', 'declined')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contractProposal.findFirst.mock.calls[0][0].where).toEqual({ id: 'c1', talentId: 'stranger' });
    await expect(service.transition('c1', 'stranger', 'editor', 'declined')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contractProposal.findFirst.mock.calls[1][0].where).toEqual({ id: 'c1', editorId: 'stranger' });
  });

  it('the editor can never sign: signing is the talent acceptance', async () => {
    const { service, tx } = build(row({ status: 'negotiation' }));
    await expect(service.transition('c1', ED, 'editor', 'signed')).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a move off the allowed path (409), terminal states included', async () => {
    for (const [from, to] of [['proposed', 'signed'], ['signed', 'declined'], ['declined', 'negotiation'], ['negotiation', 'negotiation']]) {
      const { service, tx } = build(row({ status: from }));
      await expect(service.transition('c1', TA, 'talent', to as never)).rejects.toBeInstanceOf(ConflictException);
      expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
    }
  });

  it('the talent signs: conditional update + appended event in one transaction, the editor is told', async () => {
    const { service, tx, notifications } = build(row({ status: 'negotiation', events: [
      { status: 'proposed', at: new Date('2026-12-01T10:00:00Z'), actorId: ED },
      { status: 'negotiation', at: new Date('2026-12-02T10:00:00Z'), actorId: TA },
    ] }));
    const r = await service.transition('c1', TA, 'talent', 'signed');
    const upd = tx.contractProposal.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 'c1', status: 'negotiation' });
    expect(upd.data).toMatchObject({ status: 'signed', signedAt: expect.any(Date) });
    expect(tx.contractEvent.create).toHaveBeenCalledWith({ data: { contractId: 'c1', status: 'signed', actorId: TA, at: upd.data.signedAt } });
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: ED, type: 'contract_reply', refId: 'c1', sourceUserId: TA, message: 'Yuki a signé votre proposition de contrat',
    });
    expect(r.status).toBe('signed');
    expect(r.signedAt).not.toBeNull();
    expect(r.history.map((h) => `${h.status}:${h.side}`)).toEqual(['proposed:editor', 'negotiation:talent', 'signed:talent']);
  });

  it('a concurrent move wins: the loser gets a 409 and appends nothing', async () => {
    const { service, tx, notifications } = build(row({ status: 'proposed' }));
    tx.contractProposal.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.transition('c1', TA, 'talent', 'negotiation')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.contractEvent.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('a proposal from an editor who lost verification can no longer be signed', async () => {
    const { service, tx } = build(row({ status: 'negotiation', editor: { ...party(ED, 'Kana'), role: 'editor', verified: false } }));
    await expect(service.transition('c1', TA, 'talent', 'signed')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
  });

  it('the editor withdraws (declined) and the talent is told, never silently', async () => {
    const { service, notifications } = build(row({ status: 'proposed' }));
    const r = await service.transition('c1', ED, 'editor', 'declined');
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: TA, type: 'contract', refId: 'c1', sourceUserId: ED, message: 'Maison Kodama a retiré sa proposition de contrat',
    });
    expect(r.signedAt).toBeNull();
  });
});

describe('ContractsService notifications (PE-4 leftovers)', () => {
  it('a failing notification never undoes or fails the move', async () => {
    const { service, notifications } = build(row({ status: 'proposed' }));
    notifications.create.mockRejectedValue(new Error('redis down'));
    await expect(service.transition('c1', ED, 'editor', 'declined')).resolves.toMatchObject({ status: 'declined' });
  });

  it('a block placed after the proposal silences the notification, the editor can still withdraw', async () => {
    const { service, prisma, notifications } = build(row({ status: 'proposed' }));
    prisma.userBlock.findFirst.mockResolvedValue({ id: 'b1' });
    await expect(service.transition('c1', ED, 'editor', 'declined')).resolves.toMatchObject({ status: 'declined' });
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('the talent reply does not claim a wish to negotiate', async () => {
    const { service, notifications } = build(row({ status: 'proposed' }));
    await service.transition('c1', TA, 'talent', 'negotiation');
    expect(notifications.create.mock.calls[0][0].message).not.toMatch(/négocier/);
  });

  it('0 € and 0 % are no terms: stored as null, and a lone zero does not satisfy the money rule', async () => {
    const { service, prisma } = build();
    await service.propose(ED, { talentId: TA, terms: terms({ amountCents: 0, royaltyPct: 8 }) });
    expect(prisma.contractProposal.create.mock.calls[0][0].data).toMatchObject({ amountCents: null, royaltyBps: 800 });
    await expect(service.propose(ED, { talentId: TA, terms: terms({ amountCents: 0, royaltyPct: 0 }) })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ContractsService.list (PE-4)', () => {
  it('pages the caller own side, newest first, and hides a deleted party name', async () => {
    const { service, prisma } = build();
    prisma.contractProposal.findMany.mockResolvedValue([row({ talent: party(TA, 'Yuki', { deletedAt: new Date() }) })]);
    const r = await service.list('editor', ED, '2');
    const q = prisma.contractProposal.findMany.mock.calls[0][0];
    expect(q).toMatchObject({ where: { editorId: ED }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 20, take: 20 });
    expect(prisma.contractProposal.count).toHaveBeenCalledWith({ where: { editorId: ED } });
    expect(r).toMatchObject({ total: 1, page: 2, pageSize: 20 });
    expect(r.items[0]!.talent).toEqual({ id: TA, name: 'Utilisateur supprimé', slug: null, avatar: null });
    expect(r.items[0]!.history).toEqual([{ status: 'proposed', at: '2026-12-01T10:00:00.000Z', side: 'editor' }]);
    await service.list('talent', TA, undefined);
    expect(prisma.contractProposal.findMany.mock.calls[1][0]).toMatchObject({ where: { talentId: TA }, skip: 0 });
  });
});

describe('proposalMessage (PE-4)', () => {
  it('states the house, the type, the scope and the money terms in French, without em dash or middle dot', () => {
    const m = proposalMessage(row() as never);
    expect(m).toContain("Maison Kodama vous propose un contrat : Contrat d'édition.");
    expect(m).toContain('Objet : Les Marées, tomes 1 à 3');
    expect(m).toMatch(/Montant garanti : 3\s000 €/);
    expect(m).toContain("Droits d'auteur : 8,5 %");
    expect(m).toContain('Votre trait nous parle.');
    expect(m).not.toMatch(/[—·]/);
  });

  it('omits the terms that were not offered', () => {
    const m = proposalMessage(row({ amountCents: null, message: null }) as never);
    expect(m).not.toContain('Montant garanti');
    expect(m).toContain("Droits d'auteur");
  });
});
