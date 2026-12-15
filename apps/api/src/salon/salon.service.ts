import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type {
  MarkReadResponse,
  ReachableUser,
  SalonMembershipResponse,
  SalonMessageDto,
  SalonMessagesPage,
  SalonOnlineResponse,
  SalonPresenceResponse,
  SalonRosterItem,
  SalonSendRequest,
  SalonSummary,
} from '@encre-et-plume/shared';
import {
  MESSAGE_MAX_LENGTH,
  REMOVED_MESSAGE_BODY,
  SALON_MESSAGES_PAGE_MAX,
  SALON_MESSAGES_PAGE_SIZE,
  SALON_NAME,
  SALON_ONLINE_LIST_MAX,
  SALON_ROSTER_MAX,
  SALON_SEND_RATE_LIMIT,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MessagingGateway } from '../messaging/messaging.gateway';
import { loadMessageExtras, toReplyRef, type MessageExtras } from '../messaging/message-extras';
import { BlocksService } from '../blocks/blocks.service';

interface PageOpts {
  cursor?: string;
  limit?: number;
}

interface SalonMsgRow {
  id: string;
  senderId: string;
  body: string;
  createdAt: Date;
  sender?: { displayName: string };
  // MC-15 — the SAME columns MC-9 reads; the salon just renders a slimmer DTO over them.
  editedAt?: Date | null;
  replyToId?: string | null;
  replyToDeleted?: boolean | null;
  removedAt?: Date | null; // MC-10 × AD-5
}

/**
 * MC-11 "Le Comptoir": one global public room reusing the MC-9 Conversation/Message backend — no new
 * message storage. `ConversationParticipant` is the membership table, `lastReadAt` the unread tracker,
 * `Message` the storage. Any authed user may read (public preview); posting requires membership.
 * Realtime + presence go through the shared MessagingGateway (Redis adapter). No F-5 notifications, no
 * queue — a global room must never fan out one notification per offline member.
 *
 * AD-11 oversight: the salon is a normal group-style Conversation row, so staff read access is satisfied
 * by construction — nothing to build here.
 */
@Injectable()
export class SalonService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly gateway: MessagingGateway,
    private readonly blocks: BlocksService,
  ) {}

  // Reuse the existing unique dmKey column as the singleton key — DB-enforced, no new migration.
  // ponytail: dmKey doubles as the salon singleton key; add a dedicated unique key only if a second salon ships.
  private ensureSalon() {
    return this.prisma.conversation.upsert({
      where: { dmKey: 'salon' },
      update: {},
      create: { type: 'salon', name: SALON_NAME, dmKey: 'salon' },
    }) as unknown as Promise<{ id: string; name: string | null }>;
  }

  async getSummary(accountId: string): Promise<SalonSummary> {
    const salon = await this.ensureSalon();
    const member = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_accountId: { conversationId: salon.id, accountId } },
      select: { lastReadAt: true },
    });
    const unreadCount = member
      ? await this.prisma.message.count({
          where: {
            conversationId: salon.id,
            senderId: { not: accountId },
            createdAt: { gt: member.lastReadAt },
            removedAt: null, // MC-10 × AD-5: a removed message is not unread news
          },
        })
      : 0;
    // MC-13: "en ligne" = salon MEMBERSHIP (joined until they leave, self INCLUDED), NOT app-online
    // sockets. Derived from the SAME visibleMembers set as the roster → header === roster, always.
    const onlineCount = (await this.visibleMembers(salon.id, accountId)).length;
    return {
      conversationId: salon.id,
      name: salon.name ?? SALON_NAME,
      onlineCount,
      unreadCount,
      isMember: !!member,
    };
  }

  async getMessages(viewerId: string, opts: PageOpts): Promise<SalonMessagesPage> {
    const salon = await this.ensureSalon(); // no membership check — public preview for any authed user
    const limit = clampLimit(opts.limit, SALON_MESSAGES_PAGE_SIZE, SALON_MESSAGES_PAGE_MAX);
    const rows = (await this.prisma.message.findMany({
      where: { conversationId: salon.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      include: { sender: { select: { displayName: true } } },
    })) as unknown as SalonMsgRow[];
    // MC-15: likes + quotes for the whole page in a fixed number of queries — the SAME loader MC-9
    // uses, because it is the same `Message` table. A previewer simply never matches `likedByMe`.
    const extras = await loadMessageExtras(this.prisma, rows, viewerId);
    const items = rows.map((m) => toSalonDto(m, extras.get(m.id)));
    const nextCursor = items.length === limit ? (items[items.length - 1]?.id ?? null) : null;
    return { items, nextCursor };
  }

  async join(accountId: string): Promise<SalonMembershipResponse> {
    const salon = await this.ensureSalon();
    // AD-6 seam: ban check lands with AD-6.
    // MC-13: symmetric with leave() — the DB MUTATION drives the broadcast (not a separate pre-read).
    // A create that SUCCEEDS is a genuine new membership → broadcast salon:member:joined; a unique
    // violation (P2002) means the account was already a member → idempotent no-op (already in the
    // roster). This removes the old findUnique→upsert TOCTOU that could diverge from the actual write
    // and silently skip the join broadcast while leave (deleteMany.count) always fired.
    let created = false;
    try {
      await this.prisma.conversationParticipant.create({
        data: { conversationId: salon.id, accountId },
      });
      created = true;
    } catch (e) {
      if (!isP2002(e)) throw e; // already a member → idempotent; anything else is a real failure
    }
    if (created) {
      const user = await this.loadReachableUser(accountId);
      if (user) this.gateway.emitSalonMemberJoined({ user });
    }
    return { isMember: true };
  }

  async leave(accountId: string): Promise<SalonMembershipResponse> {
    const salon = await this.ensureSalon();
    const res = await this.prisma.conversationParticipant.deleteMany({
      where: { conversationId: salon.id, accountId },
    });
    // MC-13: only broadcast when a membership row was actually removed.
    if (res.count > 0) this.gateway.emitSalonMemberLeft({ userId: accountId });
    return { isMember: false };
  }

  async sendMessage(accountId: string, dto: SalonSendRequest): Promise<SalonMessageDto> {
    const salon = await this.ensureSalon();
    const member = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_accountId: { conversationId: salon.id, accountId } },
      select: { accountId: true },
    });
    // AD-6 seam: ban check lands with AD-6. Public room → 403 (no existence-leak concern, unlike MC-9's 404).
    if (!member) throw new ForbiddenException('Rejoignez le salon pour écrire.');

    const body = (dto.body ?? '').trim();
    if (body.length === 0) throw new BadRequestException('Écrivez un message.');
    if (body.length > MESSAGE_MAX_LENGTH) {
      throw new BadRequestException(`Le message ne peut pas dépasser ${MESSAGE_MAX_LENGTH} caractères.`);
    }

    await this.enforceSendRateLimit(accountId);

    // MC-15: a quote must point at ANOTHER SALON message (a cross-conversation target is a 400).
    const replyTo = await this.assertSalonReplyTarget(dto.replyToId, salon.id);

    // ACID: persist the message + bump the ordering key together (same pattern as MC-9).
    const [created] = (await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId: salon.id,
          senderId: accountId,
          body,
          attachments: [],
          ...(replyTo ? { replyToId: replyTo.id } : {}),
        },
        include: { sender: { select: { displayName: true } } },
      }),
      this.prisma.conversation.update({ where: { id: salon.id }, data: { lastMessageAt: new Date() } }),
    ])) as unknown as [SalonMsgRow, unknown];

    // A brand-new message has no likes, and its quote is the row just validated — no extra query.
    const message = toSalonDto(created, { likeCount: 0, likedByMe: false, replyTo });
    // Fan-out to the salon room (members AND previewers). No F-5 notifications, no queue.
    this.gateway.emitSalonMessage({ message });
    return message;
  }

  async markRead(accountId: string): Promise<MarkReadResponse> {
    const salon = await this.ensureSalon();
    // updateMany → non-member is a harmless 0-row no-op (nothing to leak).
    await this.prisma.conversationParticipant.updateMany({
      where: { conversationId: salon.id, accountId },
      data: { lastReadAt: new Date() },
    });
    return { unreadCount: 0 };
  }

  async getOnlineUsers(): Promise<SalonOnlineResponse> {
    const ids = [...new Set(await this.gateway.getSalonOnlineAccountIds())].slice(0, SALON_ONLINE_LIST_MAX);
    if (ids.length === 0) return { items: [] };
    const accounts = (await this.prisma.account.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, displayName: true },
    })) as { id: string; displayName: string }[];
    return { items: accounts.map((a) => ({ userId: a.id, name: a.displayName })) };
  }

  /**
   * MC-13: the Comptoir roster = salon MEMBERSHIP (accounts that JOINED via "Rejoindre le salon" until
   * they "Quitter"), NOT WS/app-online. Persists across widget-collapse and disconnect. Returns ALL
   * members the viewer can see (self INCLUDED, flagged; ONLY blocked pairs excluded). `count` is exactly
   * `items.length` — header (summary.onlineCount) and roster read the SAME `visibleMembers` set, so the
   * two numbers are always identical. Caller alone → { count: 1, items: [<self>] }.
   */
  async getPresence(viewerId: string): Promise<SalonPresenceResponse> {
    const salon = await this.ensureSalon();
    const rows = await this.visibleMembers(salon.id, viewerId);
    const items: SalonRosterItem[] = rows
      .map((a) => ({ id: a.id, name: a.displayName, avatarUrl: a.avatar, slug: a.profileSlug, self: a.id === viewerId }))
      .sort((x, y) => x.name.localeCompare(y.name, 'fr'));
    return { count: items.length, items };
  }

  /**
   * Resolved live accounts that are salon members the viewer can see: ALL members (self INCLUDED) minus
   * the viewer's blocked pairs, capped at SALON_ROSTER_MAX. The single source both getPresence (roster)
   * and getSummary (header onlineCount) derive their number from, so header === roster always.
   *
   * P-1 (DB scalability pass): ONE query, and the cap is `take`, not a post-fetch slice. « Le Comptoir »
   * is a single global conversation, so an unbounded participant read is O(all members) every time the
   * roster or the header renders. Both exclusions (blocked pairs, deleted accounts) live in the WHERE —
   * the same rule as MC-15's `listLikes`: filtering AFTER the fetch is exactly what makes a naive `take`
   * return fewer rows than asked, which is why the old shape had to read everything.
   * The selected page is unchanged: the alphabetically-first SALON_ROSTER_MAX visible members.
   */
  private async visibleMembers(
    salonId: string,
    viewerId: string,
  ): Promise<{ id: string; displayName: string; avatar: string | null; profileSlug: string }[]> {
    const blocked = await this.blocks.blockedPairIds(viewerId); // never contains viewerId → self kept
    const rows = (await this.prisma.conversationParticipant.findMany({
      where: {
        conversationId: salonId,
        account: { deletedAt: null, ...(blocked.size > 0 ? { id: { notIn: [...blocked] } } : {}) },
      },
      orderBy: { account: { displayName: 'asc' } },
      take: SALON_ROSTER_MAX, // bounded WORK, not just a bounded response
      select: { account: { select: { id: true, displayName: true, avatar: true, profileSlug: true } } },
    })) as unknown as { account: { id: string; displayName: string; avatar: string | null; profileSlug: string } }[];
    return rows.map((r) => r.account);
  }

  /** Map an account to the shared ReachableUser shape for a join broadcast. */
  private async loadReachableUser(accountId: string): Promise<ReachableUser | null> {
    const acc = (await this.prisma.account.findFirst({
      where: { id: accountId, deletedAt: null },
      select: { id: true, displayName: true, avatar: true, profileSlug: true },
    })) as { id: string; displayName: string; avatar: string | null; profileSlug: string } | null;
    if (!acc) return null;
    return { id: acc.id, name: acc.displayName, avatarUrl: acc.avatar, slug: acc.profileSlug };
  }

  /**
   * MC-15 — a salon reply quotes another SALON message. Same rule as MC-9's `assertReplyTarget`,
   * applied to the salon's own send path (which has its own membership gate, not `loadForMember`).
   */
  private async assertSalonReplyTarget(replyToId: string | undefined, salonId: string) {
    if (!replyToId) return null;
    const parent = (await this.prisma.message.findUnique({
      where: { id: replyToId },
      select: {
        id: true,
        senderId: true,
        conversationId: true,
        body: true,
        attachments: true,
        removedAt: true,
        sender: { select: { displayName: true } },
      },
    })) as
      | { id: string; senderId: string; conversationId: string; body: string; attachments: unknown; removedAt?: Date | null; sender?: { displayName: string } }
      | null;
    if (!parent || parent.conversationId !== salonId) {
      throw new BadRequestException("Ce message n'appartient pas au salon.");
    }
    return toReplyRef(parent);
  }

  private async enforceSendRateLimit(accountId: string): Promise<void> {
    // Never honor the escape hatch in production.
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:salon:${accountId}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, SALON_SEND_RATE_LIMIT.windowSec);
    if (count > SALON_SEND_RATE_LIMIT.max) {
      throw new HttpException('Vous envoyez des messages trop vite. Réessayez dans un instant.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}

// ponytail: same 1-liner as blocks/connections/reactions services — a shared util would tie 4 modules
// together for one predicate.
function isP2002(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

function clampLimit(raw: number | undefined, def: number, max: number): number {
  if (!raw || raw < 1) return def;
  return Math.min(Math.floor(raw), max);
}

function toSalonDto(m: SalonMsgRow, extras?: MessageExtras): SalonMessageDto {
  return {
    id: m.id,
    senderId: m.senderId,
    senderName: m.sender?.displayName ?? '',
    body: m.removedAt ? REMOVED_MESSAGE_BODY : m.body, // MC-10 × AD-5: the tombstone, staff read the original (AD-11)
    createdAt: m.createdAt.toISOString(),
    // MC-15 — the same four fields as MessageDto, over the same columns. Neither DTO is merged into
    // the other (that refactor is not this story); they just stopped disagreeing about the data.
    replyTo: extras?.replyTo ?? null,
    editedAt: m.editedAt ? m.editedAt.toISOString() : null,
    likeCount: extras?.likeCount ?? 0,
    likedByMe: extras?.likedByMe ?? false,
    ...(m.removedAt ? { removed: true } : {}),
  };
}
