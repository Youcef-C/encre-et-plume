import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  EDITOR_VERIFICATION_STATUSES,
  EDITOR_VERIFICATION_STATUS_LABEL,
  type AddEditorAccountRequest,
  type AdminEditorAccountCounts,
  type AdminEditorAccountItem,
  type AdminListResponse,
  type EditorDecision,
  type EditorDecisionRequest,
  type EditorVerificationStatus,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { dateRange, oneOf, pageArgs, runBulk, yesNo, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { foundHouse, shownHouseName } from './publisher-house.service';

export const EDITOR_ACCOUNTS_LIST_SPEC = {
  sorts: ['createdAt', 'status', 'houseName', 'accountName', 'decidedAt'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['status', 'createdFrom', 'createdTo', 'nameChange'],
} as const satisfies AdminListSpec<string, string>;
export type EditorAccountsListQuery = AdminListQuery<(typeof EDITOR_ACCOUNTS_LIST_SPEC.sorts)[number], (typeof EDITOR_ACCOUNTS_LIST_SPEC.filters)[number]>;

const include = {
  account: { select: { displayName: true, email: true, publisherHouse: { select: { name: true, pendingName: true } } } }, // Task 35
  decidedBy: { select: { displayName: true } },
} as const;
/** Task 35 « Changement de nom en attente »: an approved row whose house waits for a name decision. */
const NAME_CHANGE_WAITING = { status: 'approved', account: { publisherHouse: { is: { pendingName: { not: null } } } } } as const;

/**
 * Task 26: what an approval does to the account, inside the decision's transaction. An unverified editor is verified;
 * a member becomes a verified editor with an audited role change (RoleChangeAudit, mirrored into the action log by
 * its trigger). Any other role, or a deleted account, throws a 409 that rolls the whole decision back.
 */
async function approveAccount(tx: Prisma.TransactionClient, accountId: string, actorId: string, reason: string): Promise<void> {
  const live = { id: accountId, deletedAt: null };
  if ((await tx.account.updateMany({ where: { ...live, role: 'editor' }, data: { verified: true } })).count) return;
  const member = await tx.account.updateMany({ where: { ...live, role: 'utilisateur' }, data: { role: 'editor', verified: true } });
  if (!member.count) throw new ConflictException('Ce compte n’est plus un compte membre ou éditeur actif.');
  await tx.roleChangeAudit.create({ data: { userId: accountId, oldRole: 'utilisateur', newRole: 'editor', changedBy: actorId, reason } });
}

/**
 * AD-3: the admin queue over PE-1's requests. A decision is ONE transaction: a conditional update of the
 * request (a stale second click gets a 409) plus, on approval, the account change (`approveAccount`). The request
 * row keeps who decided and when, so every verification is attributable and never silent.
 */
@Injectable()
export class EditorAccountsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  private where(q: EditorAccountsListQuery) {
    const status = oneOf(q.filters.status, EDITOR_VERIFICATION_STATUSES, 'status');
    const created = dateRange(q.filters, 'created');
    const nameChange = yesNo(q.filters.nameChange, 'nameChange');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    return {
      ...(status ? { status: { in: status } } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(nameChange !== undefined ? { AND: [nameChange ? NAME_CHANGE_WAITING : { NOT: NAME_CHANGE_WAITING }] } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q
        ? {
            OR: [
              { houseName: contains(q.q) },
              { account: { publisherHouse: { is: { name: contains(q.q) } } } },
              { account: { displayName: contains(q.q) } },
              { account: { email: contains(q.q) } },
            ],
          }
        : {}),
    };
  }

  private orderBy(q: EditorAccountsListQuery) {
    return [q.sort === 'accountName' ? { account: { displayName: q.dir } } : { [q.sort]: q.dir }, { id: 'desc' as const }];
  }

  async list(q: EditorAccountsListQuery): Promise<AdminListResponse<AdminEditorAccountItem>> {
    const where = this.where(q);
    const [rows, total] = await Promise.all([
      this.prisma.editorVerificationRequest.findMany({ where, include, orderBy: this.orderBy(q), ...pageArgs(q) }),
      this.prisma.editorVerificationRequest.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page: q.page, size: q.size };
  }

  count(q: EditorAccountsListQuery): Promise<number> {
    return this.prisma.editorVerificationRequest.count({ where: this.where(q) });
  }

  async exportRows(q: EditorAccountsListQuery, skip: number, take: number): Promise<(string | Date | null)[][]> {
    const rows = await this.prisma.editorVerificationRequest.findMany({ where: this.where(q), include, orderBy: this.orderBy(q), skip, take });
    return rows.map((r) => [
      r.createdAt, listedHouseName(r), r.account.displayName, r.account.email, r.website, EDITOR_VERIFICATION_STATUS_LABEL[r.status as EditorVerificationStatus],
      r.decidedAt, r.decidedBy?.displayName ?? null, r.decisionNote,
    ]);
  }

  /** « Vérifier » / « Refuser » on many requests: the single `decide`, one by one (an already decided one is reported, not retried). */
  bulk(actorId: string, decision: EditorDecision, reason: string | undefined, ids: string[]) {
    if (decision === 'reject' && !reason?.trim()) throw new BadRequestException('Un motif est requis pour rejeter.');
    return runBulk(ids, (id) => this.decide(id, actorId, { decision, reason }));
  }

  async counts(): Promise<AdminEditorAccountCounts> {
    const [pending, pendingNames] = await Promise.all([
      this.prisma.editorVerificationRequest.count({ where: { status: 'pending' } }),
      this.prisma.publisherHouse.count({ where: { pendingName: { not: null } } }),
    ]);
    return { pending, pendingNames };
  }

  async decide(id: string, actorId: string, dto: EditorDecisionRequest): Promise<AdminEditorAccountItem> {
    const verify = dto.decision === 'verify';
    const reason = dto.reason?.trim() || null;
    if (!verify && !reason) throw new BadRequestException('Un motif est requis pour rejeter.');

    const accountId = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.editorVerificationRequest.updateMany({
        where: { id, status: 'pending' },
        data: { status: verify ? 'approved' : 'rejected', decidedAt: new Date(), decidedById: actorId, decisionNote: verify ? null : reason },
      });
      if (!count) return null;
      const req = await tx.editorVerificationRequest.findUnique({ where: { id }, select: { accountId: true, houseName: true, website: true } });
      if (verify) {
        await approveAccount(tx, req!.accountId, actorId, "Demande d'accès à l'espace édition approuvée");
        await foundHouse(tx, req!.accountId, req!.houseName, req!.website); // Task 35
      }
      return req!.accountId;
    });
    if (!accountId) {
      const exists = await this.prisma.editorVerificationRequest.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException('Demande introuvable.');
      throw new ConflictException('Cette demande a déjà été traitée.');
    }

    return this.notifyAndRead(id, accountId, actorId, verify ? null : reason);
  }

  /**
   * Task 26 « Ajouter un compte »: one transaction creates the request and approves it at once, with the same account
   * change as an approval. The row is born pending (with the admin as decider) and decided right away, so the AD-10
   * triggers log the admin's request and decision on the member's account; the partial unique index (one pending
   * request per account) answers the 409.
   */
  async add(actorId: string, dto: AddEditorAccountRequest): Promise<AdminEditorAccountItem> {
    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const a = await tx.account.findUnique({ where: { id: dto.accountId }, select: { role: true, verified: true, deletedAt: true } });
        if (!a || a.deletedAt) throw new NotFoundException('Compte introuvable.');
        if (a.role !== 'utilisateur' && a.role !== 'editor') throw new BadRequestException('Un compte de l’équipe ne peut pas devenir un compte éditeur.');
        if (a.role === 'editor' && a.verified) throw new ConflictException('Compte déjà vérifié');
        // decidedById at insert: the AD-10 insert trigger then logs the request as the admin's, on the member's account
        // (migration 20261222020000), never as a request the member made.
        const houseName = dto.houseName.trim();
        const website = dto.website?.trim() || null;
        const req = await tx.editorVerificationRequest.create({
          data: { accountId: dto.accountId, houseName, website, decidedById: actorId },
        });
        await tx.editorVerificationRequest.update({
          where: { id: req.id },
          data: { status: 'approved', decidedAt: new Date(), decidedById: actorId, decisionNote: dto.note?.trim() || null },
        });
        await approveAccount(tx, dto.accountId, actorId, "Compte éditeur ajouté par l'administration");
        await foundHouse(tx, dto.accountId, houseName, website); // Task 35
        return req.id;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Une demande est déjà en attente : traitez-la dans la liste.');
      throw e;
    }
    return this.notifyAndRead(id, dto.accountId, actorId, null);
  }

  /** The decision notice (a null reason = verified), best-effort: the decision is saved either way. */
  private async notifyAndRead(id: string, accountId: string, actorId: string, rejectReason: string | null): Promise<AdminEditorAccountItem> {
    try {
      await this.notifications.create({
        recipientId: accountId,
        type: 'editor_verification',
        refId: id,
        sourceUserId: actorId,
        message: rejectReason === null
          ? 'Votre compte éditeur est vérifié : l’espace éditeur est ouvert.'
          : `Votre demande de vérification a été rejetée : ${rejectReason}`,
      });
    } catch {
      /* best-effort: the decision is saved */
    }
    const row = await this.prisma.editorVerificationRequest.findUnique({ where: { id }, include });
    return toItem(row!);
  }
}

type ListedRow = {
  id: string; accountId: string; houseName: string; website: string | null; message: string | null; status: string;
  createdAt: Date; decidedAt: Date | null; decisionNote: string | null;
  account: { displayName: string; email: string; publisherHouse?: { name: string; pendingName: string | null } | null }; decidedBy: { displayName: string } | null;
};

/** Task 35: an approved row shows the house as it is now; a pending or rejected row, the name it asked for. */
const listedHouseName = (r: ListedRow) => (r.status === 'approved' ? shownHouseName(r.account.publisherHouse, r.houseName)! : r.houseName);

function toItem(r: ListedRow): AdminEditorAccountItem {
  return {
    id: r.id, accountId: r.accountId, accountName: r.account.displayName, accountEmail: r.account.email,
    houseName: listedHouseName(r), website: r.website, message: r.message, status: r.status as EditorVerificationStatus,
    createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null,
    decidedByName: r.decidedBy?.displayName ?? null, decisionNote: r.decisionNote,
    pendingHouseName: r.status === 'approved' ? (r.account.publisherHouse?.pendingName ?? null) : null,
  };
}
