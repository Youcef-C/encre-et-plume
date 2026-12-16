import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type Dispute, type FinanceAudit, type Payout } from '@prisma/client';
import {
  ERASED_BALANCE_FORFEIT,
  ERASED_BALANCE_FORFEIT_LABEL,
  FINANCE_DEFAULT_WINDOW_DAYS,
  DISPUTE_STATUSES,
  FINANCE_PAGE_SIZE,
  FINANCE_TX_STATUSES,
  FINANCE_TX_STATUS_LABEL,
  FINANCE_TX_TYPES,
  FINANCE_TX_TYPE_LABEL,
  DISPUTE_STATUS_LABEL,
  REFUND_REASONS,
  FINANCE_SELF_ACTION_MESSAGE,
  PAYOUTS_FROZEN_MESSAGE,
  REFUND_REASON_LABEL,
  creditNoteNumberLabel,
  maskIban,
  receiptNumberLabel,
  type AdminFinanceAction,
  type AdminRefundBody,
  type AdminRefundCause,
  type AdminRefundRequestsResponse,
  type AdminRefundStatus,
  type ApproveRefundRequestBody,
  type BalanceAdjustmentBody,
  type BalanceAdjustmentDto,
  type BalanceAdjustmentsResponse,
  type DenyRefundRequestBody,
  type DisputeStatus,
  type FinanceActionResult,
  type FinanceCounts,
  type FinanceDispute,
  type FinanceDisputesResponse,
  type FinanceParty,
  type FinancePerson,
  type FinancePaymentDetail,
  type FinancePayoutDetail,
  type FinanceReasonBody,
  type FinanceSubscription,
  type FinanceTimelineEntry,
  type FinanceTransaction,
  type FinanceTransactionsResponse,
  type FinanceTxStatus,
  type FinanceTxType,
  type FinanceUserSummary,
  type PaymentKind,
  type PayoutFreezeDto,
  type PayoutFreezesResponse,
  type PayoutProjection,
  type RefundReason,
  type RefundRequestStatus,
  type UpdateDisputeBody,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { QueueService } from '../queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { ActionLogService } from '../action-log/action-log.service';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { RECONCILIATION_KEY } from '../observability/metrics.service';
import { RefundsService } from './refunds.service';
import { PayoutsService } from './payouts.service';
import { SubscriptionsService } from './subscriptions.service';
import { onceByKey, recordFinanceAudit } from './finance-audit';
import { eurosLabel } from './refunds';
import { receiptFileName, receiptPdf, recipientsOf } from './receipts';
import { enqueuePayout, lockPayee, projectScheduledPayouts, toPayoutRow } from './payouts';

const PAGE = FINANCE_PAGE_SIZE;
const OPEN_DISPUTE: DisputeStatus[] = ['received', 'evidence_required'];
const DAY_MS = 24 * 3600 * 1000;
/** A section's opening is logged once per admin in this window (AD-10 « access to this tab is itself logged »). */
const VIEW_DEDUPE_MS = 15 * 60 * 1000;

/** AD-1: the finance lists (sorts and filters are allowlists; nothing the client sends reaches SQL as text). */
export const TX_SPEC = { sorts: ['date', 'amount', 'type', 'status'], defaultSort: 'date', defaultDir: 'desc', filters: ['type', 'status', 'userId', 'atFrom', 'atTo'] } as const satisfies AdminListSpec<string, string>;
export const REFUND_REQUESTS_SPEC = { sorts: ['createdAt', 'decidedAt', 'status', 'amount', 'requester'], defaultSort: 'createdAt', defaultDir: 'asc', filters: ['status', 'reason', 'createdFrom', 'createdTo'] } as const satisfies AdminListSpec<string, string>;
export const DISPUTES_SPEC = { sorts: ['createdAt', 'status', 'amount', 'dueBy'], defaultSort: 'createdAt', defaultDir: 'desc', filters: ['status', 'createdFrom', 'createdTo'] } as const satisfies AdminListSpec<string, string>;
export const FREEZES_SPEC = { sorts: ['frozenAt', 'creator'], defaultSort: 'frozenAt', defaultDir: 'desc', filters: [] } as const satisfies AdminListSpec<string, string>;
export const ADJUSTMENTS_SPEC = { sorts: ['createdAt', 'amount', 'creator'], defaultSort: 'createdAt', defaultDir: 'desc', filters: ['creatorId', 'createdFrom', 'createdTo'] } as const satisfies AdminListSpec<string, string>;
type Q<S extends AdminListSpec<string, string>> = AdminListQuery<S['sorts'][number], S['filters'][number]>;
export type TxQuery = Q<typeof TX_SPEC>;
export type RefundRequestsQuery = Q<typeof REFUND_REQUESTS_SPEC>;
export type DisputesQuery = Q<typeof DISPUTES_SPEC>;
export type FreezesQuery = Q<typeof FREEZES_SPEC>;
export type AdjustmentsQuery = Q<typeof ADJUSTMENTS_SPEC>;

/** A fixed SQL fragment per allowlisted sort key (the only text spliced into the UNION query). */
const TX_ORDER: Record<TxQuery['sort'], string> = { date: 't.at', amount: 't.amount', type: 't.type', status: 't.status' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A single-value uuid filter (400 otherwise). */
function oneUuid(vals: string[] | undefined, key: string): string | undefined {
  if (!vals) return undefined;
  if (vals.length !== 1 || !UUID.test(vals[0]!)) throw new BadRequestException(`Filtre invalide : ${key}`);
  return vals[0];
}
/** The CSV amount: euros, as a number. */
const eur = (cents: number) => cents / 100;
const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export type FinanceSection = 'transactions' | 'refund_requests' | 'disputes' | 'payouts' | 'adjustments';

/** One row of the unified ledger read (raw SQL), before its parties are named. */
interface TxRow {
  id: string;
  type: FinanceTxType;
  status: FinanceTxStatus;
  at: Date;
  amount: number;
  fromId: string | null;
  toScope: string;
  toId: string;
  paymentId: string | null;
  total?: number;
}

/** What a refund's cause says in a timeline (the payer's request and the admin's refund have their own entries). */
const REFUND_CAUSE_NOTE: Partial<Record<AdminRefundCause, string>> = {
  closed: "La page ou l'œuvre soutenue a fermé",
  provider: 'Fait depuis le tableau de bord du prestataire',
  dispute_lost: 'Litige perdu',
};

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const byTime = (a: FinanceTimelineEntry, b: FinanceTimelineEntry) => a.at.localeCompare(b.at);
const entry = (at: Date, kind: FinanceTimelineEntry['kind'], o: Partial<Omit<FinanceTimelineEntry, 'at' | 'kind'>> = {}): FinanceTimelineEntry => ({
  at: at.toISOString(),
  kind,
  amountCents: o.amountCents ?? null,
  note: o.note ?? null,
  actor: o.actor ?? null,
});
/** An admin action in a timeline; « Compte supprimé » once that admin's account was erased (F-14 nulls the actor). */
const audited = (a: FinanceAudit & { actor: { displayName: string } | null }) =>
  entry(a.createdAt, a.action as AdminFinanceAction, { amountCents: a.amountCents, note: a.reason, actor: a.actor?.displayName ?? 'Compte supprimé' });
const ACTOR = { actor: { select: { displayName: true } } } as const;
/** A person named in a row; an erased one (F-14) is flagged: the web shows it as text, it has no financial summary. */
const PERSON = { select: { id: true, displayName: true, deletedAt: true } } as const;
const person = (a: { id: string; displayName: string; deletedAt: Date | null }): FinancePerson => ({ id: a.id, displayName: a.displayName, ...(a.deletedAt && { deleted: true as const }) });

/**
 * AD-12 « Finances » (admin only: the controller's RolesGuard re-reads the role). Reads across the ledgers; every action
 * is one Postgres transaction that also writes its FinanceAudit row (the client's idempotency key: a replay writes
 * nothing; the AD-10 trigger logs it, the admin as actor). Nothing here calls the provider: a refund is opened and asked
 * of the provider by the queued `refund` job (MR-7 machinery), a subscription cancel goes through MR-4 under its mutex.
 * A read of one person's money is logged first (`finance_view`, fail-closed, like AD-11).
 */
@Injectable()
export class AdminFinanceService {
  private readonly logger = new Logger(AdminFinanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly payouts: PayoutsService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly actionLog: ActionLogService,
    private readonly redis: RedisService,
    private readonly queue: QueueService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────────────────────────────────

  /**
   * GET /admin/finance/transactions — payments, refunds and payouts in one list, newest first. A person matches as
   * payer, as payee (their page, a work they hold or held a credit on) or as the creator paid out.
   * Without a start date it reads the last 90 days; each ledger is narrowed by its own indexed date first (a row's date
   * is never after its creation, so `createdAt >= from` keeps every row of the window).
   * ponytail: OFFSET paging inside the window; per-ledger keyset paging if a window outgrows an admin page.
   */
  async transactions(q: TxQuery): Promise<FinanceTransactionsResponse> {
    const { skip, take } = pageArgs(q);
    const rows = await this.txRows(q, skip, take);
    return { items: await this.named(rows), page: q.page, size: q.size, total: rows[0]?.total ?? 0, reconciliation: await this.reconciliation() };
  }

  /** The CSV of the same list (same window, filters and order). */
  async transactionsExport(q: TxQuery) {
    const total = (await this.txRows(q, 0, 1))[0]?.total ?? 0;
    return {
      total,
      fetchChunk: async (skip: number, take: number): Promise<(string | number | Date | null)[][]> => {
        const items = await this.named(await this.txRows(q, skip, take));
        return items.map((t) => [new Date(t.at), FINANCE_TX_TYPE_LABEL[t.type], t.from?.name ?? 'Encre & Plume', t.to?.name ?? 'Encre & Plume', eur(t.amountCents), FINANCE_TX_STATUS_LABEL[t.status]]);
      },
    };
  }

  private async txRows(q: TxQuery, skip: number, take: number): Promise<TxRow[]> {
    const types = oneOf(q.filters.type, FINANCE_TX_TYPES, 'type') ?? null;
    const statuses = oneOf(q.filters.status, FINANCE_TX_STATUSES, 'status') ?? null;
    const userId = oneUuid(q.filters.userId, 'userId') ?? null;
    const range = dateRange(q.filters, 'at');
    const from = range?.gte ?? new Date(Date.now() - FINANCE_DEFAULT_WINDOW_DAYS * DAY_MS);
    const to = range?.lte ?? null;
    const like = q.q ? likeOf(q.q) : null;
    const ids = q.ids ?? null;
    const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
    const order = Prisma.raw(`${TX_ORDER[q.sort]} ${dir}, t.id ${dir}`);
    return this.prisma.$queryRaw<TxRow[]>`
      WITH t AS (
        SELECT p.id, p.kind AS type, CASE WHEN p.status = 'paid' THEN 'succeeded' ELSE p.status END AS status,
          COALESCE(p."paidAt", p."createdAt") AS at, p."amountCents" AS amount, p."payerId" AS "fromId",
          p.scope AS "toScope", p."scopeId" AS "toId", p.id AS "paymentId",
          p."payerId", p.scope, p."scopeId", NULL::uuid AS "creatorId", a."displayName" AS who
        FROM "Payment" p LEFT JOIN "Account" a ON a.id = p."payerId" WHERE p."createdAt" >= ${from}::timestamp
        UNION ALL
        SELECT r.id, 'refund', r.status, r."createdAt", r."amountCents", NULL, 'profile', p."payerId", p.id,
          p."payerId", p.scope, p."scopeId", NULL, a."displayName"
        FROM "Refund" r JOIN "Payment" p ON p.id = r."paymentId" LEFT JOIN "Account" a ON a.id = p."payerId" WHERE r."createdAt" >= ${from}::timestamp
        UNION ALL
        SELECT o.id, 'payout',
          CASE WHEN o.status = 'processing' THEN 'pending' WHEN o.status = 'held' THEN 'held' WHEN o.status = 'paid' AND o."bankFailedAt" IS NULL THEN 'succeeded' ELSE 'failed' END,
          o."requestedAt", o."netCents", NULL, 'profile', o."creatorId", NULL,
          NULL, NULL, NULL, o."creatorId", a."displayName"
        FROM "Payout" o LEFT JOIN "Account" a ON a.id = o."creatorId" WHERE o."requestedAt" >= ${from}::timestamp
      )
      SELECT t.id, t.type, t.status, t.at, t.amount, t."fromId", t."toScope", t."toId", t."paymentId", COUNT(*) OVER()::int AS total
      FROM t
      WHERE (${types}::text[] IS NULL OR t.type = ANY(${types}::text[]))
        AND (${statuses}::text[] IS NULL OR t.status = ANY(${statuses}::text[]))
        AND t.at >= ${from}::timestamp
        AND (${to}::timestamp IS NULL OR t.at <= ${to}::timestamp)
        AND (${ids}::uuid[] IS NULL OR t.id = ANY(${ids}::uuid[]))
        AND (${like}::text IS NULL OR t.who ILIKE ${like}::text)
        AND (${userId}::uuid IS NULL
          OR t."payerId" = ${userId}::uuid
          OR t."creatorId" = ${userId}::uuid
          OR (t.scope = 'profile' AND t."scopeId" = ${userId}::uuid)
          OR (t.scope = 'project' AND t."scopeId" IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${userId}::uuid)))
      ORDER BY ${order}
      LIMIT ${take} OFFSET ${skip}`;
  }

  /** GET /admin/finance/payments/:id — the drawer: PSP ids, receipt, refunds, disputes, timeline with the admins' names. */
  async paymentDetail(adminId: string, id: string): Promise<FinancePaymentDetail> {
    const p = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        payer: PERSON,
        refunds: { orderBy: { createdAt: 'asc' } },
        refundRequests: { orderBy: { createdAt: 'asc' } },
        disputes: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!p) throw new NotFoundException('Paiement introuvable.');
    await this.viewed(adminId, 'payment', id);
    const [[transaction], disputes, audits] = await Promise.all([
      this.named([{ id: p.id, type: p.kind as FinanceTxType, status: (p.status === 'paid' ? 'succeeded' : p.status) as FinanceTxStatus, at: p.paidAt ?? p.createdAt, amount: p.amountCents, fromId: p.payerId, toScope: p.scope, toId: p.scopeId, paymentId: p.id }]),
      this.toDisputes(p.disputes.map((d) => ({ ...d, payment: p }))),
      this.prisma.financeAudit.findMany({ where: { targetType: 'payment', targetId: id }, include: ACTOR }),
    ]);
    const pending = p.refunds.filter((r) => r.status === 'pending').reduce((s, r) => s + r.amountCents, 0);
    const own = await this.ownMoney(adminId, [p]);
    const timeline = [
      p.paidAt ? entry(p.paidAt, 'payment_paid', { amountCents: p.amountCents }) : entry(p.createdAt, 'payment_failed', { amountCents: p.amountCents }),
      ...p.refundRequests.map((r) => entry(r.createdAt, 'refund_requested', { note: [REFUND_REASON_LABEL[r.reason as RefundReason], r.details].filter(Boolean).join(' : ') })),
      ...p.refunds.map((r) => {
        const note = REFUND_CAUSE_NOTE[r.reason as AdminRefundCause] ?? null;
        if (r.status === 'succeeded') return entry(r.settledAt ?? r.createdAt, 'refund_succeeded', { amountCents: r.amountCents, note });
        if (r.status === 'failed') return entry(r.settledAt ?? r.createdAt, 'refund_failed', { amountCents: r.amountCents, note: note ?? r.failureCode });
        return entry(r.createdAt, 'refund_pending', { amountCents: r.amountCents, note });
      }),
      ...disputes.flatMap((d) => d.timeline),
      ...audits.map(audited),
    ].sort(byTime);
    return {
      transaction,
      kind: p.kind as PaymentKind,
      description: p.description,
      refundedCents: p.refundedCents,
      refundableCents: Math.max(0, p.amountCents - p.refundedCents - pending),
      receiptNumber: p.receiptNumber ? receiptNumberLabel(p.receiptNumber) : null,
      providerRef: p.providerRef,
      paymentIntentRef: p.paymentIntentRef,
      refunds: p.refunds.map((r) => ({
        id: r.id,
        amountCents: r.amountCents,
        status: r.status as AdminRefundStatus,
        reason: r.reason as AdminRefundCause,
        providerRef: r.providerRef,
        creditNoteNumber: r.creditNoteNumber ? creditNoteNumberLabel(r.creditNoteNumber) : null,
        failureCode: r.failureCode,
        createdAt: r.createdAt.toISOString(),
        settledAt: iso(r.settledAt),
      })),
      disputes,
      timeline,
      ownMoney: own.has(p.id),
    };
  }

  /** GET /admin/finance/payouts/:id — the drawer of a payout row. */
  async payoutDetail(adminId: string, id: string): Promise<FinancePayoutDetail> {
    const o = await this.prisma.payout.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Versement introuvable.');
    await this.viewed(adminId, 'account', o.creatorId);
    const [transaction] = await this.named([this.payoutRow(o)]);
    const timeline = [
      entry(o.requestedAt, 'payout_requested', { amountCents: o.netCents }),
      ...(o.paidAt ? [entry(o.paidAt, 'payout_paid', { amountCents: o.netCents })] : []),
      ...(o.status === 'failed' ? [entry(o.requestedAt, 'payout_failed')] : []),
      ...(o.bankFailedAt ? [entry(o.bankFailedAt, 'payout_bank_failed', { note: o.bankFailureCode })] : []),
    ].sort(byTime);
    return { transaction, payout: toPayoutRow(o), providerRef: o.providerRef, destinationRef: o.destinationRef, bankFailureCode: o.bankFailureCode, timeline };
  }

  /** GET /admin/finance/payments/:id/receipt — the receipt as it was issued (its frozen columns); the download is logged. */
  async receipt(adminId: string, id: string): Promise<{ fileName: string; pdf: Buffer }> {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p?.receiptNumber || !p.paidAt) throw new NotFoundException('Reçu introuvable.');
    await this.actionLog.recordOrFail({ actorId: adminId, action: 'finance_view', targetType: 'payment', targetId: id, metadata: { document: 'receipt' } });
    return { fileName: receiptFileName(p.receiptNumber), pdf: await receiptPdf({ ...p, receiptNumber: p.receiptNumber, paidAt: p.paidAt }) };
  }

  /** GET /admin/finance/users/:id/summary — one person's money, as payer and as creator. */
  async summary(adminId: string, userId: string): Promise<FinanceUserSummary> {
    const person = await this.prisma.account.findUnique({ where: { id: userId }, select: { id: true, displayName: true, email: true, deletedAt: true } });
    if (!person || person.deletedAt) throw new NotFoundException('Compte introuvable.');
    await this.viewed(adminId, 'account', userId);
    const [paid, donated, subs, balance, payouts, method, freeze, adjustments, audits] = await Promise.all([
      this.prisma.payment.aggregate({ where: { payerId: userId, status: { not: 'failed' } }, _count: true, _sum: { amountCents: true, refundedCents: true } }),
      this.prisma.donation.aggregate({ where: { donorId: userId, status: 'paid' }, _count: true, _sum: { amountCents: true } }),
      this.prisma.subscription.findMany({
        where: { supporterId: userId, OR: [{ status: { in: ['active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: new Date() } }] },
        include: { tier: { select: { name: true, priceCents: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: PAGE,
      }),
      this.payouts.balance(userId),
      this.prisma.payout.findMany({ where: { creatorId: userId }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], take: 5 }),
      this.prisma.payoutMethod.findUnique({ where: { accountId: userId }, select: { ibanLast4: true, verified: true } }),
      this.prisma.payoutFreeze.findUnique({ where: { accountId: userId }, include: { frozenBy: { select: { displayName: true } }, account: PERSON } }),
      this.prisma.balanceAdjustment.findMany({ where: { creatorId: userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5, include: ADJ_INCLUDE }),
      this.prisma.financeAudit.findMany({ where: { targetType: 'account', targetId: userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PAGE, include: ACTOR }),
    ]);
    const [recipients, subAudits] = await Promise.all([
      recipientsOf(this.prisma, subs),
      subs.length ? this.prisma.financeAudit.findMany({ where: { targetType: 'subscription', targetId: { in: subs.map((s) => s.id) } }, include: ACTOR }) : [],
    ]);
    return {
      person: { id: person.id, displayName: person.displayName, email: person.email },
      payments: { count: paid._count, totalCents: paid._sum.amountCents ?? 0, refundedCents: paid._sum.refundedCents ?? 0 },
      donations: { count: donated._count, totalCents: donated._sum.amountCents ?? 0 },
      subscriptions: subs.map(
        (s): FinanceSubscription => ({
          id: s.id,
          status: s.status as FinanceSubscription['status'],
          tierName: s.tier.name,
          priceCents: s.tier.priceCents,
          recipient: recipients.get(s.scopeId) ?? null,
          currentPeriodEnd: iso(s.currentPeriodEnd),
          cancelledAt: iso(s.cancelledAt),
        }),
      ),
      balance,
      payouts: payouts.map(toPayoutRow),
      method: method && { ibanMasked: maskIban(method.ibanLast4), verified: method.verified },
      freeze: freeze && toFreeze(freeze),
      adjustments: adjustments.map(toAdjustment),
      timeline: [...audits, ...subAudits].map(audited).sort(byTime).reverse(),
    };
  }

  /** GET /admin/finance/counts — the sub-view badges. */
  async counts(): Promise<FinanceCounts> {
    const [refundRequests, disputes] = await Promise.all([
      this.prisma.refundRequest.count({ where: { status: 'pending' } }),
      this.prisma.dispute.count({ where: { status: { in: OPEN_DISPUTE } } }),
    ]);
    return { refundRequests, disputes };
  }

  private refundRequestsWhere(q: RefundRequestsQuery): Prisma.RefundRequestWhereInput {
    const status = oneOf(q.filters.status, ['pending', 'approved', 'denied'] as const, 'status') ?? ['pending'];
    const reason = oneOf(q.filters.reason, REFUND_REASONS, 'reason');
    const created = dateRange(q.filters, 'created');
    return {
      status: { in: status },
      ...(reason ? { reason: { in: reason } } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ requester: { displayName: contains(q.q) } }, { payment: { description: contains(q.q) } }] } : {}),
    };
  }

  private refundRequestsOrder(q: RefundRequestsQuery): Prisma.RefundRequestOrderByWithRelationInput[] {
    const by: Record<RefundRequestsQuery['sort'], Prisma.RefundRequestOrderByWithRelationInput> = {
      createdAt: { createdAt: q.dir },
      decidedAt: { decidedAt: q.dir },
      status: { status: q.dir },
      amount: { payment: { amountCents: q.dir } },
      requester: { requester: { displayName: q.dir } },
    };
    return [by[q.sort], { id: q.dir }];
  }

  /** GET /admin/finance/refund-requests — the MR-7 queue: « En attente » unless a status filter says otherwise. */
  async refundRequests(adminId: string, q: RefundRequestsQuery): Promise<AdminRefundRequestsResponse> {
    const where = this.refundRequestsWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.refundRequest.findMany({
        where,
        orderBy: this.refundRequestsOrder(q),
        ...pageArgs(q),
        include: { payment: true, requester: PERSON, decidedBy: { select: { displayName: true } } },
      }),
      this.prisma.refundRequest.count({ where }),
    ]);
    const [open, own] = await Promise.all([this.pendingRefunds(rows.map((r) => r.paymentId)), this.ownMoney(adminId, rows.map((r) => r.payment))]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status as RefundRequestStatus,
        reason: r.reason as RefundReason,
        details: r.details,
        createdAt: r.createdAt.toISOString(),
        decidedAt: iso(r.decidedAt),
        decisionNote: r.decisionNote,
        decidedBy: r.decidedBy?.displayName ?? null,
        requester: person(r.requester),
        payment: {
          id: r.payment.id,
          kind: r.payment.kind as PaymentKind,
          description: r.payment.description,
          amountCents: r.payment.amountCents,
          refundedCents: r.payment.refundedCents,
          refundableCents: Math.max(0, r.payment.amountCents - r.payment.refundedCents - (open.get(r.paymentId) ?? 0)),
          paidAt: iso(r.payment.paidAt),
        },
        ownMoney: own.has(r.paymentId),
      })),
      page: q.page,
      size: q.size,
      total,
    };
  }

  async refundRequestsExport(q: RefundRequestsQuery) {
    const where = this.refundRequestsWhere(q);
    return {
      total: await this.prisma.refundRequest.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | number | Date | null)[][]> => {
        const rows = await this.prisma.refundRequest.findMany({ where, orderBy: this.refundRequestsOrder(q), skip, take, include: { payment: true, requester: PERSON, decidedBy: { select: { displayName: true } } } });
        return rows.map((r) => [
          r.createdAt,
          person(r.requester).deleted ? 'Compte supprimé' : r.requester.displayName,
          r.payment.description,
          eur(r.payment.amountCents),
          REFUND_REASON_LABEL[r.reason as RefundReason] ?? r.reason,
          r.status === 'pending' ? 'En attente' : r.status === 'approved' ? 'Approuvée' : 'Refusée',
          r.decidedAt,
          r.decidedBy?.displayName ?? null,
          r.decisionNote,
        ]);
      },
    };
  }

  private disputesWhere(q: DisputesQuery): Prisma.DisputeWhereInput {
    const picked = oneOf(q.filters.status, [...DISPUTE_STATUSES, 'open'] as const, 'status');
    // « open » (the default) is every dispute still to fight.
    const status = picked ? [...new Set(picked.flatMap((s) => (s === 'open' ? OPEN_DISPUTE : [s])))] : OPEN_DISPUTE;
    const created = dateRange(q.filters, 'created');
    return {
      status: { in: status },
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ pspDisputeId: contains(q.q) }, { payment: { description: contains(q.q) } }, { payment: { payer: { displayName: contains(q.q) } } }] } : {}),
    };
  }

  private disputesOrder(q: DisputesQuery): Prisma.DisputeOrderByWithRelationInput[] {
    const by: Record<DisputesQuery['sort'], Prisma.DisputeOrderByWithRelationInput> = {
      createdAt: { createdAt: q.dir },
      status: { status: q.dir },
      amount: { amountCents: q.dir },
      dueBy: { dueBy: { sort: q.dir, nulls: 'last' } },
    };
    return [by[q.sort], { id: q.dir }];
  }

  /** GET /admin/finance/disputes — the chargeback worklist (still to fight by default), newest first. */
  async disputes(q: DisputesQuery): Promise<FinanceDisputesResponse> {
    const where = this.disputesWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.dispute.findMany({ where, orderBy: this.disputesOrder(q), ...pageArgs(q), include: { payment: { include: { payer: PERSON } } } }),
      this.prisma.dispute.count({ where }),
    ]);
    return { items: await this.toDisputes(rows), page: q.page, size: q.size, total };
  }

  async disputesExport(q: DisputesQuery) {
    const where = this.disputesWhere(q);
    return {
      total: await this.prisma.dispute.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | number | Date | null)[][]> => {
        const rows = await this.prisma.dispute.findMany({ where, orderBy: this.disputesOrder(q), skip, take, include: { payment: { include: { payer: PERSON } } } });
        return rows.map((d) => [
          d.createdAt,
          person(d.payment.payer).deleted ? 'Compte supprimé' : d.payment.payer.displayName,
          d.payment.description,
          d.pspDisputeId,
          eur(d.amountCents),
          DISPUTE_STATUS_LABEL[d.status as DisputeStatus] ?? d.status,
          d.reason,
          d.dueBy,
          d.resolvedAt,
        ]);
      },
    };
  }

  private freezesWhere(q: FreezesQuery): Prisma.PayoutFreezeWhereInput {
    return {
      ...(q.ids ? { accountId: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ reason: contains(q.q) }, { account: { displayName: contains(q.q) } }] } : {}),
    };
  }

  private freezesOrder(q: FreezesQuery): Prisma.PayoutFreezeOrderByWithRelationInput[] {
    return [q.sort === 'creator' ? { account: { displayName: q.dir } } : { frozenAt: q.dir }, { accountId: q.dir }];
  }

  /** GET /admin/finance/payout-freezes — every creator whose payouts are frozen. */
  async freezes(q: FreezesQuery): Promise<PayoutFreezesResponse> {
    const where = this.freezesWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.payoutFreeze.findMany({ where, orderBy: this.freezesOrder(q), ...pageArgs(q), include: { frozenBy: { select: { displayName: true } }, account: PERSON } }),
      this.prisma.payoutFreeze.count({ where }),
    ]);
    return { items: rows.map(toFreeze), page: q.page, size: q.size, total };
  }

  async freezesExport(q: FreezesQuery) {
    const where = this.freezesWhere(q);
    return {
      total: await this.prisma.payoutFreeze.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | Date | null)[][]> => {
        const rows = await this.prisma.payoutFreeze.findMany({ where, orderBy: this.freezesOrder(q), skip, take, include: { frozenBy: { select: { displayName: true } }, account: PERSON } });
        return rows.map((f) => [f.frozenAt, person(f.account).deleted ? 'Compte supprimé' : f.account.displayName, f.reason, f.frozenBy?.displayName ?? null]);
      },
    };
  }

  private adjustmentsWhere(q: AdjustmentsQuery): Prisma.BalanceAdjustmentWhereInput {
    const creatorId = oneUuid(q.filters.creatorId, 'creatorId');
    const created = dateRange(q.filters, 'created');
    return {
      ...(creatorId ? { creatorId } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ reason: contains(q.q) }, { creator: { displayName: contains(q.q) } }] } : {}),
    };
  }

  private adjustmentsOrder(q: AdjustmentsQuery): Prisma.BalanceAdjustmentOrderByWithRelationInput[] {
    const by: Record<AdjustmentsQuery['sort'], Prisma.BalanceAdjustmentOrderByWithRelationInput> = {
      createdAt: { createdAt: q.dir },
      amount: { amountCents: q.dir },
      creator: { creator: { displayName: q.dir } },
    };
    return [by[q.sort], { id: q.dir }];
  }

  /** GET /admin/finance/adjustments — every manual adjustment (or one creator's), newest first. */
  async adjustments(q: AdjustmentsQuery): Promise<BalanceAdjustmentsResponse> {
    const where = this.adjustmentsWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.balanceAdjustment.findMany({ where, orderBy: this.adjustmentsOrder(q), ...pageArgs(q), include: ADJ_INCLUDE }),
      this.prisma.balanceAdjustment.count({ where }),
    ]);
    return { items: rows.map(toAdjustment), page: q.page, size: q.size, total };
  }

  async adjustmentsExport(q: AdjustmentsQuery) {
    const where = this.adjustmentsWhere(q);
    return {
      total: await this.prisma.balanceAdjustment.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | number | Date | null)[][]> => {
        const rows = await this.prisma.balanceAdjustment.findMany({ where, orderBy: this.adjustmentsOrder(q), skip, take, include: ADJ_INCLUDE });
        return rows.map(toAdjustment).map((a, i) => [rows[i]!.createdAt, a.creator.deleted ? 'Compte supprimé' : a.creator.displayName, eur(a.amountCents), a.reason, a.admin]);
      },
    };
  }

  // ── Actions (each: one transaction with its audit row; replays write nothing) ──────────────────────

  /** POST /admin/finance/refund-requests/:id/approve — the remainder unless an amount is given (capped server-side). */
  async approve(adminId: string, requestId: string, b: ApproveRefundRequestBody): Promise<FinanceActionResult> {
    const paymentId = await this.requestPayment(requestId);
    await this.notMyPayment(adminId, paymentId);
    return onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'refund_request_approved', targetId: paymentId }, () =>
      this.refunds.decide(requestId, adminId, { approve: true, amountCents: b.amountCents, note: b.note }, b.idempotencyKey),
    );
  }

  /** POST /admin/finance/refund-requests/:id/deny — the motif is required and sent to the requester. */
  async deny(adminId: string, requestId: string, b: DenyRefundRequestBody): Promise<FinanceActionResult> {
    const paymentId = await this.requestPayment(requestId);
    await this.notMyPayment(adminId, paymentId);
    return onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'refund_request_denied', targetId: paymentId }, () =>
      this.refunds.decide(requestId, adminId, { approve: false, note: b.note }, b.idempotencyKey),
    );
  }

  /** POST /admin/finance/payments/:id/refund — an admin-initiated refund, the same execution path as an approval. */
  async refund(adminId: string, paymentId: string, b: AdminRefundBody): Promise<FinanceActionResult> {
    await this.notMyPayment(adminId, paymentId);
    return onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'refund_issued', targetId: paymentId }, () =>
      this.refunds.refundPayment(paymentId, adminId, { amountCents: b.amountCents, note: b.reason }, b.idempotencyKey),
    );
  }

  /**
   * PATCH /admin/finance/disputes/:id — the staff's note on an open dispute (a call made, evidence sent), and its own
   * « Preuves envoyées » flag. The status is the provider's alone (won and lost move money); a closed dispute takes none.
   */
  async updateDispute(adminId: string, id: string, b: UpdateDisputeBody): Promise<FinanceActionResult> {
    const reason = required(b.note, 'La note');
    if (!(await this.prisma.dispute.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Litige introuvable.');
    return onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'dispute_updated', targetId: id }, () =>
      this.prisma.$transaction(async (tx) => {
        const { count } = await tx.dispute.updateMany({ where: { id, status: { in: OPEN_DISPUTE } }, data: { updatedAt: new Date(), ...(b.evidenceSubmitted && { evidenceSubmittedAt: new Date() }) } });
        if (!count) throw new ConflictException('Ce litige est clos : le prestataire a tranché.');
        await recordFinanceAudit(tx, { actorId: adminId, action: 'dispute_updated', targetType: 'dispute', targetId: id, reason, idempotencyKey: b.idempotencyKey });
      }),
    );
  }

  /**
   * POST /admin/finance/creators/:id/payout-freeze — no payout until lifted; earnings keep accruing. Under the payee lock
   * (the one createPayout takes): a withdrawal either committed before (its payout is parked here) or is refused after.
   * A payout still in flight is parked (« held »): the job never transfers it; one the provider may already have
   * received is named in the answer (the reconciliation tells if it was).
   */
  async freeze(adminId: string, creatorId: string, b: FinanceReasonBody): Promise<FinanceActionResult> {
    const reason = required(b.reason);
    this.notMe(adminId, creatorId);
    await this.person(creatorId);
    const res = await onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'payout_frozen', targetId: creatorId }, () =>
      this.prisma.$transaction(async (tx) => {
        await lockPayee(tx, creatorId);
        const { count } = await tx.payoutFreeze.createMany({ data: [{ accountId: creatorId, reason, frozenById: adminId }], skipDuplicates: true });
        if (!count) throw new ConflictException('Les versements de cette personne sont déjà gelés.');
        await tx.payout.updateMany({ where: { creatorId, status: 'processing' }, data: { status: 'held' } });
        await recordFinanceAudit(tx, { actorId: adminId, action: 'payout_frozen', targetType: 'account', targetId: creatorId, reason, idempotencyKey: b.idempotencyKey });
      }),
    );
    // The motif stays the staff's (it may be a fraud suspicion): the creator is told to ask the support.
    if (!res.replayed) await this.tell(creatorId, 'payout', PAYOUTS_FROZEN_MESSAGE, res.id);
    const held = await this.prisma.payout.findMany({ where: { creatorId, status: 'held' }, select: { id: true, netCents: true }, orderBy: { requestedAt: 'asc' } });
    return { ...res, heldPayouts: held };
  }

  /** POST /admin/finance/creators/:id/payout-unfreeze */
  async unfreeze(adminId: string, creatorId: string, b: FinanceReasonBody): Promise<FinanceActionResult> {
    const reason = required(b.reason);
    this.notMe(adminId, creatorId);
    await this.person(creatorId);
    let parked: { id: string; redriveCount: number }[] = [];
    const res = await onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'payout_unfrozen', targetId: creatorId }, () =>
      this.prisma.$transaction(async (tx) => {
        await lockPayee(tx, creatorId);
        const { count } = await tx.payoutFreeze.deleteMany({ where: { accountId: creatorId } });
        if (!count) throw new ConflictException('Les versements de cette personne ne sont pas gelés.');
        // The parked payouts go on (a fresh job key each: the first job finished when it parked them).
        await tx.payout.updateMany({ where: { creatorId, status: 'held' }, data: { status: 'processing', redriveCount: { increment: 1 }, redrivenAt: new Date() } });
        parked = await tx.payout.findMany({ where: { creatorId, status: 'processing' }, select: { id: true, redriveCount: true } });
        await recordFinanceAudit(tx, { actorId: adminId, action: 'payout_unfrozen', targetType: 'account', targetId: creatorId, reason, idempotencyKey: b.idempotencyKey });
      }),
    );
    for (const p of parked) await enqueuePayout(this.queue, p.id, p.redriveCount).catch((e: Error) => this.logger.error(`payout ${p.id} not queued (the re-drive will): ${e.message}`));
    if (!res.replayed) await this.tell(creatorId, 'payout', 'Vos versements sont de nouveau actifs : vos gains disponibles peuvent être versés.', res.id);
    return res;
  }

  /** POST /admin/finance/creators/:id/adjustments — append-only (a correction is a new entry), counted in the balance at once. */
  async adjust(adminId: string, creatorId: string, b: BalanceAdjustmentBody): Promise<FinanceActionResult> {
    const reason = required(b.reason);
    // MR-6 × F-14: the platform's own motif (an erased account's balance moved after the hold) is never an admin's.
    if (reason.toLowerCase() === ERASED_BALANCE_FORFEIT) throw new BadRequestException('Ce motif est réservé à la plateforme : écrivez le vôtre.');
    if (!Number.isInteger(b.amountCents) || b.amountCents === 0) throw new BadRequestException("Le montant de l'ajustement doit être un nombre de centimes non nul.");
    this.notMe(adminId, creatorId);
    await this.person(creatorId);
    const res = await onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'balance_adjusted', targetId: creatorId }, () =>
      this.prisma.$transaction(async (tx) => {
        await tx.balanceAdjustment.create({ data: { creatorId, amountCents: b.amountCents, reason, adminId } });
        await recordFinanceAudit(tx, { actorId: adminId, action: 'balance_adjusted', targetType: 'account', targetId: creatorId, amountCents: b.amountCents, reason, idempotencyKey: b.idempotencyKey });
      }),
    );
    if (!res.replayed) {
      const signed = `${b.amountCents > 0 ? '+' : '-'}${eurosLabel(Math.abs(b.amountCents))}`;
      await this.tell(creatorId, 'payout', `Votre solde de versements a été ajusté de ${signed} par l'équipe Encre & Plume (versé tel quel, sans commission) : ${reason}`, res.id);
    }
    return res;
  }

  /** POST /admin/finance/subscriptions/:id/cancel — MR-4's cancel on the supporter's behalf (support, an account-access loss). */
  async cancelSubscription(adminId: string, id: string, b: FinanceReasonBody): Promise<FinanceActionResult> {
    const reason = required(b.reason);
    const sub = await this.prisma.subscription.findUnique({ where: { id }, select: { supporterId: true, scope: true, scopeId: true } });
    if (!sub) throw new NotFoundException('Abonnement introuvable.');
    this.notMe(adminId, sub.supporterId);
    await this.notMyScope(adminId, sub);
    const res = await onceByKey(this.prisma, { idempotencyKey: b.idempotencyKey, action: 'subscription_cancelled_by_staff', targetId: id }, () =>
      this.subscriptions.cancel(sub.supporterId, id, { adminId, reason, idempotencyKey: b.idempotencyKey }),
    );
    if (!res.replayed) {
      const to = (await recipientsOf(this.prisma, [sub])).get(sub.scopeId);
      await this.tell(sub.supporterId, 'payment', `Votre abonnement${to ? ` à ${to}` : ''} a été résilié par l'équipe Encre & Plume : ${reason}`, res.id);
    }
    return res;
  }

  /** GET /admin/finance/payout-projection — what the next monthly run would pay if it ran now (« Versements »). */
  projection(): Promise<PayoutProjection> {
    return projectScheduledPayouts(this.prisma);
  }

  /**
   * AD-10 « access to this tab is itself logged »: a section's list read is logged once per admin per 15 minutes (a
   * filter change or a page turn is the same visit), fail-closed like every finance read.
   */
  async visited(adminId: string, section: FinanceSection): Promise<void> {
    const recent = await this.prisma.userActionLog.findFirst({
      where: { actorId: adminId, action: 'finance_view', targetType: null, createdAt: { gte: new Date(Date.now() - VIEW_DEDUPE_MS) }, metadata: { path: ['section'], equals: section } },
      select: { id: true },
    });
    if (!recent) await this.actionLog.recordOrFail({ actorId: adminId, action: 'finance_view', metadata: { section } });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────────────────────────

  /** No self-service: an admin never acts on money that is their own; another admin must. */
  private notMe(adminId: string, accountId: string): void {
    if (adminId === accountId) throw new ForbiddenException(FINANCE_SELF_ACTION_MESSAGE);
  }

  /** …nor on a payment they made or that went to them (their page, a work they hold or held a credit on). */
  private async notMyPayment(adminId: string, paymentId: string): Promise<void> {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { payerId: true, scope: true, scopeId: true } });
    if (!p) return; // the action answers its own 404
    this.notMe(adminId, p.payerId);
    await this.notMyScope(adminId, p);
  }

  /** The payments the admin paid or received (their page, a work they hold or held a credit on): one query for the works. */
  private async ownMoney(adminId: string, payments: { id: string; payerId: string; scope: string; scopeId: string }[]): Promise<Set<string>> {
    const workIds = [...new Set(payments.filter((p) => p.scope === 'project').map((p) => p.scopeId))];
    const credited = workIds.length
      ? new Set((await this.prisma.workCreator.findMany({ where: { accountId: adminId, workId: { in: workIds } }, select: { workId: true } })).map((c) => c.workId))
      : new Set<string>();
    return new Set(
      payments.filter((p) => p.payerId === adminId || (p.scope === 'profile' ? p.scopeId === adminId : credited.has(p.scopeId))).map((p) => p.id),
    );
  }

  private async notMyScope(adminId: string, s: { scope: string; scopeId: string }): Promise<void> {
    if (s.scope === 'profile') return this.notMe(adminId, s.scopeId);
    if (await this.prisma.workCreator.count({ where: { workId: s.scopeId, accountId: adminId } })) throw new ForbiddenException(FINANCE_SELF_ACTION_MESSAGE);
  }

  /** AD-12 × AD-11: a read of one person's money is logged before anything is served (fail-closed). */
  private viewed(adminId: string, targetType: 'payment' | 'account', targetId: string): Promise<void> {
    return this.actionLog.recordOrFail({ actorId: adminId, action: 'finance_view', targetType, targetId });
  }

  private async person(id: string): Promise<void> {
    const a = await this.prisma.account.findUnique({ where: { id }, select: { deletedAt: true } });
    if (!a || a.deletedAt) throw new NotFoundException('Compte introuvable.');
  }

  private async requestPayment(requestId: string): Promise<string> {
    const r = await this.prisma.refundRequest.findUnique({ where: { id: requestId }, select: { paymentId: true } });
    if (!r) throw new NotFoundException('Demande introuvable.');
    return r.paymentId;
  }

  /** Σ refunds still pending, per payment (one query). */
  private async pendingRefunds(paymentIds: string[]): Promise<Map<string, number>> {
    if (!paymentIds.length) return new Map();
    const rows = await this.prisma.refund.groupBy({ by: ['paymentId'], where: { paymentId: { in: paymentIds }, status: 'pending' }, _sum: { amountCents: true } });
    return new Map(rows.map((r) => [r.paymentId, r._sum.amountCents ?? 0]));
  }

  private payoutRow(o: Payout): TxRow {
    const status: FinanceTxStatus = o.status === 'processing' ? 'pending' : o.status === 'held' ? 'held' : o.status === 'paid' && !o.bankFailedAt ? 'succeeded' : 'failed';
    return { id: o.id, type: 'payout', status, at: o.requestedAt, amount: o.netCents, fromId: null, toScope: 'profile', toId: o.creatorId, paymentId: null };
  }

  /** The parties of each row, named: one query per kind (accounts, works, freezes), never per row. */
  private async named(rows: TxRow[]): Promise<FinanceTransaction[]> {
    const accountIds = [...new Set(rows.flatMap((r) => [r.fromId, r.toScope === 'profile' ? r.toId : null]).filter((x): x is string => !!x))];
    const workIds = [...new Set(rows.filter((r) => r.toScope === 'project').map((r) => r.toId))];
    const [accounts, works, frozen] = await Promise.all([
      accountIds.length ? this.prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true, deletedAt: true } }) : [],
      workIds.length ? this.prisma.work.findMany({ where: { id: { in: workIds } }, select: { id: true, title: true } }) : [],
      accountIds.length ? this.prisma.payoutFreeze.findMany({ where: { accountId: { in: accountIds } }, select: { accountId: true } }) : [],
    ]);
    const name = new Map<string, string>([...accounts.map((a) => [a.id, a.displayName] as const), ...works.map((w) => [w.id, w.title] as const)]);
    const frozenIds = new Set(frozen.map((f) => f.accountId));
    const erased = new Set(accounts.filter((a) => a.deletedAt).map((a) => a.id));
    const account = (id: string): FinanceParty => ({ kind: 'account', id, name: name.get(id) ?? 'Compte supprimé', payoutsFrozen: frozenIds.has(id), ...(erased.has(id) && { deleted: true as const }) });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      at: r.at.toISOString(),
      amountCents: r.amount,
      currency: 'eur',
      from: r.fromId ? account(r.fromId) : null,
      to: r.toScope === 'project' ? { kind: 'work', id: r.toId, name: name.get(r.toId) ?? 'Œuvre supprimée' } : account(r.toId),
      paymentId: r.paymentId,
    }));
  }

  /** Disputes with what the ledger held for each (the hold entry, keyed by the provider's dispute id) and their history. */
  private async toDisputes(
    rows: (Dispute & { payment: { id: string; description: string; amountCents: number; payer: { id: string; displayName: string; deletedAt: Date | null } } })[],
  ): Promise<FinanceDispute[]> {
    if (!rows.length) return [];
    const [holds, audits] = await Promise.all([
      this.prisma.earning.findMany({ where: { providerRef: { in: rows.map((d) => d.pspDisputeId) } }, select: { providerRef: true, amountCents: true } }),
      this.prisma.financeAudit.findMany({ where: { targetType: 'dispute', targetId: { in: rows.map((d) => d.id) } }, include: ACTOR }),
    ]);
    const held = new Map(holds.map((h) => [h.providerRef, -h.amountCents]));
    return rows.map((d) => ({
      id: d.id,
      pspDisputeId: d.pspDisputeId,
      status: d.status as DisputeStatus,
      amountCents: d.amountCents,
      reason: d.reason,
      dueBy: iso(d.dueBy),
      resolvedAt: iso(d.resolvedAt),
      createdAt: d.createdAt.toISOString(),
      payment: { id: d.payment.id, description: d.payment.description, amountCents: d.payment.amountCents, payer: person(d.payment.payer) },
      heldCents: held.get(d.pspDisputeId) ?? 0,
      evidenceSubmittedAt: iso(d.evidenceSubmittedAt),
      timeline: [
        entry(d.createdAt, 'dispute_opened', { amountCents: d.amountCents, note: d.reason }),
        ...audits.filter((a) => a.targetId === d.id).map(audited),
        ...(d.resolvedAt && (d.status === 'won' || d.status === 'lost') ? [entry(d.resolvedAt, d.status === 'won' ? 'dispute_won' : 'dispute_lost', { amountCents: held.get(d.pspDisputeId) ?? null })] : []),
      ].sort(byTime),
    }));
  }

  private async reconciliation(): Promise<FinanceTransactionsResponse['reconciliation']> {
    const raw = await this.redis.get(RECONCILIATION_KEY).catch(() => null);
    if (!raw) return null;
    try {
      const r = JSON.parse(raw) as { at: string; drift: Record<string, number>; ids?: Record<string, string[]> };
      return { at: r.at, drift: r.drift, ids: r.ids ?? {} };
    } catch {
      return null;
    }
  }

  /** The person is told in-app and by e-mail, best-effort (the action is the record); an erased account is not. */
  private async tell(accountId: string, type: 'payout' | 'payment', message: string, auditId: string): Promise<void> {
    try {
      const a = await this.prisma.account.findUnique({ where: { id: accountId }, select: { email: true, displayName: true, deletedAt: true } });
      if (!a || a.deletedAt) return;
      await this.notifications.create({ recipientId: accountId, type, message });
      await this.email.send('finance_notice', a.email, { displayName: a.displayName, notice: message }, { idempotencyKey: `finance-${auditId}` });
    } catch (e) {
      this.logger.error(`finance notice ${auditId} not sent: ${(e as Error).message}`);
    }
  }
}

const ADJ_INCLUDE = { creator: PERSON, admin: { select: { displayName: true } } } as const;

function toAdjustment(a: { id: string; amountCents: number; reason: string; createdAt: Date; creator: { id: string; displayName: string; deletedAt: Date | null }; admin: { displayName: string } | null }): BalanceAdjustmentDto {
  // MR-6 × F-14: an erased account's old balance moved to the platform (no admin): its motif key, shown in French, by the platform.
  const platform = a.reason === ERASED_BALANCE_FORFEIT;
  return {
    id: a.id,
    creator: person(a.creator),
    amountCents: a.amountCents,
    reason: platform ? ERASED_BALANCE_FORFEIT_LABEL : a.reason,
    admin: platform ? 'Encre & Plume' : (a.admin?.displayName ?? null),
    createdAt: a.createdAt.toISOString(),
  };
}

function toFreeze(f: { reason: string; frozenAt: Date; frozenBy: { displayName: string } | null; account: { id: string; displayName: string; deletedAt: Date | null } }): PayoutFreezeDto {
  return { id: f.account.id, creator: person(f.account), reason: f.reason, frozenBy: f.frozenBy?.displayName ?? null, frozenAt: f.frozenAt.toISOString() };
}

/** Motif obligatoire on every action. */
function required(raw: string | undefined, what = 'Le motif'): string {
  const r = raw?.trim();
  if (!r) throw new BadRequestException(`${what} est obligatoire.`);
  return r;
}
