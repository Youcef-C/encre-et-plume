import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ANONYMIZED_DISPLAY_NAME,
  CONTRACTS_PAGE_SIZE,
  CONTRACT_TRANSITIONS,
  CONTRACT_TYPE_LABEL,
  type ContractCosigner,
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
import { voidContract, voidNotice } from './contract-void';
import { houseNameOf } from './publisher-house.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { rightsAllowWhere, rightsStatusMany, summarizeRights, type RightsState } from '../projects/rights';

const PARTY = { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } as const;
const INCLUDE = {
  // role + verified: a proposal from an editor who lost verification can no longer be signed.
  editor: { select: { ...PARTY, role: true, verified: true } },
  talent: { select: PARTY },
  events: { orderBy: [{ at: 'asc' }, { id: 'asc' }], select: { status: true, at: true, actorId: true, reason: true } },
  // CS-11: the bound title and its rights-holders: current AND former co-authors, who must all sign, and (owner
  // 2026-12-15) erased ones, whose part stays held but who are never asked to sign. The group's rights base comes from
  // `rightsStatusMany` for the whole page (no N+1).
  work: {
    select: {
      id: true,
      title: true,
      slug: true,
      creators: { orderBy: { order: 'asc' }, select: { accountId: true, retiredAt: true, account: { select: PARTY } } },
    },
  },
  signatures: { orderBy: [{ signedAt: 'asc' }, { id: 'asc' }], select: { accountId: true, signedAt: true, account: { select: PARTY } } },
} satisfies Prisma.ContractProposalInclude;
type Row = Prisma.ContractProposalGetPayload<{ include: typeof INCLUDE }>;

// Soft-deleted accounts: their names are not served (F-14), the record itself stays.
const party = (a: Row['talent']): ContractParty =>
  a.deletedAt
    ? { id: a.id, name: ANONYMIZED_DISPLAY_NAME, slug: null, avatar: null }
    : { id: a.id, name: a.displayName, slug: a.profileSlug, avatar: a.avatar };

/** The talent side of a proposal: its addressee, or a rights-holder of the title it binds (a co-author, current or
 *  former: a credited contribution keeps its rights, CS-11). */
const talentScope = (accountId: string) => ({ OR: [{ talentId: accountId }, { work: { creators: { some: { accountId } } } }] });

/** CS-11: who must sign a shared title: the talent and every rights-holder (current and former co-authors), an erased
 *  account excepted; null = the talent signs alone (no title, or a title with one rights-holder). */
export function requiredSigners(talent: { id: string; deletedAt: Date | null }, holderIds: string[] | null): string[] | null {
  if (!holderIds) return null;
  const all = [...new Set([...(talent.deletedAt ? [] : [talent.id]), ...holderIds])];
  return all.length > 1 ? all : null;
}
const signersOf = (r: Row) => requiredSigners(r.talent, r.work ? r.work.creators.filter((c) => !c.account.deletedAt).map((c) => c.accountId) : null);

function cosignersOf(r: Row): ContractCosigner[] {
  const at = new Map(r.signatures.map((s) => [s.accountId, s.signedAt.toISOString()]));
  const creators = r.work?.creators ?? [];
  // CS-11 (owner 2026-12-15): an erased co-author keeps their part (they worked on it), listed as held by a deleted
  // account and never asked to sign; a signature given before the erasure stays theirs.
  const erasedOf = (c: (typeof creators)[number]): ContractCosigner => ({ party: party(c.account), signedAt: at.get(c.accountId) ?? null, erased: true });
  if (r.status === 'signed') {
    // The record: who signed, whoever is in the group today, plus the parts held by accounts deleted BEFORE the
    // signature (Account.deletedAt is set once and a credit is never deleted, so this reads the same forever).
    const held = creators.filter((c) => c.account.deletedAt && !at.has(c.accountId) && c.account.deletedAt < r.signedAt!);
    return [...r.signatures.map((s) => ({ party: party(s.account), signedAt: at.get(s.accountId)!, ...(s.account.deletedAt && { erased: true }) })), ...held.map(erasedOf)];
  }
  const erased = creators.filter((c) => c.account.deletedAt).map(erasedOf);
  // One live rights-holder: the talent signs alone, listed beside the erased parts when there are some.
  const required = signersOf(r) ?? (erased.length && !r.talent.deletedAt ? [r.talentId] : []);
  const accounts = new Map([[r.talentId, r.talent], ...creators.map((c) => [c.accountId, c.account] as const)]);
  const former = new Set(creators.filter((c) => c.retiredAt).map((c) => c.accountId));
  return [...required.map((id) => ({ party: party(accounts.get(id)!), signedAt: at.get(id) ?? null, ...(former.has(id) && { former: true }) })), ...erased];
}

export function toContractDto(r: Row, rights?: RightsState): ContractDto {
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
      // CS-11: no actor = the platform (a void), never attributed to a person.
      side: e.actorId === null ? 'system' : e.actorId === r.editorId ? 'editor' : 'talent',
      ...(e.actorId !== null && { actorId: e.actorId }),
      ...(e.reason && { reason: e.reason }),
    })),
    work: r.work
      ? { id: r.work.id, title: r.work.title, slug: r.work.slug, rights: summarizeRights(rights) }
      : null,
    cosigners: cosignersOf(r),
  };
}

const euros = (cents: number) => `${(cents / 100).toLocaleString('fr-FR')} €`;
const percent = (bps: number) => `${(bps / 100).toLocaleString('fr-FR')} %`;

/** The text posted in the pair's conversation (MC-9): the whole offer, readable without opening the proposal. */
export function proposalMessage(r: Row): string {
  const lines = [
    `${r.houseName} vous propose un contrat : ${CONTRACT_TYPE_LABEL[r.contractType as ContractType]}.`,
    r.work ? `Œuvre : ${r.work.title}` : null,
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
    // CS-11: the title it binds must be public and the talent's own (a current credit).
    const work = dto.workId
      ? await this.prisma.work.findFirst({
          where: { id: dto.workId, ...PUBLIC_CONTENT, ...rightsAllowWhere('espace_editeurs'), creators: { some: { accountId: talentId, retiredAt: null } } },
          select: { id: true, title: true, creators: { where: { account: { deletedAt: null } }, select: { accountId: true } } },
        })
      : null;
    if (dto.workId && !work) throw new NotFoundException('Cette œuvre est introuvable.');

    const houseName = await houseNameOf(this.prisma, editorId);

    let row: Row;
    try {
      row = await this.prisma.contractProposal.create({
        data: {
          editorId, talentId, houseName, scope, contractType: terms.contractType, amountCents, royaltyBps,
          message: terms.message?.trim() || null,
          ...(work ? { workId: work.id } : {}),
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
    // CS-11: a shared title is bound only with every co-author's signature: each one is asked, never left out.
    for (const c of work?.creators ?? []) {
      if (c.accountId === talentId) continue;
      await this.notify({
        recipientId: c.accountId, type: 'contract', refId: row.id, sourceUserId: editorId,
        message: `${houseName} propose un contrat pour « ${work!.title} » : votre signature est nécessaire`,
      });
    }
    return { ...(await this.dto(row)), conversationId: await this.postToConversation(row) };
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
    const where = side === 'editor' ? { editorId: accountId } : talentScope(accountId);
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
    return { items: await this.dtos(rows), total, page, pageSize: CONTRACTS_PAGE_SIZE };
  }

  async transition(id: string, actorId: string, side: ContractSide, to: ContractStatus): Promise<ContractDto> {
    const row = await this.prisma.contractProposal.findFirst({
      where: side === 'editor' ? { id, editorId: actorId } : { id, ...talentScope(actorId) },
      include: INCLUDE,
    });
    if (!row) throw new NotFoundException('Proposition introuvable.');
    const from = row.status as ContractStatus;
    const allowed = CONTRACT_TRANSITIONS[from]?.[to];
    if (!allowed) throw new ConflictException("Ce changement de statut n'est pas possible.");
    if (!allowed.includes(side)) throw new ForbiddenException('Seule la personne à qui la proposition est adressée peut la signer.');
    // CS-11: a co-author signs or refuses for the shared title, but the negotiation stays the addressee's.
    const coauthor = side === 'talent' && row.talentId !== actorId;
    if (coauthor && to === 'negotiation') throw new ForbiddenException('Seule la personne à qui la proposition est adressée peut la négocier.');
    // The proposer must still hold the publisher power: a verified editor, or an admin (Task 22: admins hold every staff power).
    const proposerHoldsPower = row.editor.role === 'admin' || (row.editor.role === 'editor' && row.editor.verified);
    if (to === 'signed' && (row.editor.deletedAt || !proposerHoldsPower)) {
      throw new ConflictException("Cette proposition n'est plus valable.");
    }
    // A contract that binds a title is always signed through `cosign`, which re-reads the signer set under its lock.
    if (to === 'signed' && row.work) return this.cosign(row, actorId);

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
      message: MOVE_COPY[side][to]!(toEditor ? party(coauthor ? row.work!.creators.find((c) => c.accountId === actorId)!.account : row.talent).name : row.houseName),
    });
    return this.dto({ ...row, status: to, signedAt, events: [...row.events, { status: to, at, actorId, reason: null }] });
  }

  /** The DTOs of a page, with each bound title's rights base read in one batch. */
  private async dtos(rows: Row[]): Promise<ContractDto[]> {
    const rights = await rightsStatusMany(this.prisma, rows.flatMap((r) => (r.workId ? [r.workId] : [])));
    return rows.map((r) => toContractDto(r, r.workId ? rights.get(r.workId) : undefined));
  }

  private async dto(row: Row): Promise<ContractDto> {
    return (await this.dtos([row]))[0]!;
  }

  /**
   * CS-11: one rights-holder's signature of a shared title. Recorded (who, when); the contract moves to `signed` only
   * when the last required signature lands, in the same transaction. The contract row is locked first, so two
   * co-authors signing at once never both miss the other's signature, and a contract closed meanwhile takes none. The
   * signer set is re-read under the lock: an erased account no longer holds it up, and a signature by any remaining
   * rights-holder completes it once everyone left has signed.
   */
  private async cosign(row: Row, actorId: string): Promise<ContractDto> {
    const at = new Date();
    const done = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "ContractProposal" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      // Open: proposed or in negotiation (a signature needs no negotiation first, owner 2026-12-15).
      if (!locked || !CONTRACT_TRANSITIONS[locked.status as ContractStatus]?.signed) throw new ConflictException('La proposition vient de changer. Rechargez la page.');
      const [holders, talent] = await Promise.all([
        tx.workCreator.findMany({ where: { workId: row.workId!, account: { deletedAt: null } }, select: { accountId: true } }),
        tx.account.findUnique({ where: { id: row.talentId }, select: { id: true, deletedAt: true } }),
      ]);
      const erased = !talent || !!talent.deletedAt;
      const required = requiredSigners(talent ?? { id: row.talentId, deletedAt: new Date() }, holders.map((h) => h.accountId));
      // The addressee's account was erased and at most one rights-holder remains: nobody can sign it any more (one
      // co-author never signs alone for the person it was addressed to). Close it as void, recorded.
      if (!required && erased) {
        await voidContract(tx, row.id, at); // recorded as the platform's act, not the person who tried to sign
        return 'void' as const;
      }
      const signers = required ?? [row.talentId]; // one rights-holder: the talent signs alone
      if (!signers.includes(actorId)) throw new ForbiddenException('Seules les personnes titulaires des droits de cette œuvre peuvent signer.');
      await tx.contractSignature.createMany({ data: [{ contractId: row.id, accountId: actorId, signedAt: at }], skipDuplicates: true });
      const signed = new Set((await tx.contractSignature.findMany({ where: { contractId: row.id }, select: { accountId: true } })).map((s) => s.accountId));
      if (!signers.every((id) => signed.has(id))) return false;
      await tx.contractProposal.updateMany({ where: { id: row.id, status: locked.status }, data: { status: 'signed', updatedAt: at, signedAt: at } });
      await tx.contractEvent.create({ data: { contractId: row.id, status: 'signed', actorId, at } });
      return true;
    });
    if (done === 'void') {
      // After commit, best-effort (`notify` catches and logs without personal data): the answer stays this 409.
      await this.notify({ recipientId: row.editorId, type: 'contract_reply', refId: row.id, message: voidNotice(row.work!.title) });
      throw new ConflictException('Proposition close : compte supprimé.');
    }
    if (done) {
      await this.notify({
        recipientId: row.editorId, type: 'contract_reply', refId: row.id, sourceUserId: actorId,
        message: `Le groupe de « ${row.work!.title} » a signé votre proposition de contrat`,
      });
    }
    const fresh = await this.prisma.contractProposal.findFirst({ where: { id: row.id }, include: INCLUDE });
    return this.dto(fresh ?? row);
  }
}
