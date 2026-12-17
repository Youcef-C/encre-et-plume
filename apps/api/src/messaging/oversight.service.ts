import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  CONVERSATION_TYPES,
  OVERSIGHT_MESSAGES_PAGE_SIZE,
  OVERSIGHT_MOTIVES,
  OVERSIGHT_TYPE_LABEL,
  type ConversationType,
  type MessageAttachment,
  type OversightConversationItem,
  type OversightConversationsResponse,
  type OversightMessageItem,
  type OversightMotive,
  type OversightThreadResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { ActionLogService, type ActionLogEntry } from '../action-log/action-log.service';
import { S3StorageService } from '../media/s3-storage.service';
import { SIGNED_URL_TTL } from '../media/media.service';
import { loadMessageExtras } from './message-extras';
import { loadShareCards } from '../share/share.service';

interface Purpose {
  motive?: OversightMotive;
  reportId?: string;
}
/** What a read is about: one conversation, or one person's list of conversations. */
type Read = { conversationId: string } | { personId: string };

/** AD-1: the conversations of one person (or the public salon). Never a browse-all list: see `scope`. */
export const OVERSIGHT_LIST_SPEC = {
  // No sort on the message or member counts: Prisma would count across the whole child table on every click.
  sorts: ['lastMessageAt', 'createdAt', 'type'],
  defaultSort: 'lastMessageAt',
  defaultDir: 'desc',
  filters: ['participantId', 'type', 'motive', 'reportId', 'createdFrom', 'createdTo'],
} as const satisfies AdminListSpec<string, string>;
export type OversightListQuery = AdminListQuery<(typeof OVERSIGHT_LIST_SPEC.sorts)[number], (typeof OVERSIGHT_LIST_SPEC.filters)[number]>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Members are loaded for a DM or a group only: the salon's membership is public and unbounded (counted instead).
const CONVERSATION_SELECT = {
  id: true,
  type: true,
  name: true,
  projectId: true,
  lastMessageAt: true,
  createdAt: true,
  participants: {
    where: { conversation: { type: { not: 'salon' } } },
    orderBy: { createdAt: 'asc' },
    select: { accountId: true, account: { select: { displayName: true } } },
  },
  _count: { select: { messages: true, participants: true } },
} satisfies Prisma.ConversationSelect;
type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof CONVERSATION_SELECT }>;

/**
 * AD-11. Staff read access to any conversation (DM, group or CS-8 project chat, the MC-11 salon), reusing the
 * MC-9 storage. Reached by person (or for the public salon): there is no browse-all list of private conversations.
 * Every read of private data (a person's conversation list, a thread) is written to the AD-10 action log BEFORE
 * anything is served, fail-closed: no log row, no read. The log holds ids, the type and the purpose (a motive from a
 * fixed list, the report id when entered from one: RGPD art. 5.2), never message content.
 */
@Injectable()
export class OversightService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly actionLog: ActionLogService,
    private readonly s3: S3StorageService,
  ) {}

  /**
   * The checks and the audit line of a conversations list, shared by the list and its export: the purpose, the
   * person, one `message_oversight_view` written BEFORE anything is read (fail-closed). The export goes through here
   * too, so it is logged as a read of the person's conversations as well as an `admin_export`.
   */
  private async scope(staffId: string, q: OversightListQuery) {
    const types = oneOf(q.filters.type, CONVERSATION_TYPES, 'type');
    const single = (key: 'participantId' | 'reportId'): string | undefined => {
      const v = q.filters[key];
      if (!v) return undefined;
      if (v.length !== 1 || !UUID.test(v[0]!)) throw new BadRequestException(`Filtre invalide : ${key}`);
      return v[0];
    };
    const participantId = single('participantId');
    const reportId = single('reportId');
    const motive = oneOf(q.filters.motive, OVERSIGHT_MOTIVES, 'motive');
    if (motive && motive.length !== 1) throw new BadRequestException('Filtre invalide : motive');
    if (!participantId && !(types?.length === 1 && types[0] === 'salon')) throw new BadRequestException('Choisissez une personne.');
    let person: OversightConversationsResponse['person'] = null;
    if (participantId) {
      const purpose = await this.purpose({ motive: motive?.[0], reportId }, { personId: participantId });
      const p = await this.prisma.account.findUnique({ where: { id: participantId }, select: { id: true, displayName: true, deletedAt: true } });
      if (!p || p.deletedAt) throw new NotFoundException('Compte introuvable.');
      person = { id: p.id, displayName: p.displayName };
      // Who someone talks to is personal data too: listing it is logged like a thread read.
      await this.logged({ actorId: staffId, action: 'message_oversight_view', targetType: 'account', targetId: p.id, metadata: purpose });
    }
    const created = dateRange(q.filters, 'created');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    const where: Prisma.ConversationWhereInput = {
      ...(types ? { type: { in: types } } : {}),
      ...(participantId ? { participants: { some: { accountId: participantId } } } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(q.q ? { OR: [{ name: contains(q.q) }, { participants: { some: { account: { displayName: contains(q.q) } } } }] } : {}),
    };
    return { where, person };
  }

  private order(q: OversightListQuery): Prisma.ConversationOrderByWithRelationInput[] {
    return [{ [q.sort]: q.dir }, { id: 'desc' }];
  }

  async list(staffId: string, q: OversightListQuery): Promise<OversightConversationsResponse> {
    const { where, person } = await this.scope(staffId, q);
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({ where, orderBy: this.order(q), ...pageArgs(q), select: CONVERSATION_SELECT }),
      this.prisma.conversation.count({ where }),
    ]);
    return { items: await this.items(rows), page: q.page, size: q.size, total, person };
  }

  /**
   * The CSV of the conversations list ONLY: who, how many, when. Never a message (the thread reader is not
   * involved; message bodies are not exported anywhere).
   */
  async exportList(staffId: string, q: OversightListQuery) {
    const { where } = await this.scope(staffId, q);
    return {
      total: await this.prisma.conversation.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | number | Date | null)[][]> => {
        const rows = await this.prisma.conversation.findMany({ where, orderBy: this.order(q), skip, take, select: CONVERSATION_SELECT });
        return (await this.items(rows)).map((c) => [
          OVERSIGHT_TYPE_LABEL[c.type],
          c.name,
          c.participants.map((p) => p.displayName).join(', '),
          c.project?.title ?? null,
          c.messageCount,
          c.participantCount,
          new Date(c.lastMessageAt),
        ]);
      },
    };
  }

  async thread(staffId: string, id: string, q: Purpose & { page?: number; limit?: number }): Promise<OversightThreadResponse> {
    const purpose = await this.purpose(q, { conversationId: id });
    const conv = await this.prisma.conversation.findUnique({ where: { id }, select: CONVERSATION_SELECT });
    if (!conv) throw new NotFoundException('Conversation introuvable.');
    await this.logged({
      actorId: staffId,
      action: 'message_oversight_view',
      targetType: 'conversation',
      targetId: id,
      metadata: { type: conv.type, ...(conv.type === 'salon' ? {} : { participantIds: conv.participants.map((p) => p.accountId) }), ...purpose },
    });
    const page = q.page ?? 1;
    const pageSize = q.limit ?? OVERSIGHT_MESSAGES_PAGE_SIZE;
    // Page 1 is the most recent slice (an investigation starts at the latest messages), served oldest first.
    const rows = await this.prisma.message.findMany({
      where: { conversationId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        senderId: true,
        body: true,
        attachments: true,
        attachmentIds: true,
        createdAt: true,
        editedAt: true,
        replyToId: true,
        replyToDeleted: true,
        shareRef: true,
        removedAt: true,
        sender: { select: { displayName: true } },
      },
    });
    // The MC-15 quotes and PUB-5 share cards of the whole page, through the loaders every message surface uses.
    const [urls, extras, shares] = await Promise.all([
      this.attachmentUrls(rows.flatMap((m) => m.attachmentIds)),
      loadMessageExtras(this.prisma, rows, staffId),
      loadShareCards(this.prisma, rows),
    ]);
    const [conversation] = await this.items([conv]);
    const items = rows.toReversed().map(
      (m): OversightMessageItem => ({
        id: m.id,
        senderId: m.senderId,
        senderName: m.sender.displayName, // an erased account's name is already anonymized (F-14)
        body: m.body,
        attachments: (Array.isArray(m.attachments) ? (m.attachments as unknown as MessageAttachment[]) : []).map((a) => ({ ...a, url: urls.get(a.mediaId) ?? null })),
        createdAt: m.createdAt.toISOString(),
        editedAt: m.editedAt?.toISOString() ?? null,
        replyTo: extras.get(m.id)?.replyTo ?? null,
        share: shares.get(m.id) ?? null,
        removedAt: m.removedAt?.toISOString() ?? null, // MC-10 × AD-5: staff keep the original (retention, appeal)
      }),
    );
    return { conversation, items, page, pageSize, total: conv._count.messages };
  }

  /**
   * Every logged read states why (RGPD art. 5.2): a motive from the fixed list. A report id goes with
   * « signalement » only, and only if that report concerns what is read: any report must not unlock any conversation.
   */
  private async purpose(q: Purpose, read: Read): Promise<{ motive: OversightMotive; reportId?: string }> {
    if (!q.motive) throw new BadRequestException('Indiquez le motif de la consultation.');
    if (!q.reportId) return { motive: q.motive };
    if (q.motive !== 'signalement') throw new BadRequestException('Un signalement va avec le motif « Signalement ».');
    const report = await this.prisma.report.findUnique({ where: { id: q.reportId }, select: { targetType: true, targetId: true } });
    if (!report) throw new BadRequestException('Signalement introuvable.');
    if (!(await this.concerns(report, read))) {
      throw new BadRequestException(`Ce signalement ne concerne pas ${'personId' in read ? 'cette personne' : 'cette conversation'}.`);
    }
    return { motive: q.motive, reportId: q.reportId };
  }

  /**
   * A report concerns a conversation when its target is one of the participants (a profile report) or one of its
   * messages; a person's list, when its target is that person or a message they sent. Any other target (a work, a
   * comment...) backs no read of private messages. A `message` report comes from MC-10's « Signaler ce message ».
   */
  private async concerns(report: { targetType: string; targetId: string }, read: Read): Promise<boolean> {
    if (report.targetType === 'profile') {
      if ('personId' in read) return report.targetId === read.personId;
      const member = await this.prisma.conversationParticipant.findUnique({
        where: { conversationId_accountId: { conversationId: read.conversationId, accountId: report.targetId } },
        select: { accountId: true },
      });
      return !!member;
    }
    if (report.targetType === 'message') {
      const where = 'personId' in read ? { senderId: read.personId } : { conversationId: read.conversationId };
      return !!(await this.prisma.message.findFirst({ where: { id: report.targetId, ...where }, select: { id: true } }));
    }
    return false;
  }

  /** Fail-closed: the 503 never carries the driver's message (it can quote the row). */
  private async logged(entry: ActionLogEntry): Promise<void> {
    await this.actionLog.recordOrFail(entry).catch(() => {
      throw new ServiceUnavailableException('Consultation impossible pour le moment, réessayez.');
    });
  }

  /** The CS-8 project titles of the page in one query (no N+1). */
  private async items(rows: ConversationRow[]): Promise<OversightConversationItem[]> {
    const projectIds = [...new Set(rows.map((r) => r.projectId).filter((p): p is string => !!p))];
    const projects = projectIds.length ? await this.prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, title: true } }) : [];
    const title = new Map(projects.map((p) => [p.id, p.title]));
    return rows.map((r) => ({
      id: r.id,
      type: r.type as ConversationType,
      name: r.type === 'dm' ? null : r.name,
      participants: r.participants.map((p) => ({ id: p.accountId, displayName: p.account.displayName })),
      participantCount: r._count.participants,
      project: r.projectId && title.has(r.projectId) ? { id: r.projectId, title: title.get(r.projectId)! } : null,
      createdAt: r.createdAt.toISOString(),
      lastMessageAt: r.lastMessageAt.toISOString(),
      messageCount: r._count.messages,
    }));
  }

  /** One media query for the page; each private file a short-lived signed URL (staff are not participants, so the MC-9 media gate would refuse them). */
  private async attachmentUrls(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const media = await this.prisma.media.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, bucketKey: true, visibility: true } });
    const ttl = SIGNED_URL_TTL();
    return new Map(
      await Promise.all(media.map(async (m) => [m.id, m.visibility === 'public' ? this.s3.publicUrl(m.bucketKey) : await this.s3.presignGet(m.bucketKey, ttl)] as const)),
    );
  }
}
