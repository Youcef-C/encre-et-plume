import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ANONYMIZED_DISPLAY_NAME,
  CONTRACTS_PAGE_SIZE,
  CONTRACT_TRANSITIONS,
  CONTRACT_TYPE_LABEL,
  type ContractDto,
  type ContractParty,
  type ContractSide,
  type ContractStatus,
  type ContractType,
  type ContractsResponse,
  type CreateContractRequest,
  type CreateContractResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesService } from '../messaging/messages.service';
import { TalentsService } from './talents.service';

const PARTY = { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } as const;
const INCLUDE = {
  // role + verified: a proposal from an editor who lost verification can no longer be signed.
  editor: { select: { ...PARTY, role: true, verified: true } },
  talent: { select: PARTY },
  events: { orderBy: [{ at: 'asc' }, { id: 'asc' }], select: { status: true, at: true, actorId: true } },
} satisfies Prisma.ContractProposalInclude;
type Row = Prisma.ContractProposalGetPayload<{ include: typeof INCLUDE }>;

// Soft-deleted accounts: their names are not served (F-14), the record itself stays.
const party = (a: Row['talent']): ContractParty =>
  a.deletedAt
    ? { id: a.id, name: ANONYMIZED_DISPLAY_NAME, slug: null, avatar: null }
    : { id: a.id, name: a.displayName, slug: a.profileSlug, avatar: a.avatar };

export function toContractDto(r: Row): ContractDto {
  return {
    id: r.id,
    houseName: r.houseName,
    editor: party(r.editor),
    talent: party(r.talent),
    terms: {
      scope: r.scope,
      contractType: r.contractType as ContractType,
      amountCents: r.amountCents,
      royaltyPct: r.royaltyBps === null ? null : r.royaltyBps / 100,
      message: r.message,
    },
    status: r.status as ContractStatus,
    createdAt: r.createdAt.toISOString(),
    signedAt: r.signedAt?.toISOString() ?? null,
    history: r.events.map((e) => ({
      status: e.status as ContractStatus,
      at: e.at.toISOString(),
      side: e.actorId === r.editorId ? 'editor' : 'talent',
    })),
  };
}

const euros = (cents: number) => `${(cents / 100).toLocaleString('fr-FR')} €`;
const percent = (bps: number) => `${(bps / 100).toLocaleString('fr-FR')} %`;

/** The text posted in the pair's conversation (MC-9): the whole offer, readable without opening the proposal. */
export function proposalMessage(r: Row): string {
  const lines = [
    `${r.houseName} vous propose un contrat : ${CONTRACT_TYPE_LABEL[r.contractType as ContractType]}.`,
    `Objet : ${r.scope}`,
    r.amountCents ? `Montant garanti : ${euros(r.amountCents)}` : null,
    r.royaltyBps ? `Droits d'auteur : ${percent(r.royaltyBps)}` : null,
    r.message ? `\n${r.message}` : null,
    '\nRetrouvez la proposition dans Mes contrats pour la négocier, la signer ou la refuser.',
  ];
  return lines.filter(Boolean).join('\n');
}

// What the OTHER party reads when a proposal moves (the actor never notifies themselves).
const MOVE_COPY: Record<ContractSide, Partial<Record<ContractStatus, (name: string) => string>>> = {
  editor: {
    negotiation: (house) => `${house} a passé la proposition de contrat en négociation`,
    declined: (house) => `${house} a retiré sa proposition de contrat`,
  },
  talent: {
    negotiation: (name) => `${name} a répondu à votre proposition de contrat`,
    signed: (name) => `${name} a signé votre proposition de contrat`,
    declined: (name) => `${name} a refusé votre proposition de contrat`,
  },
};

/**
 * PE-4 contract proposals. A verified editor proposes (routes on EditeurController, verified-editor gate);
 * the talent answers from /me/contracts (session only). Every read and move is scoped to the caller's side
 * of the proposal, so someone else's id answers the same 404. Moves follow CONTRACT_TRANSITIONS: only the
 * talent signs, each move is a conditional update plus an appended ContractEvent in one transaction, and the
 * other party is always notified. Terms only: no money moves here (a future payout goes through the MR seam).
 */
@Injectable()
export class ContractsService {
  private readonly logger = new Logger(ContractsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly talents: TalentsService,
    private readonly notifications: NotificationsService,
    private readonly messages: MessagesService,
  ) {}

  async propose(editorId: string, dto: CreateContractRequest): Promise<CreateContractResponse> {
    const { talentId, terms } = dto;
    const scope = terms.scope.trim();
    // 0 € / 0 % is no term at all: stored as null, like an empty field.
    const amountCents = terms.amountCents || null;
    const royaltyBps = Math.round((terms.royaltyPct ?? 0) * 100) || null;
    if (!scope) throw new BadRequestException("Précisez l'objet du contrat.");
    if (!amountCents && !royaltyBps) throw new BadRequestException("Indiquez un montant garanti ou un taux de droits d'auteur.");
    await this.talents.assertEligible(editorId, talentId);

    // There is no house entity: the name comes from the editor's approved verification (PE-1 / AD-3).
    const [house, me] = await Promise.all([
      this.prisma.editorVerificationRequest.findFirst({
        where: { accountId: editorId, status: 'approved' },
        orderBy: { decidedAt: 'desc' },
        select: { houseName: true },
      }),
      this.prisma.account.findUnique({ where: { id: editorId }, select: { displayName: true } }),
    ]);
    const houseName = house?.houseName ?? me?.displayName ?? '';

    let row: Row;
    try {
      row = await this.prisma.contractProposal.create({
        data: {
          editorId, talentId, houseName, scope, contractType: terms.contractType, amountCents, royaltyBps,
          message: terms.message?.trim() || null,
          events: { create: { status: 'proposed', actorId: editorId } },
        },
        include: INCLUDE,
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Une proposition est déjà en cours avec cette personne.');
      throw e;
    }

    await this.notify({
      recipientId: talentId, type: 'contract', refId: row.id, sourceUserId: editorId, message: `${houseName} vous propose un contrat`,
    });
    return { ...toContractDto(row), conversationId: await this.postToConversation(row) };
  }

  /**
   * MC-9: the offer also lands in the pair's conversation, under the talent's message settings and blocks
   * (never forced). Best-effort after commit: a refusal (contacts-only messages, rate limit) leaves the
   * notification and Mes contrats as the channel, and never undoes the proposal.
   */
  private async postToConversation(row: Row): Promise<string | null> {
    try {
      const conv = await this.messages.createConversation(row.editorId, { participantId: row.talentId });
      await this.messages.sendMessage(row.editorId, conv.id, { body: proposalMessage(row) });
      return conv.id;
    } catch (e) {
      this.logger.warn(`contract ${row.id} not posted to messaging (${e instanceof HttpException ? e.getStatus() : 'error'})`);
      return null;
    }
  }

  /**
   * After commit, best-effort: a failed notification is logged, never a 500 on a move that already happened.
   * A block placed after the proposal (either way) silences it: the move stands, nobody is pinged.
   */
  private async notify(n: Parameters<NotificationsService['create']>[0]): Promise<void> {
    try {
      const from = n.sourceUserId;
      const blocked = from
        ? await this.prisma.userBlock.findFirst({
            where: {
              kind: 'block',
              OR: [
                { blockerId: n.recipientId, blockedId: from },
                { blockerId: from, blockedId: n.recipientId },
              ],
            },
            select: { id: true },
          })
        : null;
      if (!blocked) await this.notifications.create(n);
    } catch (e) {
      this.logger.warn(`contract ${n.refId} notification not sent (${e instanceof Error ? e.name : 'error'})`);
    }
  }

  async list(side: ContractSide, accountId: string, rawPage?: unknown): Promise<ContractsResponse> {
    const page = Math.max(1, Math.floor(Number(rawPage)) || 1);
    const where = side === 'editor' ? { editorId: accountId } : { talentId: accountId };
    const [rows, total] = await Promise.all([
      this.prisma.contractProposal.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * CONTRACTS_PAGE_SIZE,
        take: CONTRACTS_PAGE_SIZE,
      }),
      this.prisma.contractProposal.count({ where }),
    ]);
    return { items: rows.map(toContractDto), total, page, pageSize: CONTRACTS_PAGE_SIZE };
  }

  async transition(id: string, actorId: string, side: ContractSide, to: ContractStatus): Promise<ContractDto> {
    const row = await this.prisma.contractProposal.findFirst({
      where: side === 'editor' ? { id, editorId: actorId } : { id, talentId: actorId },
      include: INCLUDE,
    });
    if (!row) throw new NotFoundException('Proposition introuvable.');
    const from = row.status as ContractStatus;
    const allowed = CONTRACT_TRANSITIONS[from]?.[to];
    if (!allowed) throw new ConflictException("Ce changement de statut n'est pas possible.");
    if (!allowed.includes(side)) throw new ForbiddenException('Seule la personne à qui la proposition est adressée peut la signer.');
    if (to === 'signed' && (row.editor.deletedAt || row.editor.role !== 'editor' || !row.editor.verified)) {
      throw new ConflictException("Cette proposition n'est plus valable.");
    }

    const at = new Date();
    const signedAt = to === 'signed' ? at : row.signedAt;
    await this.prisma.$transaction(async (tx) => {
      // Conditional on the status read above: a concurrent move wins and this one appends nothing.
      const moved = await tx.contractProposal.updateMany({
        where: { id, status: from },
        data: { status: to, updatedAt: at, ...(to === 'signed' ? { signedAt: at } : {}) },
      });
      if (moved.count !== 1) throw new ConflictException('La proposition vient de changer. Rechargez la page.');
      await tx.contractEvent.create({ data: { contractId: id, status: to, actorId, at } });
    });

    const toEditor = side === 'talent';
    await this.notify({
      recipientId: toEditor ? row.editorId : row.talentId,
      type: toEditor ? 'contract_reply' : 'contract',
      refId: id,
      sourceUserId: actorId,
      message: MOVE_COPY[side][to]!(toEditor ? party(row.talent).name : row.houseName),
    });
    return toContractDto({ ...row, status: to, signedAt, events: [...row.events, { status: to, at, actorId }] });
  }
}
