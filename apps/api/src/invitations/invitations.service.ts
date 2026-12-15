import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateInvitationsResponse,
  CreatorRole,
  InvitationDirection,
  InvitationDto,
  InvitationSendResult,
  InvitationsResponse,
  InvitationStatus,
  InvitationUserRef,
} from '@encre-et-plume/shared';
import { DEFAULT_MEMBER_PERMISSIONS, JOIN_REQUESTS_PER_DAY, JOIN_REQUESTS_PER_PROJECT } from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ConnectionsService } from '../connections/connections.service';
import { BlocksService } from '../blocks/blocks.service';
import { toProjectSummary } from '../projects/projects.service';
import { canManageProject, groupDeciders, lockGroup } from '../projects/members.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { setProjectConversationMember } from '../projects/project-conversation';
import type { CreateInvitationDto } from './dto/create-invitation.dto';
import type { RespondInvitationDto } from './dto/respond-invitation.dto';
import { QueueService } from '../queue/queue.service';

// Account fields needed to build an InvitationUserRef + gate the recipient.
const USER_SELECT = {
  select: {
    id: true,
    displayName: true,
    profileSlug: true,
    avatar: true,
    profile: { select: { creatorRoles: true } },
  },
};

// The CURRENT team rides along so a join request's « N accords sur M » is computed without another query.
const TEAM_SELECT = { select: { creators: { where: { retiredAt: null }, select: { accountId: true, groupRole: true } } } };

const INVITATION_INCLUDE = {
  fromUser: USER_SELECT,
  toUser: USER_SELECT,
  project: { include: { work: TEAM_SELECT } },
  decisions: { select: { accountId: true, decision: true } },
};

const DAY_MS = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

type UserRow = {
  id: string;
  displayName: string;
  profileSlug: string;
  avatar: string | null;
  profile: { creatorRoles: string[] } | null;
};

type ProjectRow = {
  id: string;
  title: string;
  kind: string;
  genre: string | null;
  status: string;
  cover: string | null;
  slug: string | null;
  ownerId: string;
  workId: string;
  deletedAt: Date | null;
  work: { creators: { accountId: string; groupRole: string }[] } | null;
} | null;

type InvitationRow = {
  id: string;
  kind: 'direct' | 'join';
  message: string;
  status: string;
  createdAt: Date;
  respondedAt: Date | null;
  fromUserId: string;
  toUserId: string | null;
  projectId: string | null;
  fromUser: UserRow;
  toUser: UserRow | null;
  project: ProjectRow;
  decisions: { accountId: string; decision: string }[];
};

function toUserRef(u: UserRow): InvitationUserRef {
  return {
    userId: u.id,
    name: u.displayName,
    slug: u.profileSlug,
    avatarUrl: u.avatar,
    role: (u.profile?.creatorRoles?.[0] ?? null) as CreatorRole | null,
  };
}

function toInvitationDto(row: InvitationRow, viewerId: string): InvitationDto {
  const dto: InvitationDto = {
    id: row.id,
    kind: row.kind,
    from: toUserRef(row.fromUser),
    to: row.toUser ? toUserRef(row.toUser) : null,
    project: row.project ? toProjectSummary(row.project) : null,
    message: row.message,
    status: row.status as InvitationStatus,
    createdAt: row.createdAt.toISOString(),
    respondedAt: row.respondedAt?.toISOString() ?? null,
  };
  if (row.kind !== 'join' || !row.project) return dto;
  // « N accords sur M »: the CURRENT deciders (a leader who stepped down no longer counts, nor does their answer).
  const deciders = new Set(groupDeciders(row.project));
  const own = row.decisions.find((d) => d.accountId === viewerId)?.decision;
  return {
    ...dto,
    decision: {
      needed: deciders.size,
      accepted: row.decisions.filter((d) => d.decision === 'accepted' && deciders.has(d.accountId)).length,
      viewerAnswer: own === 'accepted' || own === 'declined' ? own : null,
    },
  };
}

/**
 * Grants membership inside the caller's transaction: a WorkCreator row on the project's Work plus the project's
 * Discussion thread (CS-8 R2-1b: both or neither). Idempotent: false when already a current member. A former member's
 * RETIRED row (never deleted: the credit stays) is reactivated as a fresh plain member, the credited craft kept.
 */
async function joinTeam(
  tx: Prisma.TransactionClient,
  projectId: string,
  workId: string,
  accountId: string,
  creatorRoles: string[] | null | undefined,
): Promise<boolean> {
  const existing = await tx.workCreator.findFirst({ where: { workId, accountId } });
  if (existing && !existing.retiredAt) return false;
  if (existing) {
    await tx.workCreator.update({
      where: { id: existing.id },
      data: { retiredAt: null, groupRole: 'member', permissions: [...DEFAULT_MEMBER_PERMISSIONS], sharePct: 0 },
    });
  } else {
    const order = await tx.workCreator.count({ where: { workId } });
    const role = creatorRoles?.find((r) => r === 'scenariste' || r === 'dessinateur') ?? 'scenariste';
    await tx.workCreator.create({ data: { workId, accountId, role, order } });
  }
  await setProjectConversationMember(tx as never, projectId, accountId, 'add');
  return true;
}

/**
 * MC-3 "Proposer une collab". Validates recipient eligibility, self-invite, project ownership and
 * duplicate-pending at the trust boundary (never trusts client role claims); persists an Invitation
 * and emits an F-5 notification. Accept/decline notifies the sender.
 *
 * Seams (see plan §1): AD-6 bans not built — "active" = deletedAt-null recipient (a banned recipient
 * will also fail the creator-role gate once AD-6 lands, a banned sender is blocked at session level).
 * CS-2/MC-8 collaboration/connection creation on accept is deferred — the persisted Invitation is
 * their input.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly connections: ConnectionsService,
    private readonly blocks: BlocksService,
    private readonly queue: QueueService,
  ) {}

  /**
   * Mode A fan-out: one independent Invitation per recipient. Request-level failures (empty
   * selection, unowned project) throw and fail the whole batch; per-recipient failures (self,
   * unavailable, duplicate) become result statuses so the rest of the batch still sends. Always
   * returns the { results } envelope (single recipient included). Mode B is `requestToJoin`.
   */
  async create(fromUserId: string, dto: CreateInvitationDto): Promise<CreateInvitationsResponse> {
    // Normalize: prefer the multi-recipient field; legacy single-recipient sugar folds into it.
    const requested = dto.toUsers ?? (dto.toUser ? [dto.toUser] : []);
    const recipients = [...new Set(requested)];
    if (recipients.length === 0) {
      throw new BadRequestException('Sélectionnez au moins une personne destinataire.');
    }

    // Request-level: the project gate is checked ONCE before the loop (message capped by the DTO).
    // CS-10 B8-R2 — this is the SAME "gérer le groupe" rule as the members routes (owner OR leader
    // OR co-leader), not an owner-only lookup: a co-leader inviting from /projet/{slug}/groupe used
    // to get a 403 here. Same message for every rejected caller (no group-shape disclosure).
    if (dto.projectId) {
      const project = await this.prisma.project.findFirst({
        where: { id: dto.projectId, deletedAt: null },
        select: { ownerId: true, work: { select: { creators: { where: { retiredAt: null }, select: { accountId: true, groupRole: true } } } } },
      });
      if (!project || !canManageProject(project, fromUserId)) {
        throw new ForbiddenException('Ce projet ne vous appartient pas.');
      }
    }

    // ponytail: N≤20 loop, batch the lookups if the cap ever grows.
    const results: InvitationSendResult[] = [];
    for (const toUser of recipients) {
      results.push(await this.sendOne(fromUserId, toUser, dto.projectId, dto.message));
    }
    return { results };
  }

  /** One recipient's outcome — converts the round-1 throws into per-recipient result statuses. */
  private async sendOne(
    fromUserId: string,
    toUser: string,
    projectId: string | undefined,
    message: string | undefined,
  ): Promise<InvitationSendResult> {
    if (toUser === fromUserId) return { toUser, status: 'self', invitation: null };

    const recipient = (await this.prisma.account.findFirst({
      where: { id: toUser, deletedAt: null }, // AD-6 seam: ban flag joins here when it lands
      ...USER_SELECT,
    })) as UserRow | null;
    // MC-10: a blocked pair is indistinguishable from unknown (no block disclosure). No creator
    // roles → cannot receive a proposal. Both collapse to 'unavailable'.
    if (!recipient || (await this.blocks.isBlockedPair(fromUserId, toUser))) {
      return { toUser, status: 'unavailable', invitation: null };
    }
    if ((recipient.profile?.creatorRoles?.length ?? 0) === 0) {
      return { toUser, status: 'unavailable', invitation: null };
    }

    // ponytail: service-level duplicate check on (fromUser, toUser) pending — DB partial unique
    // index if invite races ever matter. Key ignores projectId (strictest reading of the story).
    const dupe = await this.prisma.invitation.findFirst({
      where: { fromUserId, toUserId: toUser, status: 'pending' },
    });
    if (dupe) return { toUser, status: 'duplicate', invitation: null };

    const row = (await this.prisma.invitation.create({
      data: {
        fromUserId,
        toUserId: toUser,
        projectId: projectId ?? null,
        message: message ?? '',
      },
      include: INVITATION_INCLUDE,
    })) as InvitationRow;

    await this.notifications.create({
      recipientId: toUser,
      type: 'invitation',
      refId: row.id,
      sourceUserId: fromUserId,
    });

    return { toUser, status: 'sent', invitation: toInvitationDto(row, fromUserId) };
  }

  /**
   * MC-3 Mode B « Rejoindre ce projet »: ask to join the team of a PUBLIC work (the work page is where it starts).
   * The project must take requests (CS-2 « Demandes de collaboration »). Unknown, unpublished, revoked, and a block
   * (MC-10) with anyone in the team all answer the same 404. One pending request per person and project (DB partial
   * unique index), and rate limited. The leaders decide (they see it under « Reçues »); everyone else is told.
   */
  async requestToJoin(fromUserId: string, workId: string | undefined, message: string | undefined): Promise<InvitationDto> {
    const unknown = new NotFoundException('Projet introuvable.');
    if (!workId || !UUID_RE.test(workId)) throw unknown;
    const project = await this.prisma.project.findFirst({
      where: { workId, deletedAt: null, archivedAt: null, work: PUBLIC_CONTENT },
      select: { id: true, title: true, ownerId: true, collabOpen: true, work: TEAM_SELECT },
    });
    if (!project) throw unknown;
    const team = [...new Set([project.ownerId, ...(project.work?.creators ?? []).map((c) => c.accountId)])];
    if (team.includes(fromUserId)) throw new ConflictException('Vous faites déjà partie de ce projet.');
    const blocked = await this.blocks.blockedPairIds(fromUserId);
    if (team.some((id) => blocked.has(id))) throw unknown;
    if (!project.collabOpen) throw new ForbiddenException("Ce projet n'accepte pas de demandes de collaboration pour le moment.");

    const sender = await this.prisma.account.findFirst({
      where: { id: fromUserId, deletedAt: null },
      select: { displayName: true, profile: { select: { creatorRoles: true } } },
    });
    if (!sender?.profile?.creatorRoles?.length) {
      throw new ForbiddenException('Complétez votre profil de création pour rejoindre un projet.');
    }
    const duplicate = new ConflictException('Une demande est déjà en attente pour ce projet.');
    if (await this.prisma.invitation.findFirst({ where: { kind: 'join', fromUserId, projectId: project.id, status: 'pending' }, select: { id: true } })) {
      throw duplicate;
    }
    // Harassment-by-request: per day overall, and per project over 30 days (declined ones count).
    const now = Date.now();
    const [today, here] = await Promise.all([
      this.prisma.invitation.count({ where: { kind: 'join', fromUserId, createdAt: { gte: new Date(now - DAY_MS) } } }),
      this.prisma.invitation.count({ where: { kind: 'join', fromUserId, projectId: project.id, createdAt: { gte: new Date(now - 30 * DAY_MS) } } }),
    ]);
    if (today >= JOIN_REQUESTS_PER_DAY || here >= JOIN_REQUESTS_PER_PROJECT) {
      throw new HttpException('Trop de demandes envoyées. Réessayez plus tard.', 429);
    }

    let row: InvitationRow;
    try {
      row = (await this.prisma.invitation.create({
        data: { kind: 'join', fromUserId, projectId: project.id, message: message ?? '' },
        include: INVITATION_INCLUDE,
      })) as InvitationRow;
    } catch (e) {
      if (isUniqueViolation(e)) throw duplicate; // a concurrent twin won the race
      throw e;
    }

    // F-5 through the fan-out queue: the leaders get a decision to take (→ /invitations), the rest of the team news.
    const deciders = new Set(groupDeciders(project));
    for (const id of team) {
      const decides = deciders.has(id);
      try {
        await this.queue.enqueue(
          'notifications-fanout',
          'join-request',
          {
            recipientId: id,
            type: decides ? 'invitation' : 'project_activity',
            refId: decides ? row.id : project.id,
            sourceUserId: fromUserId,
            message: decides
              ? `${sender.displayName} demande à rejoindre « ${project.title} » : votre réponse est attendue.`
              : `${sender.displayName} demande à rejoindre « ${project.title} » : la direction du groupe décidera.`,
          },
          { idempotencyKey: `join-${row.id}-${id}` },
        );
      } catch {
        this.logger.warn(`Join request ${row.id}: notification not queued`);
      }
    }
    return toInvitationDto(row, fromUserId);
  }

  async list(
    accountId: string,
    direction: InvitationDirection,
    page: number,
    pageSize: number,
  ): Promise<InvitationsResponse> {
    // « Reçues » also holds the join requests of every project this person leads (they decide them).
    const leads = { accountId, retiredAt: null, groupRole: { in: ['leader', 'coleader'] } };
    const where: Prisma.InvitationWhereInput =
      direction === 'sent'
        ? { fromUserId: accountId }
        : {
            OR: [
              { toUserId: accountId },
              { kind: 'join', project: { deletedAt: null, OR: [{ ownerId: accountId }, { work: { creators: { some: leads } } }] } },
            ],
          };
    const [rows, total] = await Promise.all([
      this.prisma.invitation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: INVITATION_INCLUDE,
      }) as Promise<InvitationRow[]>,
      this.prisma.invitation.count({ where }),
    ]);
    return { items: rows.map((r) => toInvitationDto(r, accountId)), page, pageSize, total };
  }

  async respond(accountId: string, id: string, dto: RespondInvitationDto): Promise<InvitationDto> {
    const inv = (await this.prisma.invitation.findUnique({
      where: { id },
      include: INVITATION_INCLUDE,
    })) as InvitationRow | null;
    if (!inv) throw new NotFoundException('Invitation introuvable.');
    if (inv.kind === 'join') return this.decideJoin(accountId, inv, dto.status);
    if (inv.toUserId !== accountId) {
      throw new ForbiddenException('Seul le destinataire peut répondre à cette invitation.');
    }
    if (inv.status !== 'pending') {
      throw new ConflictException('Cette invitation a déjà reçu une réponse.');
    }

    const updated = (await this.prisma.invitation.update({
      where: { id },
      data: { status: dto.status, respondedAt: new Date() },
      include: INVITATION_INCLUDE,
    })) as InvitationRow;

    // MC-8: an accepted invite creates the mutual connection AND, for a project invite, grants the
    // accepter workspace membership (a WorkCreator row on the project's Work) so /projet/{slug} and the
    // kanban open for them. Decline does neither.
    if (dto.status === 'accepted') {
      await this.connections.ensureConnected(inv.fromUserId, accountId);
      if (inv.projectId) {
        await this.addProjectMembership(inv.projectId, accountId, inv.toUser?.profile?.creatorRoles);
      }
    }

    // The sender's response notification must NOT read like an invite (bug): a message override makes
    // it render "X a accepté/décliné votre invitation à collaborer" (FE prefers Notification.message).
    const accepterName = inv.toUser?.displayName ?? '';
    const verb = dto.status === 'accepted' ? 'accepté' : 'décliné';
    await this.notifications.create({
      recipientId: inv.fromUserId,
      type: 'invitation',
      refId: inv.id,
      sourceUserId: accountId,
      message: `${accepterName} a ${verb} votre invitation à collaborer`,
    });

    return toInvitationDto(updated, accountId);
  }

  /**
   * One leader's answer to a join request. It is accepted once EVERY current decider (owner, leaders, co-leaders)
   * accepted, and closed by any one declining (CS-10 « leadership decisions require every leader's consent »).
   * Under the group lock (Project → Work), so the last two leaders answering at once grant the membership once: the
   * second waits, then reads the first one's answer.
   */
  private async decideJoin(accountId: string, inv: InvitationRow, status: 'accepted' | 'declined'): Promise<InvitationDto> {
    const project = inv.project;
    if (!project || project.deletedAt) throw new NotFoundException('Invitation introuvable.');
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, project.id, project.workId);
      const row = (await tx.invitation.findUnique({ where: { id: inv.id }, include: INVITATION_INCLUDE })) as InvitationRow | null;
      if (!row?.project) throw new NotFoundException('Invitation introuvable.');
      const deciders = new Set(groupDeciders(row.project));
      if (!deciders.has(accountId)) throw new ForbiddenException('Seule la direction du groupe peut répondre à cette demande.');
      if (row.status !== 'pending') throw new ConflictException('Cette demande a déjà reçu une réponse.');
      if (row.decisions.some((d) => d.accountId === accountId)) throw new ConflictException('Vous avez déjà répondu à cette demande.');
      await tx.invitationDecision.create({ data: { invitationId: row.id, accountId, decision: status } });
      const accepted = new Set(row.decisions.filter((d) => d.decision === 'accepted').map((d) => d.accountId));
      if (status === 'accepted') accepted.add(accountId);
      const closed = status === 'declined' ? 'declined' : [...deciders].every((d) => accepted.has(d)) ? 'accepted' : null;
      if (!closed) return null;
      await tx.invitation.update({ where: { id: row.id }, data: { status: closed, respondedAt: new Date() } });
      if (closed === 'accepted') await joinTeam(tx, project.id, project.workId, row.fromUserId, row.fromUser.profile?.creatorRoles);
      return closed;
    });

    if (outcome) {
      if (outcome === 'accepted') await this.askRightsConsent(project.workId, inv.fromUserId);
      try {
        await this.notifications.create({
          recipientId: inv.fromUserId,
          type: 'invitation',
          refId: inv.id,
          sourceUserId: accountId,
          message: `Votre demande pour rejoindre « ${project.title} » a été ${outcome === 'accepted' ? 'acceptée' : 'refusée'}.`,
        });
      } catch (e) {
        this.logger.error(`Join request ${inv.id}: outcome notification failed: ${(e as Error).message}`);
      }
    }
    const fresh = (await this.prisma.invitation.findUnique({ where: { id: inv.id }, include: INVITATION_INCLUDE })) as InvitationRow;
    return toInvitationDto(fresh, accountId);
  }

  /**
   * Grant the accepter workspace membership on a project invite: a WorkCreator row on the project's
   * linked Work. Idempotent (skips if already a member) and a no-op when the project is gone.
   *
   * CS-8 R2-1b: this is the ONE place project membership is granted, so it is also where the accepter
   * joins the project's Discussion thread — both writes in one transaction, so a half-applied accept
   * can never leave a member without the thread (or a participant without membership).
   */
  private async addProjectMembership(
    projectId: string,
    accountId: string,
    creatorRoles: string[] | null | undefined,
  ): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId, deletedAt: null }, select: { workId: true } });
    if (!project) return; // the project is gone — nothing to join (`workId` is NOT NULL)
    const joined = await this.prisma.$transaction((tx) => joinTeam(tx, projectId, project.workId, accountId, creatorRoles));
    if (joined) await this.askRightsConsent(project.workId, accountId);
  }

  /**
   * CS-11: a newcomer to a group that has a rights agreement must accept it before the next publication: tell them,
   * linked to the agreement (refId → « Droits & licence »), through the fan-out queue like every other rights request.
   * Best-effort: the membership is committed.
   */
  private async askRightsConsent(workId: string, accountId: string): Promise<void> {
    try {
      const agreement = await this.prisma.rightsAgreement.findFirst({
        where: { workId },
        orderBy: { version: 'desc' },
        select: { id: true, work: { select: { title: true } } },
      });
      if (!agreement) return;
      await this.queue.enqueue(
        'notifications-fanout',
        'rights-consent',
        {
          recipientId: accountId,
          type: 'project_activity',
          refId: agreement.id,
          message: `Le groupe de « ${agreement.work.title} » a un accord de droits & licence : votre accord est demandé avant la prochaine publication.`,
        },
        { idempotencyKey: `rights-join-${agreement.id}-${accountId}` },
      );
    } catch {
      // the join stands; the Publier checklist and the section still show the pending consent
    }
  }
}
