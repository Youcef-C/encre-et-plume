import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  OVERSIGHT_CONVERSATIONS_PAGE_SIZE,
  OVERSIGHT_MESSAGES_PAGE_SIZE,
  type ConversationType,
  type MessageAttachment,
  type OversightConversationItem,
  type OversightConversationsResponse,
  type OversightMessageItem,
  type OversightMotive,
  type OversightThreadResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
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
interface ListQuery extends Purpose {
  participantId?: string;
  type?: ConversationType;
  page?: number;
  limit?: number;
}

// Members are loaded for a DM or a group only: the salon's membership is public and unbounded (counted instead).
const CONVERSATION_SELECT = {
  id: true,
  type: true,
  name: true,
  projectId: true,
  lastMessageAt: true,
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

  async list(staffId: string, q: ListQuery): Promise<OversightConversationsResponse> {
    if (!q.participantId && q.type !== 'salon') throw new BadRequestException('Choisissez une personne.');
    let person: OversightConversationsResponse['person'] = null;
    if (q.participantId) {
      const purpose = await this.purpose(q, { personId: q.participantId });
      const p = await this.prisma.account.findUnique({ where: { id: q.participantId }, select: { id: true, displayName: true, deletedAt: true } });
      if (!p || p.deletedAt) throw new NotFoundException('Compte introuvable.');
      person = { id: p.id, displayName: p.displayName };
      // Who someone talks to is personal data too: listing it is logged like a thread read.
      await this.logged({ actorId: staffId, action: 'message_oversight_view', targetType: 'account', targetId: p.id, metadata: purpose });
    }
    const page = q.page ?? 1;
    const pageSize = q.limit ?? OVERSIGHT_CONVERSATIONS_PAGE_SIZE;
    const where: Prisma.ConversationWhereInput = {
      ...(q.type ? { type: q.type } : {}),
      ...(q.participantId ? { participants: { some: { accountId: q.participantId } } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({ where, orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize, select: CONVERSATION_SELECT }),
      this.prisma.conversation.count({ where }),
    ]);
    return { items: await this.items(rows), page, pageSize, total, person };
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
