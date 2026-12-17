import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  ADMIN_REPORT_FILTERS,
  ADMIN_REPORT_FILTER_STATUSES,
  REPORT_REASONS,
  REPORT_REASON_LABEL,
  REPORT_TARGET_LABEL,
  REPORT_TARGET_TYPES,
  type AdminListResponse,
  type AdminReportCounts,
  type AdminReportDetail,
  type AdminReportItem,
  type ReportBulkAction,
  type ReportActionRequest,
  type ReportAction,
  type ModerationAction,
  type ModerationStatus,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { applyModeration, type ModerationKind } from '../moderation/moderation';
import { ContentModerationService } from '../moderation/content-moderation.service';
import { BansService } from '../accounts/bans.service';
import { SanctionsService } from '../accounts/sanctions.service';
import { applyTemporary, syncSuspensionFlag, type SanctionResult } from '../accounts/sanction';
import { applyBan, syncBanFlag, BAN_TX_OPTIONS, type BanResult } from '../accounts/ban';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesService } from '../messaging/messages.service';
import type { BanContext } from '@encre-et-plume/shared';
import { EmailService } from '../email/email.service';
import { frDay } from '../email/format';
import { oneOf, pageArgs, runBulk, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { receivedReportsWhere } from './received-reports';

export const REPORTS_LIST_SPEC = {
  sorts: ['createdAt', 'status', 'targetType'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['status', 'targetType', 'reason', 'reporter', 'target'],
} as const satisfies AdminListSpec<string, string>;
export type ReportsListQuery = AdminListQuery<(typeof REPORTS_LIST_SPEC.sorts)[number], (typeof REPORTS_LIST_SPEC.filters)[number]>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPORT_STATUS_LABEL = { queued: 'à traiter', reviewing: 'en cours', resolved: 'résolu', dismissed: 'résolu' } as const;

/**
 * AD-2: the staff queue on top of Report. Every decision is one transaction: a conditional status
 * update (a stale second click gets a 409) plus an append-only ReportAction row (who, what, when).
 * AD-5 adds hide / remove / restore on comment and review targets: the content change (and its
 * ModerationAction audit row) shares the transaction with the report decision. Ban side effects stay with AD-6.
 * AD-4 adds work and illustration targets: hide = revoke (the note is the motif sent to the creators),
 * restore = restore; remove is refused by applyModeration (a work is never deleted).
 */
const CONTENT_ACTION: Partial<Record<ReportAction, ModerationAction>> = { hide: 'hide', remove: 'delete', restore: 'unhide' };
/** AD-13: report decisions that sanction the author (the note is the motif; ban admin only, the lower levels admin or maintainer). */
const SANCTIONS: string[] = ['ban', 'warn', 'suspend'];
/** AD-6: where a report-driven sanction was triggered (comments and reviews have no listed context). */
const BAN_CONTEXT: Record<string, BanContext | undefined> = { profile: 'profil', work: 'oeuvre', illustration: 'illustration' };
// MC-10: a message is removed (tombstone) or restored; « hide » is refused by applyModeration.
const MODERABLE: readonly string[] = ['comment', 'review', 'work', 'illustration', 'message'];
const moderableKind = (t: string): ModerationKind | null => (MODERABLE.includes(t) ? (t as ModerationKind) : null);
/** F-16: the reported thing in the reporter's e-mail sentence (« concernant un commentaire »). */
const TARGET_WITH_ARTICLE: Record<string, string> = { work: 'une œuvre', illustration: 'une illustration', comment: 'un commentaire', profile: 'un profil', review: 'un avis', message: 'un message' };

/** AD-2 « à traiter »: the one definition of the reports waiting for the staff, read by the console's badge, the admin
 *  home card (both link to ?status=a_traiter) and the moderation desk's « Signalements à traiter ». */
export const REPORTS_TO_HANDLE = { status: 'queued' } as const;

@Injectable()
export class ReportsAdminService {
  private readonly logger = new Logger(ReportsAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly contentModeration: ContentModerationService,
    private readonly bans: BansService,
    private readonly sanctions: SanctionsService,
    private readonly notifications: NotificationsService,
    private readonly messages: MessagesService,
    // F-16: the reporter's e-mail. Typed optional for the older specs; Nest still injects it (no @Optional).
    private readonly email?: EmailService,
  ) {}

  /** The one account to ban for a report, or null (no author left, or a work with several current creators). */
  private async author(type: string, id: string): Promise<string | null> {
    if (type === 'profile') return (await this.prisma.account.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))?.id ?? null;
    if (type === 'comment') return (await this.prisma.comment.findUnique({ where: { id }, select: { authorId: true } }))?.authorId ?? null;
    if (type === 'review') return (await this.prisma.review.findUnique({ where: { id }, select: { authorId: true } }))?.authorId ?? null;
    if (type === 'illustration') return (await this.prisma.illustration.findUnique({ where: { id }, select: { artistId: true } }))?.artistId ?? null;
    if (type === 'message') return (await this.prisma.message.findUnique({ where: { id }, select: { senderId: true } }))?.senderId ?? null; // MC-10
    if (type === 'work') {
      const creators = await this.prisma.workCreator.findMany({ where: { workId: id, retiredAt: null }, select: { accountId: true }, take: 2 });
      return creators.length === 1 ? creators[0].accountId : null;
    }
    return null;
  }

  /** Detail flag: null = nobody to ban from this report, else whether the author is banned already. */
  /** The target's page opens for the staff: an unpublished work and a banned or deleted profile 404 (a revoked work still opens). */
  private async opens(type: string, id: string): Promise<boolean> {
    if (type === 'work') return !!(await this.prisma.work.findFirst({ where: { id, publishedAt: { not: null } }, select: { id: true } }));
    if (type === 'profile') return !!(await this.prisma.account.findFirst({ where: { id, deletedAt: null, bannedAt: null }, select: { id: true } }));
    return true;
  }

  private async authorBanned(type: string, id: string): Promise<boolean | null> {
    const author = await this.author(type, id);
    if (!author) return null;
    return !!(await this.prisma.account.findFirst({ where: { id: author, bannedAt: { not: null } }, select: { id: true } }));
  }

  private async where(q: ReportsListQuery): Promise<Prisma.ReportWhereInput> {
    const f = q.filters;
    const groups = oneOf(f.status, ADMIN_REPORT_FILTERS, 'status');
    const targetType = oneOf(f.targetType, REPORT_TARGET_TYPES, 'targetType');
    const reason = oneOf(f.reason, REPORT_REASONS, 'reason');
    const account = (vals: string[] | undefined, key: string) => {
      if (vals === undefined) return undefined;
      if (vals.length !== 1 || !UUID.test(vals[0]!)) throw new BadRequestException(`Filtre invalide : ${key}`);
      return vals[0]!;
    };
    const reporter = account(f.reporter, 'reporter');
    const target = account(f.target, 'target');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    const and: Prisma.ReportWhereInput[] = [];
    if (target) and.push(await receivedReportsWhere(this.prisma, target));
    return {
      ...(groups ? { status: { in: groups.flatMap((g) => ADMIN_REPORT_FILTER_STATUSES[g]) } } : {}),
      ...(targetType ? { targetType: { in: targetType } } : {}),
      ...(reason ? { reason: { in: reason } } : {}),
      ...(reporter ? { reporterId: reporter } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ targetTitle: contains(q.q) }, { targetOwnerName: contains(q.q) }] } : {}),
      ...(and.length ? { AND: and } : {}),
    };
  }

  private orderBy(q: ReportsListQuery): Prisma.ReportOrderByWithRelationInput[] {
    return [{ [q.sort]: q.dir }, { id: 'desc' }];
  }

  async list(q: ReportsListQuery): Promise<AdminListResponse<AdminReportItem>> {
    const where = await this.where(q);
    const [rows, total] = await Promise.all([
      this.prisma.report.findMany({ where, orderBy: this.orderBy(q), ...pageArgs(q) }),
      this.prisma.report.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page: q.page, size: q.size };
  }

  /** The name shown on the « reçus par » / « faits par » notice of the reports table. */
  async person(id: string): Promise<{ displayName: string }> {
    const a = await this.prisma.account.findFirst({ where: { id, deletedAt: null }, select: { displayName: true } });
    if (!a) throw new NotFoundException('Compte introuvable.');
    return a;
  }

  async count(q: ReportsListQuery): Promise<number> {
    return this.prisma.report.count({ where: await this.where(q) });
  }

  /** CSV rows: the table's columns (no details text, no reporter). */
  async exportRows(q: ReportsListQuery, skip: number, take: number): Promise<(string | Date)[][]> {
    const rows = await this.prisma.report.findMany({ where: await this.where(q), orderBy: this.orderBy(q), skip, take });
    return rows.map((r) => [r.createdAt, `${REPORT_TARGET_LABEL[r.targetType]}${r.targetTitle ? ` « ${r.targetTitle} »` : ''}`, REPORT_REASON_LABEL[r.reason], REPORT_STATUS_LABEL[r.status]]);
  }

  /** « Classer sans suite » / « Marquer comme traité » on many reports: the single-report `act`, one by one (the note is required). */
  bulk(actorId: string, action: ReportBulkAction, note: string, ids: string[]) {
    const n = note.trim();
    if (!n) throw new BadRequestException('Une note est requise.');
    return runBulk(ids, (id) => this.act(id, actorId, { action, note: n }));
  }

  async counts(): Promise<AdminReportCounts> {
    const groups = await this.prisma.report.groupBy({ by: ['status'], _count: { _all: true } });
    const n = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
    return { a_traiter: n(REPORTS_TO_HANDLE.status), en_cours: n('reviewing'), resolu: n('resolved') + n('dismissed') };
  }

  async detail(id: string): Promise<AdminReportDetail> {
    const r = await this.prisma.report.findUnique({
      where: { id },
      include: {
        reporter: { select: { displayName: true } },
        resolvedBy: { select: { displayName: true } },
        actions: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { displayName: true } } } },
      },
    });
    if (!r) throw new NotFoundException('Signalement introuvable.');
    const kind = moderableKind(r.targetType);
    const find = { where: { id: r.targetId }, select: { status: true } };
    const byStatus = { where: { id: r.targetId }, select: { moderationStatus: true } };
    const target =
      kind === 'comment' ? await this.prisma.comment.findUnique(find)
      : kind === 'review' ? await this.prisma.review.findUnique(find)
      : kind === 'work' ? await this.prisma.work.findUnique(byStatus).then((w) => w && { status: w.moderationStatus })
      : kind === 'illustration' ? await this.prisma.illustration.findUnique(byStatus).then((i) => i && { status: i.moderationStatus })
      : kind === 'message' ? await this.prisma.message.findUnique({ where: { id: r.targetId }, select: { removedAt: true } }).then((m) => m && { status: m.removedAt ? 'deleted' : 'visible' })
      : null;
    return {
      ...toItem(r),
      targetId: r.targetId,
      targetPath: (await this.opens(r.targetType, r.targetId)) ? r.targetPath : null,
      details: r.details,
      reporterName: r.reporter?.displayName ?? null,
      resolvedByName: r.resolvedBy?.displayName ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolutionNote: r.resolutionNote,
      targetStatus: (target?.status as ModerationStatus | undefined) ?? null,
      targetBanned: await this.authorBanned(r.targetType, r.targetId),
      history: r.actions.map((a) => ({
        id: a.id,
        action: a.action as ReportAction,
        note: a.note,
        actorName: a.actor?.displayName ?? null,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  /**
   * F-16 (PUB-6 × AD-2): the person who reported hears the decision by e-mail, once (keyed by the report). What and
   * when they reported, whether the team acted; never the staff note nor the measure. Post-commit, best-effort.
   */
  private async emailReporter(id: string, outcome: 'actioned' | 'dismissed'): Promise<void> {
    try {
      const r = await this.prisma.report.findUnique({ where: { id }, select: { reporterId: true, targetType: true, createdAt: true } });
      if (!r?.reporterId) return; // the reporter's account is gone (SetNull)
      await this.email?.sendToAccount(
        'report_decided',
        r.reporterId,
        { target: TARGET_WITH_ARTICLE[r.targetType] ?? 'un contenu', date: frDay(r.createdAt), outcome },
        { idempotencyKey: `report-decided-${id}` },
      );
    } catch (e) {
      // The decision stands. Ids only in the log (RGPD).
      this.logger.error(`report ${id} decision e-mail failed: ${(e as Error).message}`);
    }
  }

  async act(id: string, actorId: string, dto: ReportActionRequest): Promise<AdminReportDetail> {
    const note = dto.note?.trim() || null;
    const content = CONTENT_ACTION[dto.action];
    if ((dto.action === 'resolve' || dto.action === 'hide' || dto.action === 'remove' || SANCTIONS.includes(dto.action)) && !note) {
      throw new BadRequestException('Une note est requise pour clore avec une action.');
    }
    let kind: ModerationKind | null = null;
    let targetId = '';
    if (content) {
      const r = await this.prisma.report.findUnique({ where: { id }, select: { targetType: true, targetId: true } });
      if (!r) throw new NotFoundException('Signalement introuvable.');
      kind = moderableKind(r.targetType);
      if (!kind) throw new BadRequestException('Cette action ne concerne pas ce type de contenu.');
      targetId = r.targetId;
    }
    // AD-6: « Bannir ce compte » on any report: the note is the ban reason, the target is the author of the reported thing.
    let banTarget = '';
    let banContext: BanContext | undefined;
    let banSource = '';
    if (SANCTIONS.includes(dto.action)) {
      const r = await this.prisma.report.findUnique({ where: { id }, select: { targetType: true, targetId: true } });
      if (!r) throw new NotFoundException('Signalement introuvable.');
      const author = await this.author(r.targetType, r.targetId);
      if (!author) throw new BadRequestException("Ce contenu n'a pas une seule personne à sanctionner : utilisez la liste des utilisateurs.");
      banTarget = author;
      banContext = BAN_CONTEXT[r.targetType];
      banSource = r.targetId;
    }
    let banned = null as BanResult | null;
    let temp = null as SanctionResult | null;
    const closes = dto.action !== 'claim' && dto.action !== 'restore';
    const { count } = await this.prisma.$transaction(async (tx) => {
      // restore leaves the report as it is (it may be long closed); every other action is a conditional status update.
      const res =
        dto.action === 'restore'
          ? { count: 1 }
          : await tx.report.updateMany({
              where: { id, status: closes ? { in: ['queued', 'reviewing'] } : 'queued' },
              data: closes
                ? {
                    status: dto.action === 'dismiss' ? 'dismissed' : 'resolved',
                    resolvedById: actorId,
                    resolvedAt: new Date(),
                    resolutionAction: dto.action,
                    resolutionNote: note,
                  }
                : { status: 'reviewing' },
            });
      if (res.count) {
        if (content && kind) await applyModeration(tx, kind, targetId, content, actorId, { reportId: id, note });
        await tx.reportAction.create({ data: { reportId: id, actorId, action: dto.action, note } });
        // The ban is the LAST step: its Redis writes must not run before anything that can still fail.
        const input = { reason: note!, sourceContext: banContext, sourceId: banSource, reportId: id };
        if (dto.action === 'ban') banned = await applyBan(tx, this.redis, actorId, banTarget, input);
        else if (dto.action === 'warn' || dto.action === 'suspend') temp = await applyTemporary(tx, this.redis, actorId, banTarget, { ...input, type: dto.action === 'warn' ? 'warning' : 'suspension', durationHours: dto.durationHours });
      }
      return res;
    }, SANCTIONS.includes(dto.action) ? BAN_TX_OPTIONS : undefined).catch(async (e: unknown) => {
      if (dto.action === 'ban') await syncBanFlag(this.prisma, this.redis, banTarget);
      if (dto.action === 'suspend') await syncSuspensionFlag(this.prisma, this.redis, banTarget);
      throw e;
    });
    if (!count) {
      const exists = await this.prisma.report.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException('Signalement introuvable.');
      throw new ConflictException('Ce signalement a déjà été pris en charge ou clos.');
    }
    if (closes) await this.emailReporter(id, dto.action === 'dismiss' ? 'dismissed' : 'actioned'); // F-16: the e-mail
    if (banned) await this.bans.afterBan(banTarget, banned, note!);
    if (temp) await this.sanctions.afterTemporary(temp, note!);
    if (content && (kind === 'work' || kind === 'illustration')) await this.contentModeration.afterChange(kind, targetId, content === 'hide', note);
    if (content && kind === 'message') await this.messages.afterModeration(targetId, content === 'delete', note); // MC-10: tombstone live + the sender told
    if (kind === 'review') {
      // Same as PATCH /reviews: the work page caches the review count and the average for 60 s. Post-commit
      // and best-effort (del is fail-open): the decision stands, the cache expires on its own.
      const r = await this.prisma.review.findUnique({ where: { id: targetId }, select: { work: { select: { slug: true } } } }).catch(() => null);
      if (r) await this.redis.del(`work:${r.work.slug}`);
    }
    if (closes) await this.notifyReporter(id, dto.action === 'dismiss'); // AD-2: the in-app notice
    return this.detail(id);
  }

  /**
   * AD-2: the person who filed the report hears the decision once it is closed: whether measures were taken,
   * never which ones, the internal note or who was concerned. Post-commit and best-effort: the decision stands.
   */
  private async notifyReporter(id: string, dismissed: boolean): Promise<void> {
    try {
      const r = await this.prisma.report.findFirst({ where: { id, reporter: { deletedAt: null } }, select: { reporterId: true, targetTitle: true } });
      if (!r?.reporterId) return;
      const about = r.targetTitle ? ` sur « ${r.targetTitle} »` : '';
      const outcome = dismissed
        ? "l'équipe éditoriale n'a pas relevé de manquement aux règles."
        : "l'équipe éditoriale a pris les mesures nécessaires. Merci de votre vigilance.";
      await this.notifications.create({ recipientId: r.reporterId, type: 'report_outcome', refId: id, message: `Votre signalement${about} a été examiné : ${outcome}` });
    } catch {
      // Best-effort: the decision is committed and audited. The id only: never the reporter, the title or the driver message.
      this.logger.warn(`reporter notice failed for report ${id}`);
    }
  }
}

function toItem(r: {
  id: string;
  targetType: AdminReportItem['targetType'];
  targetTitle: string | null;
  targetOwnerName: string | null;
  reason: AdminReportItem['reason'];
  status: AdminReportItem['status'];
  createdAt: Date;
}): AdminReportItem {
  return {
    id: r.id,
    targetType: r.targetType,
    targetTitle: r.targetTitle,
    targetOwnerName: r.targetOwnerName,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  };
}
