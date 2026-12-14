import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  AdminSupportTicketDetail,
  AdminSupportTicketItem,
  AdminSupportTicketsResponse,
  SupportCategory,
  SupportEventKind,
  SupportStatus,
  SupportTicketContext,
  SupportTicketFilter,
  UpdateSupportTicketRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';

const PAGE_SIZE = 20;
const THREAD_CAP = 200;
const subjectOf = (message: string) => message.trim().split('\n')[0].slice(0, 120);

/**
 * AD-14: staff triage of the F-21 tickets. Every change is one transaction: the conditional update plus an
 * append-only SupportTicketEvent (who, what, when). Replies go out through the F-16 catalog on the F-8 queue.
 * Never logs the ticket's name, e-mail or message (RGPD).
 */
@Injectable()
export class SupportAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  async list(filter: SupportTicketFilter, category: SupportCategory | undefined, page: number): Promise<AdminSupportTicketsResponse> {
    const where: Prisma.SupportTicketWhereInput = { status: filter === 'active' ? { in: ['new', 'open'] } : filter, ...(category ? { category } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { assignee: { select: { displayName: true } } },
      }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page, pageSize: PAGE_SIZE };
  }

  async detail(id: string): Promise<AdminSupportTicketDetail> {
    const t = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: {
        assignee: { select: { displayName: true } },
        account: { select: { profileSlug: true, deletedAt: true } },
        events: { orderBy: { createdAt: 'asc' }, take: THREAD_CAP, include: { actor: { select: { displayName: true } } } },
      },
    });
    if (!t) throw new NotFoundException('Ticket introuvable.');
    return {
      ...toItem(t),
      email: t.email,
      message: t.message,
      context: (t.context as SupportTicketContext | null) ?? null,
      accountSlug: t.account && !t.account.deletedAt ? t.account.profileSlug : null,
      assigneeId: t.assigneeId,
      events: t.events.map((e) => ({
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
    if (dto.assigneeId) {
      const staff = await this.prisma.account.findFirst({ where: { id: dto.assigneeId, role: { in: ['admin', 'maintainer'] }, deletedAt: null }, select: { id: true } });
      if (!staff) throw new BadRequestException("Seule l'équipe peut être responsable d'un ticket.");
    }
    await this.prisma.$transaction(async (tx) => {
      if (dto.status && dto.status !== cur.status) {
        await this.setStatus(tx, actorId, id, cur.status, dto.status);
      }
      if (dto.assigneeId !== undefined && dto.assigneeId !== cur.assigneeId) {
        const res = await tx.supportTicket.updateMany({ where: { id, assigneeId: cur.assigneeId }, data: { assigneeId: dto.assigneeId } });
        if (!res.count) throw new ConflictException('Le ticket a changé entre-temps, rechargez la page.');
        await tx.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'assign', detail: { from: cur.assigneeId, to: dto.assigneeId } } });
      }
    });
    return this.detail(id);
  }

  /** Sends the answer to the submitter's e-mail (queued) and keeps it on the thread; a first reply opens a new ticket. */
  async reply(actorId: string, id: string, body: string): Promise<AdminSupportTicketDetail> {
    const t = await this.prisma.supportTicket.findUnique({ where: { id }, select: { status: true, name: true, email: true, message: true } });
    if (!t) throw new NotFoundException('Ticket introuvable.');
    const event = await this.prisma.$transaction(async (tx) => {
      const e = await tx.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'reply', body } });
      if (t.status === 'new') await this.setStatus(tx, actorId, id, 'new', 'open');
      return e;
    });
    await this.email.send('support_reply', t.email, { name: t.name, reply: body, original: t.message }, { idempotencyKey: `support-reply-${event.id}` });
    return this.detail(id);
  }

  async note(actorId: string, id: string, body: string): Promise<AdminSupportTicketDetail> {
    if (!(await this.prisma.supportTicket.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Ticket introuvable.');
    await this.prisma.supportTicketEvent.create({ data: { ticketId: id, actorId, kind: 'note', body } });
    return this.detail(id);
  }

  private async setStatus(tx: Prisma.TransactionClient, actorId: string, id: string, from: string, to: SupportStatus): Promise<void> {
    const res = await tx.supportTicket.updateMany({ where: { id, status: from }, data: { status: to } });
    if (!res.count) throw new ConflictException('Le ticket a changé entre-temps, rechargez la page.');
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
