import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ADMIN_EDITOR_ACCOUNTS_PAGE_SIZE as PAGE_SIZE,
  type AdminEditorAccountCounts,
  type AdminEditorAccountItem,
  type AdminEditorAccountsResponse,
  type EditorDecisionRequest,
  type EditorVerificationStatus,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const include = { account: { select: { displayName: true, email: true } }, decidedBy: { select: { displayName: true } } } as const;

/**
 * AD-3: the admin queue over PE-1's requests. A decision is ONE transaction: a conditional update of the
 * request (a stale second click gets a 409) plus, on approval, `Account.verified = true`. The request row
 * keeps who decided and when, so every verification is attributable and never silent.
 */
@Injectable()
export class EditorAccountsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(status: EditorVerificationStatus, page: number): Promise<AdminEditorAccountsResponse> {
    const where = { status };
    const [rows, total] = await Promise.all([
      this.prisma.editorVerificationRequest.findMany({
        where,
        include,
        // the queue is worked oldest first; decided rows show the latest first
        orderBy: { createdAt: status === 'pending' ? 'asc' : 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      this.prisma.editorVerificationRequest.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page, pageSize: PAGE_SIZE };
  }

  async counts(): Promise<AdminEditorAccountCounts> {
    return { pending: await this.prisma.editorVerificationRequest.count({ where: { status: 'pending' } }) };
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
      const req = await tx.editorVerificationRequest.findUnique({ where: { id }, select: { accountId: true } });
      if (verify) {
        // only a live editor account can be verified; a throw here rolls the request decision back too
        const ok = await tx.account.updateMany({ where: { id: req!.accountId, role: 'editor', deletedAt: null }, data: { verified: true } });
        if (!ok.count) throw new ConflictException('Ce compte n’est plus un compte éditeur actif.');
      }
      return req!.accountId;
    });
    if (!accountId) {
      const exists = await this.prisma.editorVerificationRequest.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException('Demande introuvable.');
      throw new ConflictException('Cette demande a déjà été traitée.');
    }

    try {
      await this.notifications.create({
        recipientId: accountId,
        type: 'editor_verification',
        refId: id,
        sourceUserId: actorId,
        message: verify
          ? 'Votre compte éditeur est vérifié : l’espace éditeur est ouvert.'
          : `Votre demande de vérification a été rejetée : ${reason}`,
      });
    } catch {
      /* best-effort: the decision is saved */
    }
    const row = await this.prisma.editorVerificationRequest.findUnique({ where: { id }, include });
    return toItem(row!);
  }
}

function toItem(r: {
  id: string; accountId: string; houseName: string; website: string | null; message: string | null; status: string;
  createdAt: Date; decidedAt: Date | null; decisionNote: string | null;
  account: { displayName: string; email: string }; decidedBy: { displayName: string } | null;
}): AdminEditorAccountItem {
  return {
    id: r.id, accountId: r.accountId, accountName: r.account.displayName, accountEmail: r.account.email,
    houseName: r.houseName, website: r.website, message: r.message, status: r.status as EditorVerificationStatus,
    createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null,
    decidedByName: r.decidedBy?.displayName ?? null, decisionNote: r.decisionNote,
  };
}
