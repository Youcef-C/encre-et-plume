import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ContractsService, proposalMessage, requiredSigners, toContractDto } from './contracts.service';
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
  workId: null, work: null, signatures: [],
  ...over,
});
const talentScope = (id: string) => ({ OR: [{ talentId: id }, { work: { creators: { some: { accountId: id } } } }] });
const CO = 'co-1';
const FORMER = 'old-1';
const creator = (id: string, name: string, retiredAt: Date | null = null) => ({ accountId: id, retiredAt, account: party(id, name) });
/** CS-11: a title Yuki shares with Mira; its rights-holders as the include loads them (former co-authors included). */
const sharedWork = (over = {}) => ({
  id: 'w1', title: 'Les Marées', slug: 'les-marees',
  creators: [creator(TA, 'Yuki'), creator(CO, 'Mira')],
  ...over,
});
const ALL = { publication: true, promotion: true, concours: true, espace_editeurs: true };
/** A RightsState as rightsStatusMany returns it: version 2, every rights-holder accepted. */
const rightsState = (pending: string[] = []) => ({
  agreement: { id: 'ag-2', workId: 'w1', version: 2, ownershipModel: 'equal', soleOwnerId: null, clauses: ALL, notes: null, soleOwner: null, createdBy: { displayName: 'Yuki' }, createdAt: new Date(), createdById: TA, consents: [] },
  holders: [], solo: false, pending, notRequired: [],
});
const terms = (over = {}) => ({ scope: '  Les Marées, tomes 1 à 3 ', contractType: 'edition' as const, amountCents: 300000, royaltyPct: 8.5, message: ' Votre trait nous parle. ', ...over });

function build(found: ReturnType<typeof row> | null = row()) {
  const tx = {
    contractProposal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    contractEvent: { create: jest.fn().mockResolvedValue({}) },
    contractSignature: { createMany: jest.fn().mockResolvedValue({ count: 1 }), findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'negotiation' }]),
    // CS-11: the signer set re-read under the lock (rights-holders + the talent's account).
    workCreator: { findMany: jest.fn().mockResolvedValue([{ accountId: TA }, { accountId: CO }]) },
    account: { findUnique: jest.fn().mockResolvedValue({ id: TA, deletedAt: null }) },
  };
  const prisma = {
    contractProposal: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(found),
      findMany: jest.fn().mockResolvedValue([row()]),
      count: jest.fn().mockResolvedValue(1),
    },
    publisherHouse: { findUnique: jest.fn().mockResolvedValue(null) }, // Task 35: no house row, the approved request's name
    editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue({ houseName: 'Maison Kodama' }) },
    work: { findFirst: jest.fn().mockResolvedValue(null) },
    userBlock: { findFirst: jest.fn().mockResolvedValue(null) },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Kana' }) },
    // CS-11 rightsStatusMany (the page's rights bases): none by default.
    workCreator: { findMany: jest.fn().mockResolvedValue([]) },
    rightsAgreement: { findMany: jest.fn().mockResolvedValue([]) },
    rightsConsent: { findMany: jest.fn().mockResolvedValue([]) },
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

  it('Task 35: a proposal is sent under the house\'s current name (a validated rename included)', async () => {
    const { service, prisma } = build();
    prisma.publisherHouse.findUnique.mockResolvedValue({ name: 'Kodama Manga' });
    await service.propose(ED, { talentId: TA, terms: terms() });
    expect(prisma.contractProposal.create.mock.calls[0][0].data.houseName).toBe('Kodama Manga');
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
    expect(prisma.contractProposal.findFirst.mock.calls[0][0].where).toEqual({ id: 'c1', ...talentScope('stranger') });
    await expect(service.transition('c1', 'stranger', 'editor', 'declined')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.contractProposal.findFirst.mock.calls[1][0].where).toEqual({ id: 'c1', editorId: 'stranger' });
  });

  it('the editor can never sign: signing is the talent acceptance', async () => {
    const { service, tx } = build(row({ status: 'negotiation' }));
    await expect(service.transition('c1', ED, 'editor', 'signed')).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a move off the allowed path (409), terminal states included', async () => {
    for (const [from, to] of [['void', 'signed'], ['signed', 'declined'], ['declined', 'negotiation'], ['negotiation', 'negotiation']]) {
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

  it('the talent signs straight from « Proposé », without negotiating first (owner 2026-12-15); the editor still never signs', async () => {
    const { service, tx, notifications } = build(row({ status: 'proposed' }));
    await expect(service.transition('c1', ED, 'editor', 'signed')).rejects.toBeInstanceOf(ForbiddenException);
    const r = await service.transition('c1', TA, 'talent', 'signed');
    const upd = tx.contractProposal.updateMany.mock.calls[0][0];
    expect(upd).toMatchObject({ where: { id: 'c1', status: 'proposed' }, data: { status: 'signed', signedAt: expect.any(Date) } });
    expect(tx.contractEvent.create).toHaveBeenCalledWith({ data: { contractId: 'c1', status: 'signed', actorId: TA, at: upd.data.signedAt } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ED, message: 'Yuki a signé votre proposition de contrat' }));
    expect(r.history.map((h) => `${h.status}:${h.side}`)).toEqual(['proposed:editor', 'signed:talent']);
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

  it('Task 22: a proposal an admin made from the publisher space can be signed (admins hold the publisher power)', async () => {
    const { service, tx } = build(row({ status: 'negotiation', editor: { ...party(ED, 'Kana'), role: 'admin', verified: false } }));
    await service.transition('c1', TA, 'talent', 'signed');
    expect(tx.contractProposal.updateMany).toHaveBeenCalled();
  });

  it('Task 22: a proposal from a demoted account (no longer editor or admin) can no longer be signed', async () => {
    const { service, tx } = build(row({ status: 'negotiation', editor: { ...party(ED, 'Kana'), role: 'utilisateur', verified: true } }));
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
    expect(r.items[0]!.history).toEqual([{ status: 'proposed', at: '2026-12-01T10:00:00.000Z', side: 'editor', actorId: ED }]);
    await service.list('talent', TA, undefined);
    expect(prisma.contractProposal.findMany.mock.calls[1][0]).toMatchObject({ where: talentScope(TA), skip: 0 });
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

describe('CS-11 (owner 2026-12-15): an erased co-author stays a part owner, never asked to sign', () => {
  const GONE = 'gone-1';
  const erased = (id: string, deletedAt: Date) => ({ accountId: id, retiredAt: deletedAt, account: party(id, 'Utilisateur supprimé', { profileSlug: `deleted-${id}`, deletedAt }) });
  const SIGNED = new Date('2026-12-10T10:00:00Z');

  it('an open proposal lists their part as held by a deleted account; the signers stay the live rights-holders', () => {
    const r = row({ status: 'negotiation', workId: 'w1', work: sharedWork({ creators: [creator(TA, 'Yuki'), creator(CO, 'Mira'), erased(GONE, new Date('2026-12-05T10:00:00Z'))] }) });
    expect(toContractDto(r as never).cosigners).toEqual([
      { party: { id: TA, name: 'Yuki', slug: 'yuki', avatar: null }, signedAt: null },
      { party: { id: CO, name: 'Mira', slug: 'mira', avatar: null }, signedAt: null },
      { party: { id: GONE, name: 'Utilisateur supprimé', slug: null, avatar: null }, signedAt: null, erased: true },
    ]);
  });

  it('one live rights-holder and an erased co-author: the talent signs alone, the erased part is still listed', () => {
    const r = row({ status: 'proposed', workId: 'w1', work: sharedWork({ creators: [creator(TA, 'Yuki'), erased(GONE, new Date('2026-12-05T10:00:00Z'))] }) });
    expect(toContractDto(r as never).cosigners.map((c) => [c.party.id, c.signedAt, c.erased ?? false])).toEqual([[TA, null, false], [GONE, null, true]]);
  });

  it('a co-author who signed, then was erased, reads as signed under « Utilisateur supprimé »', () => {
    const at = new Date('2026-12-04T10:00:00Z');
    const gone = erased(GONE, new Date('2026-12-05T10:00:00Z'));
    const r = row({ status: 'negotiation', workId: 'w1', work: sharedWork({ creators: [creator(TA, 'Yuki'), creator(CO, 'Mira'), gone] }), signatures: [{ accountId: GONE, signedAt: at, account: gone.account }] });
    expect(toContractDto(r as never).cosigners[2]).toEqual({ party: { id: GONE, name: 'Utilisateur supprimé', slug: null, avatar: null }, signedAt: at.toISOString(), erased: true });
  });

  it('the signed record keeps the parts held by accounts deleted BEFORE the signature, never an account erased later', () => {
    const r = row({
      status: 'signed', signedAt: SIGNED, workId: 'w1',
      work: sharedWork({ creators: [creator(TA, 'Yuki'), creator(CO, 'Mira'), erased(GONE, new Date('2026-12-05T10:00:00Z')), erased('later-1', new Date('2026-12-20T10:00:00Z'))] }),
      signatures: [
        { accountId: TA, signedAt: new Date('2026-12-09T10:00:00Z'), account: party(TA, 'Yuki') },
        { accountId: CO, signedAt: SIGNED, account: party(CO, 'Mira') },
      ],
    });
    expect(toContractDto(r as never).cosigners.map((c) => [c.party.id, c.signedAt !== null, c.erased ?? false])).toEqual([[TA, true, false], [CO, true, false], [GONE, false, true]]);
  });

  it('the proposal loads every credited co-author, erased ones included; the signer set re-read under the lock stays live-only', async () => {
    const { service, prisma, tx } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    await service.list('talent', TA);
    expect(prisma.contractProposal.findMany.mock.calls[0][0].include.work.select.creators.where).toBeUndefined();
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: TA }]);
    await service.transition('c1', TA, 'talent', 'signed');
    expect(tx.workCreator.findMany.mock.calls[0][0].where).toEqual({ workId: 'w1', account: { deletedAt: null } });
  });
});

describe('CS-11: a contract on a shared title binds the whole group', () => {
  it('ties the proposal to a public work of the talent, and asks every other co-author for their signature', async () => {
    const { service, prisma, notifications } = build();
    await expect(service.propose(ED, { talentId: TA, terms: terms(), workId: 'w-x' })).rejects.toBeInstanceOf(NotFoundException);
    // CS-11: a title its group withdrew from the editor space cannot be bound either.
    expect(prisma.work.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'w-x', creators: { some: { accountId: TA, retiredAt: null } }, moderationStatus: 'visible', NOT: { rightsOptOuts: { has: 'espace_editeurs' } } });
    expect(prisma.contractProposal.create).not.toHaveBeenCalled();

    prisma.work.findFirst.mockResolvedValue({ id: 'w1', title: 'Les Marées', creators: [{ accountId: TA }, { accountId: CO }] });
    prisma.contractProposal.create.mockResolvedValue(row({ workId: 'w1', work: sharedWork() }));
    await service.propose(ED, { talentId: TA, terms: terms(), workId: 'w1' });
    expect(prisma.contractProposal.create.mock.calls[0][0].data).toMatchObject({ workId: 'w1' });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: CO, type: 'contract', refId: 'c1', message: expect.stringContaining('votre signature est nécessaire') }));
  });

  it('shows the title, its rights base and who still has to sign, a former co-author included', () => {
    const work3 = sharedWork({ creators: [creator(TA, 'Yuki'), creator(CO, 'Mira'), creator(FORMER, 'Léa', new Date())] });
    const r = row({ status: 'negotiation', workId: 'w1', work: work3, signatures: [{ accountId: TA, signedAt: new Date('2026-12-03T10:00:00Z'), account: party(TA, 'Yuki') }] });
    const { work, cosigners } = toContractDto(r as never, rightsState() as never);
    expect(work).toEqual({ id: 'w1', title: 'Les Marées', slug: 'les-marees', rights: { version: 2, ownershipModel: 'equal', soleOwnerName: null, clauses: ALL, complete: true } });
    expect(cosigners.map((c) => [c.party.name, c.signedAt, c.former ?? false])).toEqual([['Yuki', '2026-12-03T10:00:00.000Z', false], ['Mira', null, false], ['Léa', null, true]]);
    expect(toContractDto(r as never, rightsState(['old-1']) as never).work?.rights?.complete).toBe(false);
    expect(toContractDto(row() as never)).toMatchObject({ work: null, cosigners: [] });
  });

  it("the talent's signature alone does not sign a shared title: it is recorded, the contract stays open", async () => {
    const { service, tx, notifications, prisma } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: TA }]);
    await service.transition('c1', TA, 'talent', 'signed');
    expect(tx.$queryRaw).toHaveBeenCalled(); // the contract row is locked: two last signatures never miss each other
    expect(tx.contractSignature.createMany).toHaveBeenCalledWith({ data: [{ contractId: 'c1', accountId: TA, signedAt: expect.any(Date) }], skipDuplicates: true });
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
    expect(tx.contractEvent.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
    expect(prisma.contractProposal.findFirst).toHaveBeenCalledTimes(2); // re-read with the new signature
  });

  it('every rights-holder signs (former co-authors too); one rights-holder signs alone; an erased account is out', () => {
    const talent = { id: TA, deletedAt: null };
    expect(requiredSigners(talent, [TA, CO, FORMER])).toEqual([TA, CO, FORMER]);
    expect(requiredSigners(talent, [CO])).toEqual([TA, CO]);
    expect(requiredSigners(talent, [TA])).toBeNull();
    expect(requiredSigners(talent, null)).toBeNull();
    expect(requiredSigners({ id: TA, deletedAt: new Date() }, [CO])).toBeNull();
  });

  it('the signer set is re-read under the lock: a former co-author holds the contract open until they sign', async () => {
    const { service, tx } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.workCreator.findMany.mockResolvedValue([{ accountId: TA }, { accountId: CO }, { accountId: FORMER }]);
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: TA }, { accountId: CO }]);
    await service.transition('c1', CO, 'talent', 'signed');
    expect(tx.workCreator.findMany.mock.calls[0][0].where).toEqual({ workId: 'w1', account: { deletedAt: null } });
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled();
    // …and once an account is erased, the remaining rights-holders who all signed complete it on the next signature.
    tx.workCreator.findMany.mockResolvedValue([{ accountId: TA }, { accountId: CO }]);
    await service.transition('c1', TA, 'talent', 'signed');
    expect(tx.contractProposal.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'signed' });
  });

  it("the addressee's account erased and one rights-holder left: nobody can sign, the proposal is closed as void and the editor told", async () => {
    const { service, tx, notifications } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.account.findUnique.mockResolvedValue({ id: TA, deletedAt: new Date() });
    tx.workCreator.findMany.mockResolvedValue([{ accountId: CO }]); // the talent's credit went with the erasure
    // The editor's notice fails after commit: the answer is still the 409, never a 500.
    notifications.create.mockRejectedValue(new Error('db hiccup'));
    await expect(service.transition('c1', CO, 'talent', 'signed')).rejects.toThrow('Proposition close : compte supprimé.');
    expect(tx.contractSignature.createMany).not.toHaveBeenCalled(); // one co-author never signs alone for the addressee
    // Recorded as itself: status void, the platform's event (no actor, never the person who tried) with its reason.
    expect(tx.contractProposal.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', status: { in: ['proposed', 'negotiation'] } }, data: { status: 'void', updatedAt: expect.any(Date) } });
    expect(tx.contractEvent.create).toHaveBeenCalledWith({ data: { contractId: 'c1', status: 'void', actorId: null, reason: 'account_erased', at: expect.any(Date) } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ED, type: 'contract_reply', message: 'Proposition close : compte supprimé (« Les Marées »)' }));
  });

  it('a void reads as the platform in the history: « system », its reason, no person', () => {
    const dto = toContractDto(row({ status: 'void', events: [
      { status: 'proposed', at: new Date('2026-12-01T10:00:00Z'), actorId: ED, reason: null },
      { status: 'void', at: new Date('2026-12-05T10:00:00Z'), actorId: null, reason: 'account_erased' },
    ] }) as never);
    expect(dto.history[1]).toEqual({ status: 'void', at: '2026-12-05T10:00:00.000Z', side: 'system', reason: 'account_erased' });
  });

  it('erased addressee but two rights-holders left: they sign between them', async () => {
    const { service, tx } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.account.findUnique.mockResolvedValue({ id: TA, deletedAt: new Date() });
    tx.workCreator.findMany.mockResolvedValue([{ accountId: CO }, { accountId: FORMER }]);
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: CO }, { accountId: FORMER }]);
    await service.transition('c1', CO, 'talent', 'signed');
    expect(tx.contractProposal.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'signed' });
  });

  it('the last co-author to sign signs the contract (status, event, editor told)', async () => {
    const { service, tx, notifications } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: TA }, { accountId: CO }]);
    await service.transition('c1', CO, 'talent', 'signed');
    expect(tx.contractProposal.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'c1', status: 'negotiation' }, data: { status: 'signed' } });
    expect(tx.contractEvent.create).toHaveBeenCalledWith({ data: { contractId: 'c1', status: 'signed', actorId: CO, at: expect.any(Date) } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ED, type: 'contract_reply', sourceUserId: CO }));
  });

  it('a shared title is signed straight from « Proposé » too: every rights-holder still signs (owner 2026-12-15)', async () => {
    const { service, tx } = build(row({ status: 'proposed', workId: 'w1', work: sharedWork() }));
    tx.$queryRaw.mockResolvedValue([{ status: 'proposed' }]);
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: CO }]);
    await service.transition('c1', CO, 'talent', 'signed');
    expect(tx.contractSignature.createMany).toHaveBeenCalledWith({ data: [{ contractId: 'c1', accountId: CO, signedAt: expect.any(Date) }], skipDuplicates: true });
    expect(tx.contractProposal.updateMany).not.toHaveBeenCalled(); // the talent has not signed yet
    tx.contractSignature.findMany.mockResolvedValue([{ accountId: CO }, { accountId: TA }]);
    await service.transition('c1', TA, 'talent', 'signed');
    expect(tx.contractProposal.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'c1', status: 'proposed' }, data: { status: 'signed' } });
  });

  it('a signature on a contract that just closed is refused', async () => {
    const { service, tx } = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    tx.$queryRaw.mockResolvedValue([{ status: 'declined' }]);
    await expect(service.transition('c1', CO, 'talent', 'signed')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.contractSignature.createMany).not.toHaveBeenCalled();
  });

  it('a co-author never negotiates in the talent place, but may refuse, which closes it (the editor is told)', async () => {
    const neg = build(row({ status: 'proposed', workId: 'w1', work: sharedWork() }));
    await expect(neg.service.transition('c1', CO, 'talent', 'negotiation')).rejects.toBeInstanceOf(ForbiddenException);
    const dec = build(row({ status: 'negotiation', workId: 'w1', work: sharedWork() }));
    await dec.service.transition('c1', CO, 'talent', 'declined');
    expect(dec.tx.contractProposal.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'declined' });
    expect(dec.notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ED, message: 'Mira a refusé votre proposition de contrat' }));
  });
});
