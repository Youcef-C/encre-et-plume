import { Logger, BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SUPPORT_CATEGORIES, SUPPORT_CATEGORY_LABELS, SUPPORT_STATUSES, SUPPORT_STATUS_LABELS, SUPPORT_TRANSITIONS } from '@encre-et-plume/shared';
import type {
  AdminListResponse,
  SupportBulkAction,
  AdminSupportTicketDetail,
  AdminSupportTicketItem,
  SupportCategory,
  SupportEventKind,
  SupportStatus,
  SupportTicketContext,
  UpdateSupportTicketRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { dateRange, oneOf, pageArgs, runBulk, yesNo, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';

const THREAD_CAP = 200;
export const SUPPORT_LIST_SPEC = {
  sorts: ['createdAt', 'status', 'category', 'name', 'assignee'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['status', 'category', 'assigned', 'createdFrom', 'createdTo'],
} as const satisfies AdminListSpec<string, string>;
export type SupportListQuery = AdminListQuery<(typeof SUPPORT_LIST_SPEC.sorts)[number], (typeof SUPPORT_LIST_SPEC.filters)[number]>;
const subjectOf = (message: string) => message.trim().split('\n')[0].slice(0, 120);

/**
 * AD-14: staff triage of the F-21 tickets. Every change is one transaction: the conditional update plus an
 * append-only SupportTicketEvent (who, what, when). Replies go out through the F-16 catalog on the F-8 queue.
 * Never logs the ticket's name, e-mail or message (RGPD).
 */
@Injectable()
export class SupportAdminService {
  private readonly logger = new Logger(SupportAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  /** The admin home's count: tickets still to handle (new + open). */
  activeCount(): Promise<number> {
    return this.prisma.supportTicket.count({ where: { status: { in: ['new', 'open'] } } });
  }

  private where(q: SupportListQuery): Prisma.SupportTicketWhereInput {
    const f = q.filters;
    const status = oneOf(f.status, SUPPORT_STATUSES, 'status');
    const category = oneOf(f.category, SUPPORT_CATEGORIES, 'category');
    const assigned = yesNo(f.assigned, 'assigned');
    const created = dateRange(f, 'created');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    return {
      ...(status ? { status: { in: status } } : {}),
      ...(category ? { category: { in: category } } : {}),
      ...(assigned === undefined ? {} : { assigneeId: assigned ? { not: null } : null }),
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ message: contains(q.q) }, { name: contains(q.q) }, { email: contains(q.q) }] } : {}),
    };
  }

  private orderBy(q: SupportListQuery): Prisma.SupportTicketOrderByWithRelationInput[] {
    return [q.sort === 'assignee' ? { assignee: { displayName: q.dir } } : { [q.sort]: q.dir }, { id: 'desc' }];
  }

  async list(q: SupportListQuery): Promise<AdminListResponse<AdminSupportTicketItem>> {
    const where = this.where(q);
    const [rows, total] = await Promise.all([
      this.prisma.supportTicket.findMany({ where, orderBy: this.orderBy(q), ...pageArgs(q), include: { assignee: { select: { displayName: true } } } }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page: q.page, size: q.size };
  }

  count(q: SupportListQuery): Promise<number> {
    return this.prisma.supportTicket.count({ where: this.where(q) });
  }

  /** CSV rows: no message and no e-mail address leave the console. */
  async exportRows(q: SupportListQuery, skip: number, take: number): Promise<(string | Date | null)[][]> {
    const rows = await this.prisma.supportTicket.findMany({ where: this.where(q), orderBy: this.orderBy(q), skip, take, include: { assignee: { select: { displayName: true } } } });
    return rows.map((t) => {
      const i = toItem(t);
      return [t.createdAt, i.subject, SUPPORT_CATEGORY_LABELS[i.category], SUPPORT_STATUS_LABELS[i.status], i.name, i.assigneeName];
    });
  }

  /** « M'assigner » / « Clore » on many tickets: the single-ticket `update`, one by one (409s and the rest are reported per id). */
  bulk(actorId: string, action: SupportBulkAction, ids: string[]) {
    return runBulk(ids, async (id) => {
      const cur = await this.prisma.supportTicket.findUnique({ where: { id }, select: { status: true, assigneeId: true } });
      if (!cur) throw new NotFoundException('Ticket introuvable.');
      if (action === 'assign') {
        if (cur.assigneeId !== actorId) await this.update(actorId, id, { assigneeId: actorId, expectedAssigneeId: cur.assigneeId });
        return;
      }
      if (cur.status === 'resolved') return;
      // A new ticket is opened first: new goes to open goes to resolved.
      if (cur.status === 'new') await this.update(actorId, id, { status: 'open', expectedStatus: 'new' });
      await this.update(actorId, id, { status: 'resolved', expectedStatus: 'open' });
    });
  }

  async detail(id: string): Promise<AdminSupportTicketDetail> {
    const t = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: {
        assignee: { select: { displayName: true } },
        account: { select: { profileSlug: true, deletedAt: true, bannedAt: true } },
        events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: THREAD_CAP, include: { actor: { select: { displayName: true } } } },
      },
    });
    if (!t) throw new NotFoundException('Ticket introuvable.');
    return {
      ...toItem(t),
      email: t.email,
      message: t.message,
      context: (t.context as SupportTicketContext | null) ?? null,
      // Only a public profile is linked: a deleted or banned account's profile 404s.
      accountSlug: t.account && !t.account.deletedAt && !t.account.bannedAt ? t.account.profileSlug : null,
      assigneeId: t.assigneeId,
      events: [...t.events].reverse().map((e) => ({
        id: e.id,
        kind: e.kind as SupportEventKind,
        body: e.body,
        detail: (e.detail as Record<string, unknown> | null) ?? null,
        actorName: e.actor?.displayName ?? null,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async update(actorId: string, id: string, dto: UpdateSupportTicketRequest): Promise<AdminSupportTicketDetail> {
    const cur = await this.prisma.supportTicket.findUnique({ where: { id }, select: { status: true, assigneeId: true } });
    if (!cur) throw new NotFoundException('Ticket introuvable.');
    // A change is made against what the panel showed: B with a stale panel never overwrites A's decision.
    if (dto.status && dto.expectedStatus === undefined) throw new BadRequestException('expectedStatus est requis avec status.');
    if (dto.assigneeId !== undefined && dto.expectedAssigneeId === undefined) throw new BadRequestException('expectedAssigneeId est requis avec assigneeId.');
    let assigneeName: string | null = null;
    if (dto.assigneeId) {
      const staff = await this.prisma.account.findFirst({ where: { id: dto.assigneeId, role: { in: ['admin', 'maintainer'] }, deletedAt: null }, select: { displayName: true } });
      if (!staff) throw new BadRequestException("Seule l'équipe peut être responsable d'un ticket.");
      assigneeName = staff.displayName;
    }
    await this.prisma.$transaction(async (tx) => {
      if (dto.status && dto.status !== cur.status) {
        if (dto.expectedStatus !== cur.status) throw stale();
        if (!SUPPORT_TRANSITIONS[cur.status as SupportStatus]?.includes(dto.status)) throw new BadRequestException('Ce changement de statut est impossible.');
        await this.setStatus(tx, actorId, id, cur.status, dto.status);
      } else if (dto.status && dto.expectedStatus !== cur.status) throw stale();
      if (dto.assigneeId !== undefined) {
        if (dto.expectedAssigneeId !== cur.assigneeId) throw stale();
        if (dto.assigneeId !== cur.assigneeId) {
          const res = await tx.supportTicket.updateMany({ where: { id, assigneeId: dto.expectedAssigneeId }, data: { assigneeId: dto.assigneeId } });
          if (!res.count) throw stale();
          await tx.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'assign', detail: { from: cur.assigneeId, to: dto.assigneeId, toName: assigneeName } } });
        }
      }
    });
    return this.detail(id);
  }

  /**
   * Outbox: the reply is stored `pending` in the transaction, queued after the commit, then marked `sent`.
   * A failed enqueue answers 503 and leaves it pending: « Renvoyer » (or the nightly sweep) queues it again,
   * and the per-event idempotency key makes that safe. A first reply opens a new ticket.
   */
  async reply(actorId: string, id: string, body: string): Promise<AdminSupportTicketDetail> {
    const t = await this.prisma.supportTicket.findUnique({ where: { id }, select: { status: true, name: true, email: true, message: true } });
    if (!t) throw new NotFoundException('Ticket introuvable.');
    const event = await this.prisma.$transaction(async (tx) => {
      const e = await tx.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'reply', body, detail: { delivery: 'pending' } } });
      if (t.status === 'new') await this.setStatus(tx, actorId, id, 'new', 'open');
      return e;
    });
    await this.deliver(event.id, t, body);
    return this.detail(id);
  }

  async resend(id: string, eventId: string): Promise<AdminSupportTicketDetail> {
    const e = await this.prisma.supportTicketEvent.findFirst({ where: { id: eventId, ticketId: id, kind: 'reply' }, include: { ticket: { select: { name: true, email: true, message: true } } } });
    if (!e) throw new NotFoundException('Réponse introuvable.');
    if ((e.detail as { delivery?: string } | null)?.delivery !== 'sent') await this.deliver(e.id, e.ticket, e.body ?? '');
    return this.detail(id);
  }

  private async deliver(eventId: string, t: { name: string; email: string; message: string }, reply: string): Promise<void> {
    try {
      await this.email.send('support_reply', t.email, { name: t.name, reply, original: t.message }, { idempotencyKey: `support-reply-${eventId}` });
    } catch {
      throw new ServiceUnavailableException("Réponse non envoyée : elle est enregistrée sur le ticket, renvoyez-la.");
    }
    // The e-mail is queued: a failed mark must not 500. The reply stays pending and the sweep/resend re-queues it (same key).
    await markReplySent(this.prisma, eventId).catch(() => this.logger.warn(`support reply ${eventId}: queued but not marked sent`));
  }

  async note(actorId: string, id: string, body: string): Promise<AdminSupportTicketDetail> {
    if (!(await this.prisma.supportTicket.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Ticket introuvable.');
    await this.prisma.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'note', body } });
    return this.detail(id);
  }

  private async setStatus(tx: Prisma.TransactionClient, actorId: string, id: string, from: string, to: SupportStatus): Promise<void> {
    const res = await tx.supportTicket.updateMany({ where: { id, status: from }, data: { status: to } });
    if (!res.count) throw stale();
    await tx.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'status', detail: { from, to } } });
  }
}

function toItem(t: { id: string; category: string; message: string; name: string; status: string; createdAt: Date; assignee: { displayName: string } | null }): AdminSupportTicketItem {
  return {
    id: t.id,
    category: t.category as SupportCategory,
    subject: subjectOf(t.message),
    name: t.name,
    status: t.status as SupportStatus,
    assigneeName: t.assignee?.displayName ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

const stale = () => new ConflictException('Le ticket a changé entre-temps, rechargez la page.');

/** The delivery flag is the one field of an event that is ever updated (append-only otherwise). */
export const markReplySent = (prisma: Pick<PrismaService, 'supportTicketEvent'>, eventId: string) =>
  prisma.supportTicketEvent.update({ where: { id: eventId }, data: { detail: { delivery: 'sent' } } });
