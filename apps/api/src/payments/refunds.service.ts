import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type Payment, type Refund, type RefundRequest } from '@prisma/client';
import {
  GOODWILL_REFUND_WINDOW_DAYS,
  creditNoteNumberLabel,
  receiptNumberLabel,
  type CreateRefundRequestBody,
  type PaymentDto,
  type PaymentKind,
  type PaymentStatus,
  type PaymentsResponse,
  type RefundReason,
  type RefundRequestStatus,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { ActionLogService } from '../action-log/action-log.service';
import { enqueueRefund, eurosLabel, openRefund } from './refunds';
import { recordFinanceAudit } from './finance-audit';
import { creditNoteFileName, creditNotePdf, frenchDate, receiptFileName, receiptPdf, recipientsOf } from './receipts';

const PAGE = 20;
const DAY_MS = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALREADY_OPEN = 'Une demande de remboursement est déjà en cours pour ce paiement.';

type Row = Payment & { refundRequests: RefundRequest[]; refunds: Refund[] };
/** What a row of « Mes paiements » reads: its latest request and its credit notes (settled refunds). */
const ROW_INCLUDE = {
  refundRequests: { orderBy: { createdAt: 'desc' }, take: 1 },
  // Every refund that was given its credit note, an undone one included: an issued document is never withdrawn.
  refunds: { where: { creditNoteNumber: { not: null } }, orderBy: { creditNoteNumber: 'asc' } },
} satisfies Prisma.PaymentInclude;

/** After a refusal, a new request on the same payment waits this long (fix round 1, abuse limit). */
const RETRY_AFTER_DENIAL_DAYS = 30;
/** Open (pending) requests one account may have at once (fix round 1, abuse limit). */
const MAX_OPEN_REQUESTS = 5;

/**
 * Why a payment cannot be refunded on request now (null: it can). The server's rule; the page only mirrors it.
 * `latest`: its latest request; `openCount`: the payer's pending requests, all payments together.
 */
function refusal(p: Payment, latest: RefundRequest | null, openCount: number, now: Date): string | null {
  if (p.status === 'failed') return "Ce paiement n'a pas abouti : il n'y a rien à rembourser.";
  if (p.refundedCents >= p.amountCents) return 'Ce paiement est déjà remboursé.';
  if (latest?.status === 'pending') return ALREADY_OPEN;
  if (!p.paidAt || p.paidAt.getTime() < now.getTime() - GOODWILL_REFUND_WINDOW_DAYS * DAY_MS) {
    return `Le délai de ${GOODWILL_REFUND_WINDOW_DAYS} jours pour demander un remboursement est dépassé.`;
  }
  const again = latest?.status === 'denied' && latest.decidedAt ? new Date(latest.decidedAt.getTime() + RETRY_AFTER_DENIAL_DAYS * DAY_MS) : null;
  if (again && again > now) return `Une nouvelle demande sur ce paiement sera possible le ${frenchDate(again)}.`;
  if (openCount >= MAX_OPEN_REQUESTS) return `Vous avez déjà ${MAX_OPEN_REQUESTS} demandes de remboursement en attente : attendez la réponse de l'équipe.`;
  return null;
}

/**
 * MR-7 « Mes paiements »: the caller's own payments (the session decides whose, never a client claim), their receipts and
 * the refund requests on them. The decision is the staff's (AD-12): `decide` and `refundPayment` are its seam, called by
 * its admin-only endpoints, and share the one refund machinery (payments/refunds.ts) with the automatic refunds.
 * Nothing here calls the provider: a refund is opened in a transaction and asked of the provider by the queued job.
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly actionLog: ActionLogService,
  ) {}

  /** GET /me/payments — newest first, keyset on (createdAt, id). */
  async list(me: string, q: { cursor?: string }, pageSize = PAGE): Promise<PaymentsResponse> {
    const [at, id] = q.cursor ? q.cursor.split('~') : [];
    const cursorAt = new Date(at);
    if (q.cursor && (Number.isNaN(cursorAt.getTime()) || !UUID.test(id ?? ''))) throw new BadRequestException('Curseur de pagination invalide.');
    const rows = await this.prisma.payment.findMany({
      where: { payerId: me, ...(q.cursor && { OR: [{ createdAt: { lt: cursorAt } }, { createdAt: cursorAt, id: { lt: id } }] }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: ROW_INCLUDE,
      take: pageSize + 1,
    });
    const page = rows.slice(0, pageSize);
    const last = page[page.length - 1];
    return { items: await this.toDtos(page, await this.openRequests(me)), nextCursor: rows.length > pageSize ? `${last.createdAt.toISOString()}~${last.id}` : null };
  }

  /** GET /me/payments/:id/receipt — the PDF of one of my paid payments, as it was issued (its frozen columns only). */
  async receipt(me: string, id: string): Promise<{ fileName: string; pdf: Buffer }> {
    const p = await this.prisma.payment.findFirst({ where: { id, payerId: me } });
    if (!p?.receiptNumber || !p.paidAt) throw new NotFoundException('Reçu introuvable.');
    return { fileName: receiptFileName(p.receiptNumber), pdf: await receiptPdf({ ...p, receiptNumber: p.receiptNumber, paidAt: p.paidAt }) };
  }

  /** GET /me/payments/:id/credit-notes/:refundId — the credit note (« avoir ») of a refund settled on one of my payments (undone since included). */
  async creditNote(me: string, paymentId: string, refundId: string): Promise<{ fileName: string; pdf: Buffer }> {
    // Issued once settled; still the payer's when its refund was undone later (shown as cancelled, never withdrawn).
    const r = await this.prisma.refund.findFirst({ where: { id: refundId, paymentId, creditNoteNumber: { not: null }, payment: { payerId: me } }, include: { payment: true } });
    if (!r?.creditNoteNumber || !r.settledAt || !r.payment.receiptNumber || !r.payment.paidAt) throw new NotFoundException('Avoir introuvable.');
    return {
      fileName: creditNoteFileName(r.creditNoteNumber),
      pdf: await creditNotePdf({
        creditNoteNumber: r.creditNoteNumber,
        settledAt: r.settledAt,
        amountCents: r.amountCents,
        receipt: { ...r.payment, receiptNumber: r.payment.receiptNumber, paidAt: r.payment.paidAt },
      }),
    };
  }

  /**
   * POST /me/payments/:id/refund-request — a pending request on one of my payments, inside the window, none open
   * (the partial unique index is the real guard). Logged (AD-10 `refund_requested`). The amount is the staff's call.
   */
  async requestRefund(me: string, id: string, body: CreateRefundRequestBody, client: { ip?: string | null; userAgent?: string | null } = {}): Promise<PaymentDto> {
    const p = await this.prisma.payment.findFirst({ where: { id, payerId: me }, include: { refundRequests: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!p) throw new NotFoundException('Paiement introuvable.');
    const why = refusal(p, p.refundRequests[0] ?? null, await this.openRequests(me), new Date());
    if (why) throw new ConflictException(why);
    try {
      await this.prisma.refundRequest.create({ data: { paymentId: id, requesterId: me, reason: body.reason, details: body.details?.trim() || null } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(ALREADY_OPEN);
      throw e;
    }
    await this.actionLog.record({ actorId: me, action: 'refund_requested', targetType: 'payment', targetId: id, metadata: { reason: body.reason }, ip: client.ip, userAgent: client.userAgent });
    const fresh = await this.prisma.payment.findUniqueOrThrow({ where: { id }, include: ROW_INCLUDE });
    return (await this.toDtos([fresh], await this.openRequests(me)))[0];
  }

  /**
   * AD-12's seam: the staff's decision on a pending request. Approved: the refund is opened in the same transaction
   * (the remainder unless an amount is given, capped server-side) and queued after commit. Refused: the motif is required
   * and sent to the payer. The caller enforces the admin role. Returns the refund opened (null on a refusal).
   * `idempotencyKey` (AD-12): the decision's audit row, in the same transaction (a second one with the key rolls back).
   */
  async decide(
    requestId: string,
    staffId: string,
    d: { approve: true; amountCents?: number; note?: string } | { approve: false; note: string },
    idempotencyKey?: string,
  ): Promise<Refund | null> {
    const note = d.note?.trim() || null;
    if (!d.approve && !note) throw new BadRequestException('Le motif du refus est obligatoire.');
    const { refund, paymentId } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "RefundRequest" WHERE id = ${requestId}::uuid FOR UPDATE`;
      const request = await tx.refundRequest.findUnique({ where: { id: requestId } });
      if (!request) throw new NotFoundException('Demande introuvable.');
      if (request.status !== 'pending') throw new ConflictException('Cette demande a déjà été traitée.');
      await tx.refundRequest.update({
        where: { id: requestId },
        data: { status: d.approve ? 'approved' : 'denied', decidedById: staffId, decidedAt: new Date(), decisionNote: note },
      });
      const opened = d.approve ? await openRefund(tx, request.paymentId, { amountCents: d.amountCents, reason: 'request', requestId, actorId: staffId }) : null;
      if (idempotencyKey) {
        await recordFinanceAudit(tx, {
          actorId: staffId,
          action: d.approve ? 'refund_request_approved' : 'refund_request_denied',
          targetType: 'payment',
          targetId: request.paymentId,
          amountCents: opened?.amountCents,
          reason: note ?? 'Demande acceptée',
          idempotencyKey,
        });
      }
      return { refund: opened, paymentId: request.paymentId };
    });
    if (refund) await this.queued(refund);
    await this.tell(paymentId, (when) =>
      refund
        ? `Votre demande de remboursement pour le paiement du ${when} est acceptée : ${eurosLabel(refund.amountCents)} vous seront rendus sur votre moyen de paiement.`
        : `Votre demande de remboursement pour le paiement du ${when} est refusée : ${note}`,
    );
    return refund;
  }

  /** AD-12's seam: a refund the staff starts on any payment (motif required, sent to the payer). Same machinery. */
  async refundPayment(paymentId: string, staffId: string, o: { amountCents?: number; note: string }, idempotencyKey?: string): Promise<Refund> {
    const note = o.note?.trim();
    if (!note) throw new BadRequestException('Le motif du remboursement est obligatoire.');
    const refund = await this.prisma.$transaction(async (tx) => {
      const opened = await openRefund(tx, paymentId, { amountCents: o.amountCents, reason: 'admin', actorId: staffId });
      if (idempotencyKey) {
        await recordFinanceAudit(tx, { actorId: staffId, action: 'refund_issued', targetType: 'payment', targetId: paymentId, amountCents: opened.amountCents, reason: note, idempotencyKey });
      }
      return opened;
    });
    await this.queued(refund);
    await this.tell(paymentId, (when) => `Votre paiement du ${when} vous est remboursé à hauteur de ${eurosLabel(refund.amountCents)} : ${note}`);
    return refund;
  }

  /** A lost enqueue is picked up by the money re-drive (payouts.ts redriveMoney): never an error for the caller. */
  private async queued(refund: Refund): Promise<void> {
    await enqueueRefund(this.queue, refund.id).catch((e: Error) => this.logger.error(`refund ${refund.id} not queued (the re-drive will): ${e.message}`));
  }

  /** The payer is told in-app and by e-mail, best-effort (the decision is the record); an erased payer is not. */
  private async tell(paymentId: string, notice: (when: string) => string): Promise<void> {
    try {
      const p = await this.prisma.payment.findUnique({
        where: { id: paymentId },
        select: { payerId: true, createdAt: true, paidAt: true, payer: { select: { email: true, displayName: true, deletedAt: true } } },
      });
      if (!p || p.payer.deletedAt) return;
      const message = notice(frenchDate(p.paidAt ?? p.createdAt));
      await this.notifications.create({ recipientId: p.payerId, type: 'payment', refId: paymentId, message });
      await this.email.send('refund_update', p.payer.email, { displayName: p.payer.displayName, notice: message });
    } catch (e) {
      this.logger.error(`refund notice for payment ${paymentId} failed: ${(e as Error).message}`);
    }
  }

  private async describe(rows: Pick<Payment, 'kind' | 'scope' | 'scopeId' | 'tierId'>[]) {
    const tierIds = [...new Set(rows.map((r) => r.tierId).filter((t): t is string => !!t))];
    const [recipients, tiers] = await Promise.all([
      recipientsOf(this.prisma, rows),
      tierIds.length ? this.prisma.supportTier.findMany({ where: { id: { in: tierIds } }, select: { id: true, name: true } }) : [],
    ]);
    const tierName = new Map(tiers.map((t) => [t.id, t.name]));
    return rows.map((r) => ({ kind: r.kind as PaymentKind, tierName: (r.tierId && tierName.get(r.tierId)) || null, recipient: recipients.get(r.scopeId) ?? null }));
  }

  private openRequests(me: string): Promise<number> {
    return this.prisma.refundRequest.count({ where: { requesterId: me, status: 'pending' } });
  }

  private async toDtos(rows: Row[], openCount: number): Promise<PaymentDto[]> {
    const described = await this.describe(rows);
    const now = new Date();
    return rows.map((p, i) => {
      const request = p.refundRequests[0] ?? null;
      const open = request?.status === 'pending';
      return {
        id: p.id,
        ...described[i],
        amountCents: p.amountCents,
        currency: 'eur',
        vatCents: p.vatCents,
        refundedCents: p.refundedCents,
        status: (open && (p.status === 'paid' || p.status === 'partially_refunded') ? 'refund_requested' : p.status) as PaymentStatus,
        receiptNumber: p.receiptNumber ? receiptNumberLabel(p.receiptNumber) : null,
        createdAt: p.createdAt.toISOString(),
        paidAt: p.paidAt?.toISOString() ?? null,
        creditNotes: p.refunds
          .filter((r) => r.creditNoteNumber && r.settledAt)
          .map((r) => ({
            refundId: r.id,
            number: creditNoteNumberLabel(r.creditNoteNumber!),
            amountCents: r.amountCents,
            issuedAt: r.settledAt!.toISOString(),
            status: r.status === 'failed' ? ('cancelled' as const) : ('issued' as const),
          })),
        refundable: refusal(p, request, openCount, now) === null,
        refundRequest: request && {
          id: request.id,
          reason: request.reason as RefundReason,
          details: request.details,
          status: request.status as RefundRequestStatus,
          decisionNote: request.decisionNote,
          createdAt: request.createdAt.toISOString(),
          decidedAt: request.decidedAt?.toISOString() ?? null,
        },
      };
    });
  }
}
