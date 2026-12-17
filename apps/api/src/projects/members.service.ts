import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type {
  GroupMemberDto,
  GroupMembersResponse,
  GroupPermission,
  GroupProposalDto,
  GroupProposalKind,
  GroupProposalLocationResponse,
  GroupRole,
  ProposalAnswer,
  ShareChangeDto,
  SplitHistoryEntry,
  SplitHistoryResponse,
  UpdateGroupMemberRequest,
  UpdateRevenueSplitRequest,
} from '@encre-et-plume/shared';
import type { GroupActivityItem, GroupEventKind, RightsClauses, RightsOwnershipModel } from '@encre-et-plume/shared';
import { RIGHTS_CLAUSES } from '@encre-et-plume/shared';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  GROUP_ACTIVITY_LIMIT,
  GROUP_PERMISSIONS,
  GROUP_ROLE_LABELS,
  GROUP_ROLES,
  PROJECT_CREATOR_ROLES,
  PROPOSAL_TTL_DAYS,
  PROPOSALS_PER_WINDOW,
  PROPOSALS_WINDOW_DAYS,
  SPLIT_HISTORY_PAGE,
  effectiveGroupPermissions,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { redistributeShare, snapshotSplit } from '../payments/ledger';
import { syncRightsOptOuts } from './rights';
import { NotificationsService } from '../notifications/notifications.service';
import { isMemberOf } from './projects.service';
import { setProjectConversationMember } from './project-conversation';
import { viewingAs } from '../observability/request-context';

const ROLES = new Set<string>(GROUP_ROLES);
const PERMS = new Set<string>(GROUP_PERMISSIONS);
const CRAFTS = new Set<string>(PROJECT_CREATOR_ROLES);
const LEAD = new Set(['leader', 'coleader']);
/** Owner decision 2026-12-15 (Q14): no cooldown; permission / role / « Fusion » changes per actor and project. */
const PERM_RL_LIMIT = 30;
const PERM_RL_WINDOW_SECS = 3600;
/** leader > coleader > member — a move down this ladder is a demotion. */
const RANK: Record<string, number> = { leader: 2, coleader: 1, member: 0 };

/** The craft an invitee joins with — the accept path's rule (invitations.service addProjectMembership). */
const joiningCraft = (roles: string[] | null | undefined): string =>
  roles?.find((r) => r === 'scenariste' || r === 'dessinateur') ?? 'scenariste';

/**
 * The creator columns EVERY project/page/asset resolver must select.
 *
 * One definition on purpose: B-4 was a creators select of `accountId` alone — the permission
 * columns never loaded, so no gate was possible downstream no matter what the route did. Selecting
 * this constant makes that failure mode unrepresentable.
 */
export const GROUP_GATE_SELECT = { accountId: true, groupRole: true, permissions: true } as const;

/**
 * The `creators` relation arguments EVERY membership gate must load: CURRENT members only.
 *
 * Removing or leaving RETIRES a WorkCreator (CLAUDE.md « a membership change affects the FUTURE »): the
 * row stays so the credit stays, but a gate that loaded it would hand the retired account its access
 * back. Use this, never a bare `{ select: GROUP_GATE_SELECT }` — `retired-gate.spec.ts` sweeps for that.
 */
export const GROUP_GATE_CREATORS = { where: { retiredAt: null }, select: GROUP_GATE_SELECT } as const;

/** The minimal project shape the exported permission seam needs (a superset of `isMemberOf`'s). */
export type ProjectWithCreators = {
  ownerId: string;
  work: { creators: { accountId: string; groupRole: string; permissions: string[] }[] } | null;
};

/** True when the caller holds `perm` on this project. Owner / leader / co-leader ⇒ always true. */
export function hasGroupPermission(project: ProjectWithCreators, accountId: string, perm: GroupPermission): boolean {
  if (project.ownerId === accountId) return true;
  const row = project.work?.creators.find((c) => c.accountId === accountId);
  if (!row) return false;
  return effectiveGroupPermissions(row).includes(perm);
}

/**
 * The « Écriture » gate for every route that persists project content.
 *
 * Lives here, next to the seam, because it has now been needed by three separate services. Each time it
 * was wired per-route instead, a sibling caller stayed open: the CS-4 gateway had it, the scenario REST
 * routes did not (B-2), and then the CS-3 asset routes did not either (B-4) — a member with the toggle
 * OFF could still version, repoint and permanently delete the very asset B-2 had just protected.
 * Import this; do not re-derive it.
 */
export function assertCanWrite(project: ProjectWithCreators, accountId: string): void {
  if (!hasGroupPermission(project, accountId, 'ecriture')) {
    throw new ForbiddenException("Vous n'avez pas la permission « Écriture » sur ce projet.");
  }
}

/**
 * CS-19 — the « Fusion » gate: integrating a proposed version, rejecting someone else's, and repointing
 * the head (`POST /assets/:id/active-version` IS a merge under another name). Leadership implies it.
 * Q3: also integrating a proposed planche link, and taking a file off a planche (unlink, delete).
 */
export function assertCanMerge(project: ProjectWithCreators, accountId: string, message = "Vous n'avez pas la permission « Fusion » sur ce projet."): void {
  if (!hasGroupPermission(project, accountId, 'fusion')) throw new ForbiddenException(message);
}

/** True for the project owner or a `leader` row (CS-16 project-delete gate). Co-leaders are false. */
export function isGroupLeader(project: ProjectWithCreators, accountId: string): boolean {
  if (project.ownerId === accountId) return true;
  return project.work?.creators.some((c) => c.accountId === accountId && c.groupRole === 'leader') ?? false;
}

/** The minimal shape the manage gate needs — a project row plus its creators' group roles. */
export type ProjectWithGroupRoles = {
  ownerId: string;
  work: { creators: { accountId: string; groupRole: string }[] } | null;
};

/**
 * Leader OR co-leader OR the project owner — the "gérer le groupe" gate (equal leadership).
 *
 * This is the ONE definition of the rule: the CS-10 members routes gate on it, and MC-3's
 * `POST /invitations` project gate consumes it too (B8-R2 — a co-leader must be able to invite
 * from the Groupe page; the old owner-only lookup 403'd exactly the role CS-10 introduces).
 * Exported as a pure function rather than a MembersService method because ProjectsModule already
 * imports InvitationsModule — injecting the service the other way would close a module cycle.
 */
export function canManageProject(project: ProjectWithGroupRoles, accountId: string): boolean {
  if (project.ownerId === accountId) return true;
  const row = project.work?.creators.find((c) => c.accountId === accountId);
  return row?.groupRole === 'leader' || row?.groupRole === 'coleader';
}

/**
 * The group's write lock, taken FIRST by every transaction that changes who is in a group, what they may do or
 * what they earn (revoke, leave, role / leadership changes, proposals and their consents, a join request's
 * answers). Lock order Project → Work → WorkCreator, the order the publish path (CS-11), the rights sync and the
 * erasure use: the concurrent writers queue here instead of deadlocking on the credit rows. NO KEY UPDATE, not
 * UPDATE: inserting a child row (a page, a GroupEvent) only takes KEY SHARE on these rows and must not wait.
 * Transaction-scoped (PgBouncer-safe).
 */
export async function lockGroup(tx: Prisma.TransactionClient, projectId: string, workId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Work" WHERE "id" = ${workId}::uuid FOR NO KEY UPDATE`;
  // The live credits too, in a fixed order: they are read and redistributed under this lock (the revoke race fix).
  await tx.$queryRaw`SELECT "id" FROM "WorkCreator" WHERE "workId" = ${workId}::uuid AND "retiredAt" IS NULL ORDER BY "id" FOR UPDATE`;
}

/** Who decides for the group: the owner and every current leader / co-leader (the « gérer le groupe » set). */
export function groupDeciders(project: ProjectWithGroupRoles): string[] {
  const ids = [project.ownerId, ...(project.work?.creators ?? []).map((c) => c.accountId)];
  return [...new Set(ids)].filter((id) => canManageProject(project, id));
}

/**
 * Grants membership inside the caller's transaction: a WorkCreator row on the project's Work, the project's
 * Discussion thread (CS-8 R2-1b: both or neither) and a `joined` entry in the group history. Idempotent: false when
 * already a current member. A former member's RETIRED row (never deleted: the credit stays) is reactivated as a fresh
 * plain member, the credited craft kept. The ONE place membership is granted (direct invitation, join request).
 */
export async function joinTeam(
  tx: Prisma.TransactionClient,
  projectId: string,
  workId: string,
  accountId: string,
  creatorRoles: string[] | null | undefined,
  invitationId: string,
): Promise<boolean> {
  const existing = await tx.workCreator.findFirst({ where: { workId, accountId } });
  if (existing && !existing.retiredAt) return false;
  let role: string;
  if (existing) {
    role = existing.role;
    await tx.workCreator.update({
      where: { id: existing.id },
      data: { retiredAt: null, groupRole: 'member', permissions: [...DEFAULT_MEMBER_PERMISSIONS], sharePct: 0 },
    });
  } else {
    const order = await tx.workCreator.count({ where: { workId } });
    role = creatorRoles?.find((r) => r === 'scenariste' || r === 'dessinateur') ?? 'scenariste';
    await tx.workCreator.create({ data: { workId, accountId, role, order } });
  }
  await setProjectConversationMember(tx as never, projectId, accountId, 'add');
  // The invitation id lets « Activité du groupe » drop the line it would otherwise derive from the invitation.
  await tx.groupEvent.create({ data: { projectId, workId, actorId: accountId, subjectId: accountId, kind: 'joined', after: { invitationId, role } } });
  return true;
}

/** A join request that ended without anyone answering last: accepted (every current leader had), or expired. */
export type JoinOutcome = { invitationId: string; fromUserId: string; workId: string; projectTitle: string; status: 'accepted' | 'declined' | 'expired'; joined: boolean };

/**
 * Settles the project's pending join requests inside the caller's transaction (group lock held). A request is
 * accepted once EVERY CURRENT decider accepted it, so it is re-evaluated whenever the set of deciders shrinks (a
 * leader leaving, stepping down or demoted, an erasure), not only when someone answers: otherwise a request every
 * remaining leader had accepted would wait forever on someone who is gone. Past its date, it expires.
 */
export async function settleJoinRequests(tx: Prisma.TransactionClient, projectId: string): Promise<JoinOutcome[]> {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { id: true, title: true, ownerId: true, workId: true, deletedAt: true, archivedAt: true, work: { select: { creators: { where: { retiredAt: null }, select: { accountId: true, groupRole: true } } } } },
  });
  if (!project || project.deletedAt || project.archivedAt) return [];
  const pending = await tx.invitation.findMany({
    // An erased person's request is never settled: joinTeam would hand the tombstone a membership.
    where: { kind: 'join', projectId, status: 'pending', fromUser: { deletedAt: null } },
    select: { id: true, fromUserId: true, expiresAt: true, decisions: { select: { accountId: true, decision: true } }, fromUser: { select: { profile: { select: { creatorRoles: true } } } } },
  });
  const deciders = groupDeciders(project);
  const now = new Date();
  const out: JoinOutcome[] = [];
  for (const inv of pending) {
    const base = { invitationId: inv.id, fromUserId: inv.fromUserId, workId: project.workId, projectTitle: project.title };
    if (inv.expiresAt && inv.expiresAt <= now) {
      await tx.invitation.update({ where: { id: inv.id }, data: { status: 'expired', respondedAt: now } });
      out.push({ ...base, status: 'expired', joined: false });
      continue;
    }
    const accepted = new Set(inv.decisions.filter((d) => d.decision === 'accepted').map((d) => d.accountId));
    if (deciders.length === 0 || !deciders.every((d) => accepted.has(d))) continue;
    await tx.invitation.update({ where: { id: inv.id }, data: { status: 'accepted', respondedAt: now } });
    const joined = await joinTeam(tx, project.id, project.workId, inv.fromUserId, inv.fromUser.profile?.creatorRoles, inv.id);
    out.push({ ...base, status: 'accepted', joined });
  }
  return out;
}

/** The asker's notice for a join request's outcome. */
export const joinOutcomeMessage = (o: JoinOutcome) =>
  o.status === 'expired'
    ? `Votre demande pour rejoindre « ${o.projectTitle} » a expiré sans réponse.`
    : `Votre demande pour rejoindre « ${o.projectTitle} » a été ${o.status === 'accepted' ? 'acceptée' : 'refusée'}.`;

/**
 * CS-11: a newcomer to a group that has a rights agreement must accept it before the next publication. The notice to
 * send them (linked to the agreement, refId → « Droits & licence »), or null when the group has none.
 */
export async function rightsConsentNotice(db: Pick<Prisma.TransactionClient, 'rightsAgreement'>, workId: string): Promise<{ refId: string; message: string } | null> {
  const agreement = await db.rightsAgreement.findFirst({ where: { workId }, orderBy: { version: 'desc' }, select: { id: true, work: { select: { title: true } } } });
  return agreement
    ? { refId: agreement.id, message: `Le groupe de « ${agreement.work.title} » a un accord de droits & licence : votre accord est demandé avant la prochaine publication.` }
    : null;
}

type CreatorRow = {
  id: string;
  accountId: string;
  role: string;
  order: number;
  groupRole: string;
  permissions: string[];
  sharePct: number;
  account: { id: string; displayName: string; avatar: string | null; profileSlug: string };
};

type GroupProject = {
  id: string;
  slug: string | null;
  title: string;
  ownerId: string;
  visibility: string;
  workId: string;
  work: { creators: CreatorRow[] } | null;
  invitations: {
    id: string;
    createdAt: Date;
    toUser: { displayName: string; avatar: string | null; profileSlug: string | null; profile: { creatorRoles: string[] } | null };
  }[];
};

/** Everything the group page reads in one query: CURRENT creators (+ their account), pending invitations. */
const GROUP_INCLUDE = {
  work: {
    include: {
      creators: {
        where: { retiredAt: null },
        orderBy: { order: 'asc' as const },
        include: { account: { select: { id: true, displayName: true, avatar: true, profileSlug: true } } },
      },
    },
  },
  invitations: {
    // « Invitées »: direct invitations only (a join request has no invitee; the leaders answer it in /invitations).
    where: { status: 'pending' as never, kind: 'direct' as never },
    orderBy: { createdAt: 'asc' as const },
    include: {
      toUser: { select: { displayName: true, avatar: true, profileSlug: true, profile: { select: { creatorRoles: true } } } },
    },
  },
} as const;

/**
 * CS-10 "Gérer le groupe" — group roles, permission toggles, revoke and the revenue split. The model
 * lives on the EXISTING membership row (`WorkCreator.groupRole/permissions/sharePct`); there is no
 * parallel Member entity. Reads are member-gated (a member must see "votre part"); every mutation is
 * leader/co-leader-only, enforced here (never from a client claim). Every mutation returns the whole
 * refreshed group so the FE swaps one state object.
 */
@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly redis: RedisService, // Q14: the permission-change limiter
  ) {}

  // ── GET /projects/:slug/members ───────────────────────────────────────────
  async getMembers(accountId: string, slug: string): Promise<GroupMembersResponse> {
    const project = await this.ensureOwnerMembership(await this.loadBySlug(accountId, slug), accountId, slug);
    return this.respond(project, accountId);
  }

  private async respond(project: GroupProject, accountId: string): Promise<GroupMembersResponse> {
    const [activity, proposals] = await Promise.all([this.loadActivity(project), this.loadProposals(project, accountId)]);
    return toResponse(project, accountId, activity, proposals);
  }

  /** CS-10 « Modification en attente »: the pending proposals, oldest first, with who still has to answer. */
  private async loadProposals(project: GroupProject, accountId: string): Promise<GroupProposalDto[]> {
    const rows = await this.prisma.groupProposal.findMany({
      where: { workId: project.workId, status: 'pending', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
      include: { consents: { select: { accountId: true, decision: true } } },
    });
    const name = (id: string | null) => (id ? nameIn(project, id) : 'Quelqu’un');
    return rows.map((p) => {
      const said = new Map(p.consents.map((c) => [c.accountId, c.decision]));
      const own = (said.get(accountId) as ProposalAnswer | undefined) ?? null;
      const before = (p.before ?? []) as unknown as Share[];
      const after = (p.shares ?? []) as unknown as Share[];
      // Who is asked (the subject's own consent also suffices for a leadership change, and is the only way when there
      // is nobody else).
      const asked = proposalAsked(p, project);
      const answers = p.kind === 'split' ? asked : [...asked, ...(p.subjectId ? [p.subjectId] : [])];
      return {
        id: p.id,
        kind: p.kind as GroupProposalKind,
        proposerName: name(p.proposerId),
        createdAt: p.createdAt.toISOString(),
        expiresAt: p.expiresAt!.toISOString(),
        subjectName: p.subjectId ? name(p.subjectId) : null,
        toGroupRole: (p.toGroupRole as GroupRole | null) ?? null,
        changes: p.kind === 'split' ? shareChanges(before, after, name) : [],
        needed: asked.length,
        accepted: asked.filter((a) => said.get(a) === 'accept').length,
        awaiting: asked.filter((a) => !said.has(a)).map(name),
        viewerAnswer: own,
        viewerCanAnswer: !own && answers.includes(accountId),
        viewerIsProposer: p.proposerId === accountId,
      };
    });
  }

  /**
   * Studio 5B « Activité du groupe » — invitations sent / accepted / declined, merged with the
   * append-only group history (`GroupEvent`: removals, departures, role / leadership / share changes).
   * Capped, newest first.
   */
  private async loadActivity(project: GroupProject): Promise<GroupActivityItem[]> {
    const [rows, events] = await Promise.all([this.loadInvitationRows(project.id), this.loadGroupEvents(project.workId)]);
    // A join now writes its own `joined` event (joinTeam); the invitation-derived line is only for older joins.
    const recorded = new Set(events.filter((e) => e.kind === 'joined').map((e) => (e.after as { invitationId?: string } | null)?.invitationId));
    const items: GroupActivityItem[] = [];
    for (const r of rows) {
      const joinedHere = r.status === 'accepted' && !recorded.has(r.id);
      if (!r.toUser) {
        // MC-3 Mode B: a join request, then the leaders' outcome; the person asking is the actor throughout.
        const creatorRole = joiningCraft(r.fromUser.profile?.creatorRoles);
        items.push({ kind: 'join_requested', at: r.createdAt.toISOString(), actorName: r.fromUser.displayName, targetName: null, creatorRole });
        if (r.respondedAt && (joinedHere || r.status === 'declined')) {
          const kind = r.status === 'accepted' ? 'joined' : 'join_declined';
          items.push({ kind, at: r.respondedAt.toISOString(), actorName: r.fromUser.displayName, targetName: null, creatorRole });
        }
        continue;
      }
      const creatorRole = joiningCraft(r.toUser.profile?.creatorRoles);
      items.push({ kind: 'invited', at: r.createdAt.toISOString(), actorName: r.fromUser.displayName, targetName: r.toUser.displayName, creatorRole });
      if (r.respondedAt && (joinedHere || r.status === 'declined')) {
        const kind = r.status === 'accepted' ? 'joined' : 'declined';
        items.push({ kind, at: r.respondedAt.toISOString(), actorName: r.toUser.displayName, targetName: null, creatorRole });
      }
    }
    // A proposed split names members who may not be in the event's actor / subject: one lookup for all of them.
    const ids = new Set<string>();
    for (const e of events) {
      if (e.kind !== 'proposal_made') continue;
      const a = (e.after ?? {}) as { before?: Share[]; shares?: Share[] };
      for (const x of [...(a.before ?? []), ...(a.shares ?? [])]) ids.add(x.accountId);
    }
    const name = await this.names([...ids]);
    // « 3 accords sur 4 » (redesign 7 · GROUPE) on each proposal that still waits.
    const proposalIds = events.filter((e) => e.kind === 'proposal_made').map((e) => (e.after as { proposalId?: string } | null)?.proposalId).filter((id): id is string => !!id);
    const waiting = proposalIds.length
      ? await this.prisma.groupProposal.findMany({
          where: { id: { in: proposalIds }, status: 'pending', expiresAt: { gt: new Date() } },
          include: { consents: { select: { accountId: true, decision: true } } },
        })
      : [];
    const progress = new Map(
      waiting.map((p) => {
        const asked = proposalAsked(p, project);
        const yes = new Set(p.consents.filter((c) => c.decision === 'accept').map((c) => c.accountId));
        return [p.id, { accepted: asked.filter((a) => yes.has(a)).length, needed: asked.length }] as const;
      }),
    );
    for (const e of events) items.push(toActivityItem(e, name, progress));
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, GROUP_ACTIVITY_LIMIT);
  }

  // Keyed on the Work: the history outlives the Project (CS-16 purge) and stays readable from the work.
  private loadGroupEvents(workId: string): Promise<GroupEventRow[]> {
    return this.prisma.groupEvent.findMany({
      where: { workId },
      orderBy: { createdAt: 'desc' },
      take: GROUP_ACTIVITY_LIMIT,
      select: {
        kind: true,
        createdAt: true,
        actorId: true,
        subjectId: true,
        before: true,
        after: true,
        actor: { select: { displayName: true } },
        subject: { select: { displayName: true } },
      },
    }) as Promise<GroupEventRow[]>;
  }

  private async loadInvitationRows(projectId: string) {
    return (await this.prisma.invitation.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      take: GROUP_ACTIVITY_LIMIT,
      select: {
        id: true,
        status: true,
        createdAt: true,
        respondedAt: true,
        fromUser: { select: { displayName: true, profile: { select: { creatorRoles: true } } } },
        toUser: { select: { displayName: true, profile: { select: { creatorRoles: true } } } },
      },
    })) as {
      id: string;
      status: string;
      createdAt: Date;
      respondedAt: Date | null;
      fromUser: { displayName: string; profile: { creatorRoles: string[] } | null };
      toUser: { displayName: string; profile: { creatorRoles: string[] } | null } | null; // null: a join request
    }[];
  }

  /**
   * The owner is a member BY DEFINITION — `isMemberOf` grants them everything on `ownerId` alone —
   * but this page reads `WorkCreator` rows. A project whose owner has none therefore rendered an
   * EMPTY « Membres » table and an EMPTY « Partage des revenus », with the owner locked out of their
   * own split. The create path (`projects.service`) does write the row, so this only bites rows that
   * predate it or that a partial cleanup orphaned — but the two sources of truth must never be able
   * to disagree, so repair on read rather than paper over it in the UI.
   *
   * The repaired row is what the create path writes: order-0 leader, taking whatever share is left
   * (100 % when they are alone), so the sum-100 invariant survives.
   */
  private async ensureOwnerMembership(project: GroupProject, accountId: string, slug: string): Promise<GroupProject> {
    const creators = project.work?.creators ?? [];
    if (creators.some((c) => c.accountId === project.ownerId)) return project;
    if (viewingAs()) return project; // Task 25: an admin viewing the site as a member only reads

    const owner = await this.prisma.account.findUnique({
      where: { id: project.ownerId },
      select: { deletedAt: true, profile: { select: { creatorRoles: true } } },
    });
    // F-14: an erased (or erasing) owner is never brought back as a member; its project passed on, or has nobody left.
    if (owner?.deletedAt) return project;
    const taken = creators.reduce((sum, c) => sum + c.sharePct, 0);
    await this.prisma.workCreator.create({
      data: {
        workId: project.workId,
        accountId: project.ownerId,
        role: owner?.profile?.creatorRoles?.find((r) => r === 'scenariste' || r === 'dessinateur') ?? 'scenariste',
        order: 0,
        groupRole: 'leader',
        sharePct: Math.max(0, 100 - taken),
      },
    });
    return this.loadBySlug(accountId, slug);
  }

  // ── PATCH /members/:id ────────────────────────────────────────────────────
  async updateMember(accountId: string, memberId: string, dto: UpdateGroupMemberRequest): Promise<GroupMembersResponse> {
    const { project, row } = await this.loadMemberRow(memberId);
    this.assertCanManage(project, accountId);

    const data: { groupRole?: string; permissions?: string[]; role?: string } = {};
    let demoteTo: string | null = null; // someone else's demotion: a proposal, applied with consent

    if (dto.creatorRole !== undefined) {
      if (!CRAFTS.has(dto.creatorRole)) throw new BadRequestException('Rôle invalide.');
      data.role = dto.creatorRole;
    }

    if (dto.permissions !== undefined) {
      if (!Array.isArray(dto.permissions) || dto.permissions.some((p) => !PERMS.has(p))) {
        throw new BadRequestException('Permission invalide.');
      }
      data.permissions = [...new Set(dto.permissions)];
      const held = row.permissions ?? [];
      // Owner decision 2026-12-15 (Q2): « Fusion » is a toggle like the others, for whoever manages the group
      // (owner, leaders, co-leaders: assertCanManage above). CLAUDE.md « nobody grants themselves a permission they lack »: leadership holds every right already, and a
      // toggle stored on their own row would outlive stepping down.
      if (row.accountId === accountId && data.permissions.some((p) => !held.includes(p))) {
        throw new ForbiddenException('Personne ne peut s’accorder un droit à soi-même.');
      }
    }

    if (dto.groupRole !== undefined) {
      if (!ROLES.has(dto.groupRole)) throw new BadRequestException('Statut de groupe invalide.');
      // Granting OR removing the `leader` status is a leader-only (or owner) decision.
      if ((dto.groupRole === 'leader' || row.groupRole === 'leader') && !isGroupLeader(project, accountId)) {
        throw new ForbiddenException('Seule une personne responsable de groupe peut modifier le statut de responsable.');
      }
      if (row.groupRole === 'leader' && dto.groupRole !== 'leader' && this.leaderCountWithout(project, row.id) === 0) {
        throw new BadRequestException('Le groupe doit garder au moins une personne responsable.');
      }
      // CLAUDE.md « a leader / co-leader is demoted only with their consent or all other leaders' »: stepping down
      // is the caller's own consent and applies now; demoting someone else is a proposal (proposeLeadership).
      if ((RANK[dto.groupRole] ?? 0) < (RANK[row.groupRole] ?? 0) && row.accountId !== accountId) demoteTo = dto.groupRole;
      else data.groupRole = dto.groupRole;
    }

    // The group history records what actually moved: the « Rôle » (craft / toggles) and the status.
    const subject = { projectId: project.id, workId: project.workId, actorId: accountId, subjectId: row.accountId };
    const events: GroupEventData[] = [];
    const roleBefore: Record<string, string | string[]> = {};
    const roleAfter: Record<string, string | string[]> = {};
    if (data.role !== undefined && data.role !== row.role) {
      roleBefore.role = row.role;
      roleAfter.role = data.role;
    }
    if (data.permissions !== undefined && !sameSet(data.permissions, row.permissions ?? [])) {
      roleBefore.permissions = row.permissions;
      roleAfter.permissions = data.permissions;
    }
    if (Object.keys(roleAfter).length > 0) events.push({ ...subject, kind: 'role_changed', before: roleBefore, after: roleAfter });
    if (data.groupRole !== undefined && data.groupRole !== row.groupRole) {
      events.push({ ...subject, kind: 'leader_changed', before: { groupRole: row.groupRole }, after: { groupRole: data.groupRole } });
    }

    let notices: Notice[] = [];
    if (Object.keys(data).length > 0 || demoteTo) {
      // Counted once the body is valid and allowed, and only when something is about to change (Q14).
      await this.rateLimitPermissionChange(accountId, project.id);
      notices = await this.prisma.$transaction(async (tx) => {
        await lockGroup(tx, project.id, project.workId);
        if (Object.keys(data).length > 0) {
          await tx.workCreator.update({ where: { id: memberId }, data });
          if (events.length > 0) await tx.groupEvent.createMany({ data: events });
        }
        const out: Notice[] = [];
        // Their status moved (stepping down, a promotion): a pending demotion / removal about them is moot.
        if (data.groupRole !== undefined && data.groupRole !== row.groupRole) {
          await tx.groupProposal.updateMany({
            where: { workId: project.workId, status: 'pending', kind: { not: 'split' }, subjectId: row.accountId },
            data: { status: 'cancelled', decidedAt: new Date() },
          });
          // One decider fewer (stepping down): a join request every remaining leader accepted is settled.
          if (LEAD.has(row.groupRole) && !LEAD.has(data.groupRole)) out.push(...(await settleWithNotices(tx, project.id)));
        }
        if (demoteTo) out.push(...(await this.proposeLeadership(tx, project, accountId, row.accountId, 'demote', demoteTo)));
        return out;
      });
    }
    await this.send(notices, accountId);
    return this.refresh(project, accountId);
  }

  // ── DELETE /members/:id — revoke ──────────────────────────────────────────
  async revokeMember(accountId: string, memberId: string): Promise<GroupMembersResponse> {
    const { project, row } = await this.loadMemberRow(memberId);
    const leaving = row.accountId === accountId;
    // Leaving is everyone's own call (no « gérer le groupe » right needed); removing someone else is not.
    if (!leaving) this.assertCanManage(project, accountId);

    if (row.accountId === project.ownerId) {
      throw new BadRequestException('Impossible de révoquer la personne propriétaire du projet.');
    }
    if (row.groupRole === 'leader' && !isGroupLeader(project, accountId)) {
      throw new ForbiddenException('Seule une personne responsable de groupe peut modifier le statut de responsable.');
    }
    if (row.groupRole === 'leader' && this.leaderCountWithout(project, row.id) === 0) {
      throw new BadRequestException('Le groupe doit garder au moins une personne responsable.');
    }

    const notices = await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, project.id, project.workId);
      // Same consent rule as a demotion: removing a leader / co-leader is their call, or every other leader's.
      if (LEAD.has(row.groupRole) && !leaving) return this.proposeLeadership(tx, project, accountId, row.accountId, 'revoke', null);
      return this.retire(tx, project, memberId, accountId, leaving);
    });
    await this.send(notices, accountId);
    return this.refresh(project, accountId);
  }

  /**
   * Retires a membership inside the caller's transaction, which holds the group lock. RETIRE, never delete
   * (CLAUDE.md): the credit (role, order) stays on the work and so does what was earned; access, toggles and the share
   * of FUTURE revenue go, zeroed on the row too so even a reader that forgot `retiredAt: null` grants nothing. The
   * "sum = 100" invariant survives: the share goes back to the owner (new members always join at 0 %). A pending
   * split no longer matches the split in force, and a proposal about this person is moot: both are cancelled.
   */
  private async retire(tx: Prisma.TransactionClient, project: GroupProject, memberId: string, actorId: string | null, leaving: boolean): Promise<Notice[]> {
    // What it holds NOW, read under the lock (another change may have moved it since the load).
    const row = await tx.workCreator.findUnique({
      where: { id: memberId },
      select: { accountId: true, groupRole: true, permissions: true, sharePct: true, retiredAt: true },
    });
    if (!row || row.retiredAt) throw new NotFoundException('Membre introuvable');
    // MR-1 « attributed when EARNED »: pin the split in force before the change, version the new one after.
    await snapshotSplit(tx, 'project', project.workId);
    // Guarded on `retiredAt: null`: a concurrent second revoke matches no row and stops here instead of transferring
    // the share twice (belt and braces under the group lock).
    const retired = await tx.workCreator.updateMany({
      where: { id: memberId, retiredAt: null },
      data: { retiredAt: new Date(), groupRole: 'member', permissions: [], sharePct: 0 },
    });
    if (retired.count !== 1) throw new NotFoundException('Membre introuvable');
    // CS-8 R2-1c: evict them from the project's Discussion thread HERE, in the same transaction.
    // MC-9's /conversations/:id/messages authorizes on the participant row alone, so a row left
    // behind is read+write access to the team thread for an account that is no longer a member.
    await setProjectConversationMember(tx as never, project.id, row.accountId, 'remove');
    // The share read just above, under the lock (a split applied meanwhile is seen), goes to who owns the project NOW,
    // if their credit is still live (an erasure may have passed the project on, and retired the owner's row, since the
    // load): never a stale snapshot's row. N2: an atomic increment, never a precomputed sum.
    const ownerId = (await tx.project.findUnique({ where: { id: project.id }, select: { ownerId: true } }))?.ownerId;
    if (ownerId === row.accountId) throw new BadRequestException('Impossible de révoquer la personne propriétaire du projet.');
    const ownerRow = ownerId ? await tx.workCreator.findFirst({ where: { workId: project.workId, accountId: ownerId, retiredAt: null }, select: { id: true } }) : null;
    if (ownerRow && row.sharePct > 0) {
      await tx.workCreator.update({ where: { id: ownerRow.id }, data: { sharePct: { increment: row.sharePct } } });
    } else if (row.sharePct > 0) {
      // F-14 fallback: the owner holds no live row (erased before its project passed on): the share goes to the
      // remaining live members pro rata, as an erasure does.
      const others = await tx.workCreator.findMany({
        where: { workId: project.workId, retiredAt: null },
        select: { id: true, accountId: true, sharePct: true },
        orderBy: { accountId: 'asc' },
      });
      const next = redistributeShare(row.sharePct, others.map((o) => ({ accountId: o.accountId, pct: o.sharePct })));
      for (const [i, o] of others.entries()) {
        if (next[i].pct !== o.sharePct) await tx.workCreator.update({ where: { id: o.id }, data: { sharePct: next[i].pct } });
      }
    }
    await snapshotSplit(tx, 'project', project.workId);
    await tx.groupProposal.updateMany({
      where: { workId: project.workId, status: 'pending', OR: [{ kind: 'split' }, { subjectId: row.accountId }] },
      data: { status: 'cancelled', decidedAt: new Date() },
    });
    await tx.groupEvent.create({
      data: {
        projectId: project.id,
        workId: project.workId,
        actorId,
        subjectId: row.accountId,
        kind: leaving ? 'left' : 'removed',
        before: { groupRole: row.groupRole, permissions: row.permissions, sharePct: row.sharePct },
      },
    });
    // CS-11: they stay a rights-holder (former co-author), but a departure can complete the agreement (a version that
    // only grants more than they accepted no longer waits on them): keep the withdrawn clauses and held releases in
    // step. The group lock already holds the Work, so this adds no wait.
    await syncRightsOptOuts(tx, project.workId);
    // A leader gone: a join request every remaining leader accepted no longer waits on them.
    const settled = LEAD.has(row.groupRole) ? await settleWithNotices(tx, project.id) : [];
    // F-5 — leaving is their own move: no notice.
    return [...(leaving ? [] : [{ recipientId: row.accountId, refId: project.id, message: `Vous ne faites plus partie du groupe « ${project.title} »` }]), ...settled];
  }

  // ── PATCH /projects/:slug/revenue-split ───────────────────────────────────
  /**
   * PROPOSES a new split (CS-10 « Protection contre les changements abusifs »). It applies at once when it reduces
   * nobody but the caller (giving from your own share needs no ceremony); otherwise it waits for every member whose
   * share it reduces (answerProposal), one pending split at a time, rate limited per person.
   */
  async updateRevenueSplit(accountId: string, slug: string, dto: UpdateRevenueSplitRequest): Promise<GroupMembersResponse> {
    const project = await this.loadBySlug(accountId, slug);
    this.assertCanManage(project, accountId);

    const shares = dto.shares ?? [];
    for (const s of shares) {
      if (!Number.isInteger(s.pct) || s.pct < 0 || s.pct > 100) throw new BadRequestException('Part invalide (0 à 100).');
    }
    if (shares.reduce((sum, s) => sum + s.pct, 0) !== 100) {
      throw new BadRequestException('Le total des parts doit faire 100 %.');
    }

    let notices: Notice[] = [];
    try {
      notices = await this.prisma.$transaction(async (tx) => {
        await lockGroup(tx, project.id, project.workId);
        // N3: the member set is re-read INSIDE the transaction (under the lock): CURRENT members only, a retired
        // row keeps its credit, not a share of future revenue.
        const rows = await tx.workCreator.findMany({
          where: { workId: project.workId, retiredAt: null },
          select: { id: true, accountId: true, sharePct: true },
        });
        const byId = new Map(rows.map((r) => [r.id, r]));
        const sent = new Set(shares.map((s) => s.memberId));
        if (shares.length !== byId.size || [...byId.keys()].some((id) => !sent.has(id))) {
          throw new BadRequestException('Chaque membre du groupe doit avoir une part.');
        }
        const before = rows.map((r) => ({ accountId: r.accountId, pct: r.sharePct }));
        const after = shares.map((s) => ({ accountId: byId.get(s.memberId)!.accountId, pct: s.pct }));
        if (shares.every((s) => byId.get(s.memberId)!.sharePct === s.pct)) return []; // nothing moves
        const required = reducedBy(before, after);
        const waits = required.some((a) => a !== accountId);
        await closeExpired(tx, project.workId);
        if (await tx.groupProposal.findFirst({ where: { workId: project.workId, kind: 'split', status: 'pending' }, select: { id: true } })) {
          throw new ConflictException(SPLIT_PENDING);
        }
        if (waits) await assertQuota(tx, project.workId, accountId);
        // The version in force when proposed: the proposal applies on it or not at all.
        const base = await snapshotSplit(tx, 'project', project.workId);
        const p = await tx.groupProposal.create({
          data: {
            projectId: project.id,
            workId: project.workId,
            kind: 'split',
            proposerId: accountId,
            before: before as unknown as Prisma.InputJsonValue,
            shares: after as unknown as Prisma.InputJsonValue,
            baseVersion: base?.version ?? null,
            expiresAt: waits ? expiry() : null,
          },
        });
        if (required.includes(accountId)) await tx.groupProposalConsent.create({ data: { proposalId: p.id, accountId, decision: 'accept' } });
        if (!waits) {
          await this.applySplit(tx, project, p);
          return [];
        }
        await tx.groupEvent.create({
          data: { projectId: project.id, workId: project.workId, actorId: accountId, kind: 'proposal_made', after: { proposalId: p.id, kind: 'split', before, shares: after } },
        });
        const who = nameIn(project, accountId);
        return required
          .filter((a) => a !== accountId)
          .map((a) => ({ recipientId: a, refId: p.id, message: `${who} propose un nouveau partage des revenus de « ${project.title} » qui réduit votre part : votre accord est demandé.` }));
      });
    } catch (e) {
      // Belt and braces: a row that vanished under the transaction stays a French 400; a concurrent twin, a 409.
      if ((e as { code?: string }).code === 'P2025') throw new BadRequestException('Membre introuvable');
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException(SPLIT_PENDING);
      throw e;
    }
    await this.send(notices, accountId);
    return this.refresh(project, accountId);
  }

  /**
   * Applies a split proposal inside the caller's transaction (group lock held). Only on the split it was proposed
   * against: if anything moved since (a departure, an erasure, another change), it is cancelled and nothing is
   * written (false). Else « before » is pinned, the shares move, the new version is appended (MR-1: earnings keep
   * the version they were earned under) and each moved share joins the group history, in the proposer's name.
   */
  private async applySplit(tx: Prisma.TransactionClient, project: GroupProject, p: ProposalCore): Promise<boolean> {
    const rows = await tx.workCreator.findMany({ where: { workId: project.workId, retiredAt: null }, select: { id: true, accountId: true, sharePct: true } });
    const live = new Map(rows.map((r) => [r.accountId, r]));
    const before = (p.before ?? []) as Share[];
    const after = (p.shares ?? []) as Share[];
    const stale =
      before.some((b) => b.pct > 0 && live.get(b.accountId)?.sharePct !== b.pct) ||
      rows.some((r) => r.sharePct > 0 && !before.some((b) => b.accountId === r.accountId && b.pct === r.sharePct)) ||
      after.some((a) => a.pct > 0 && !live.has(a.accountId));
    if (stale) {
      await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'cancelled', decidedAt: new Date() } });
      return false;
    }
    await snapshotSplit(tx, 'project', project.workId);
    const moved = after.filter((a) => live.has(a.accountId) && live.get(a.accountId)!.sharePct !== a.pct);
    for (const a of moved) await tx.workCreator.update({ where: { id: live.get(a.accountId)!.id }, data: { sharePct: a.pct } });
    const version = await snapshotSplit(tx, 'project', project.workId);
    await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'applied', decidedAt: new Date(), appliedVersion: version?.version ?? null } });
    if (moved.length > 0) {
      await tx.groupEvent.createMany({
        data: moved.map((a) => ({
          projectId: project.id,
          workId: project.workId,
          actorId: p.proposerId,
          subjectId: a.accountId,
          kind: 'share_changed' as const,
          before: { sharePct: live.get(a.accountId)!.sharePct },
          after: { sharePct: a.pct },
        })),
      });
    }
    return true;
  }

  /**
   * A leader / co-leader demoted or removed by someone else (group lock held): it applies with their own consent or
   * every OTHER leader's. The proposer's proposal counts as theirs, but never alone (« nothing consequential is
   * unilateral »): with no other leader to agree, only the subject's own consent applies it. So it always waits.
   */
  private async proposeLeadership(
    tx: Prisma.TransactionClient,
    project: GroupProject,
    proposerId: string,
    subjectId: string,
    kind: 'demote' | 'revoke',
    toGroupRole: string | null,
  ): Promise<Notice[]> {
    await closeExpired(tx, project.workId);
    if (await tx.groupProposal.findFirst({ where: { workId: project.workId, kind: { not: 'split' }, subjectId, status: 'pending' }, select: { id: true } })) {
      throw new ConflictException('Une proposition concernant cette personne est déjà en attente.');
    }
    const others = await otherLeaders(tx, project, subjectId);
    await assertQuota(tx, project.workId, proposerId);
    let p: ProposalCore;
    try {
      p = await tx.groupProposal.create({
        data: { projectId: project.id, workId: project.workId, kind, proposerId, subjectId, toGroupRole, expiresAt: expiry() },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Une proposition concernant cette personne est déjà en attente.');
      throw e;
    }
    await tx.groupProposalConsent.create({ data: { proposalId: p.id, accountId: proposerId, decision: 'accept' } });
    await tx.groupEvent.create({
      data: { projectId: project.id, workId: project.workId, actorId: proposerId, subjectId, kind: 'proposal_made', after: { proposalId: p.id, kind, ...(toGroupRole && { toGroupRole }) } },
    });
    const who = nameIn(project, proposerId);
    const target = nameIn(project, subjectId);
    const status = toGroupRole ? GROUP_ROLE_LABELS[toGroupRole as GroupRole].toLowerCase() : '';
    const notices: Notice[] = [
      {
        recipientId: subjectId,
        refId: p.id,
        message:
          kind === 'revoke'
            ? `${who} propose de vous retirer du groupe « ${project.title} » : votre accord est demandé.`
            : `${who} propose de vous passer en ${status} dans le groupe « ${project.title} » : votre accord est demandé.`,
      },
    ];
    for (const a of others.filter((x) => x !== proposerId)) {
      notices.push({
        recipientId: a,
        refId: p.id,
        message:
          kind === 'revoke'
            ? `${who} propose de retirer ${target} du groupe « ${project.title} » : votre accord est demandé.`
            : `${who} propose de passer ${target} en ${status} dans le groupe « ${project.title} » : votre accord est demandé.`,
      });
    }
    return notices;
  }

  /** Applies a demotion / removal (group lock held), or cancels it (null) when it became moot or would leave no leader. */
  private async applyLeadership(tx: Prisma.TransactionClient, project: GroupProject, p: ProposalCore): Promise<Notice[] | null> {
    const row = p.subjectId
      ? await tx.workCreator.findFirst({ where: { workId: project.workId, accountId: p.subjectId, retiredAt: null }, select: { id: true, accountId: true, groupRole: true } })
      : null;
    const leadersLeft = row ? await tx.workCreator.count({ where: { workId: project.workId, retiredAt: null, groupRole: 'leader', id: { not: row.id } } }) : 0;
    const moot =
      !row ||
      !LEAD.has(row.groupRole) ||
      row.accountId === project.ownerId && p.kind === 'revoke' ||
      (row.groupRole === 'leader' && leadersLeft === 0) ||
      (p.kind === 'demote' && (RANK[p.toGroupRole ?? ''] ?? 0) >= (RANK[row.groupRole] ?? 0));
    if (moot) {
      await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'cancelled', decidedAt: new Date() } });
      return null;
    }
    await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'applied', decidedAt: new Date() } });
    const toProposer: Notice[] = p.proposerId ? [{ recipientId: p.proposerId, refId: p.id, message: `Votre proposition pour « ${project.title} » a été acceptée.` }] : [];
    if (p.kind === 'revoke') return [...(await this.retire(tx, project, row.id, p.proposerId, false)), ...toProposer];
    await tx.workCreator.update({ where: { id: row.id }, data: { groupRole: p.toGroupRole! } });
    await tx.groupEvent.create({
      data: {
        projectId: project.id,
        workId: project.workId,
        actorId: p.proposerId,
        subjectId: row.accountId,
        kind: 'leader_changed',
        before: { groupRole: row.groupRole },
        after: { groupRole: p.toGroupRole! },
      },
    });
    const status = GROUP_ROLE_LABELS[p.toGroupRole as GroupRole].toLowerCase();
    return [
      { recipientId: row.accountId, refId: project.id, message: `Vous êtes désormais ${status} dans le groupe « ${project.title} ».` },
      ...toProposer,
      ...(LEAD.has(p.toGroupRole!) ? [] : await settleWithNotices(tx, project.id)), // one decider fewer
    ];
  }

  // ── POST /projects/:slug/proposals/:id/consent ────────────────────────────
  /**
   * Accept or refuse a pending proposal. A split: only a member whose share it reduces answers; any refusal closes
   * it. A demotion / removal: the person concerned or any other leader answers. Under the group lock, so two last
   * consents apply it once and a racing departure is seen (applySplit refuses a stale split).
   */
  async answerProposal(accountId: string, slug: string, proposalId: string, action: ProposalAnswer): Promise<GroupMembersResponse> {
    const project = await this.loadBySlug(accountId, slug);
    const result = await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, project.id, project.workId);
      const p = await tx.groupProposal.findFirst({ where: { id: proposalId, workId: project.workId }, include: { consents: { select: { accountId: true, decision: true } } } });
      if (!p) throw new NotFoundException('Proposition introuvable.');
      if (p.status !== 'pending' || (p.expiresAt && p.expiresAt <= new Date())) throw new ConflictException("Cette proposition n'est plus en attente.");
      const others = p.kind === 'split' ? [] : await otherLeaders(tx, project, p.subjectId);
      const asked = p.kind === 'split' ? reducedBy(p.before as unknown as Share[], p.shares as unknown as Share[]).includes(accountId) : accountId === p.subjectId || others.includes(accountId);
      if (!asked) throw new ForbiddenException('Cette proposition ne vous demande pas votre accord.');
      if (p.consents.some((c) => c.accountId === accountId)) throw new ConflictException('Vous avez déjà répondu à cette proposition.');
      await tx.groupProposalConsent.create({ data: { proposalId: p.id, accountId, decision: action } });
      await tx.groupEvent.create({
        data: { projectId: project.id, workId: project.workId, actorId: accountId, subjectId: p.proposerId, kind: 'proposal_answered', after: { proposalId: p.id, kind: p.kind, decision: action } },
      });
      const outcome = proposalOutcome(p as unknown as ProposalCore, [...p.consents, { accountId, decision: action }], others);
      const toProposer = (verb: string): Notice[] => (p.proposerId ? [{ recipientId: p.proposerId, refId: p.id, message: `Votre proposition pour « ${project.title} » a été ${verb}.` }] : []);
      if (outcome === 'refuse') {
        await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'refused', decidedAt: new Date() } });
        return { notices: toProposer('refusée') };
      }
      if (outcome !== 'apply') return { notices: [] };
      if (p.kind === 'split') return (await this.applySplit(tx, project, p as unknown as ProposalCore)) ? { notices: toProposer('acceptée') } : { stale: true as const };
      const notices = await this.applyLeadership(tx, project, p as unknown as ProposalCore);
      return notices ? { notices } : { stale: true as const };
    });
    // Committed: the proposal is cancelled, the answer kept. Tell the caller why nothing moved.
    if ('stale' in result) throw new ConflictException('Le groupe a changé depuis cette proposition : elle est annulée.');
    await this.send(result.notices, accountId);
    return this.refresh(project, accountId);
  }

  // ── POST /projects/:slug/proposals/:id/withdraw ───────────────────────────
  /** The proposer withdraws their pending proposal: closed, nothing applied, and the group history says so. */
  async withdrawProposal(accountId: string, slug: string, proposalId: string): Promise<GroupMembersResponse> {
    const project = await this.loadBySlug(accountId, slug);
    const asked = await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, project.id, project.workId);
      const p = await tx.groupProposal.findFirst({ where: { id: proposalId, workId: project.workId } });
      if (!p) throw new NotFoundException('Proposition introuvable.');
      if (p.proposerId !== accountId) throw new ForbiddenException('Seule la personne qui a fait la proposition peut la retirer.');
      if (p.status !== 'pending' || (p.expiresAt && p.expiresAt <= new Date())) throw new ConflictException("Cette proposition n'est plus en attente.");
      await tx.groupProposal.update({ where: { id: p.id }, data: { status: 'withdrawn', decidedAt: new Date() } });
      await tx.groupEvent.create({
        data: { projectId: project.id, workId: project.workId, actorId: accountId, subjectId: p.subjectId, kind: 'proposal_withdrawn', after: { proposalId: p.id, kind: p.kind } },
      });
      // Who it asked (and, for a leadership change, the person concerned) learns it is off.
      const creators = await tx.workCreator.findMany({ where: { workId: project.workId, retiredAt: null }, select: { accountId: true, groupRole: true } });
      const people = proposalAsked(p, { ownerId: project.ownerId, work: { creators } });
      return [...new Set([...people, ...(p.subjectId ? [p.subjectId] : [])])].filter((a) => a !== accountId);
    });
    const who = nameIn(project, accountId);
    await this.send(asked.map((recipientId) => ({ recipientId, refId: project.id, message: `${who} a retiré sa proposition pour « ${project.title} ».` })), accountId);
    return this.refresh(project, accountId);
  }

  // ── GET /projects/:slug/revenue-split/history ─────────────────────────────
  /**
   * « Historique des parts »: the append-only RevenueSplit versions, newest first, paged by version. Each one with what
   * moved since the previous version, the proposal that produced it (who proposed, who accepted), and the proposals
   * made while it was in force that never applied (refused, expired, cancelled, and who refused). Every member reads it.
   */
  async splitHistory(accountId: string, slug: string, before?: number): Promise<SplitHistoryResponse> {
    const project = await this.loadBySlug(accountId, slug);
    const rows = await this.prisma.revenueSplit.findMany({
      where: { scope: 'project', scopeId: project.workId, ...(before ? { version: { lt: before } } : {}) },
      orderBy: { version: 'desc' },
      take: SPLIT_HISTORY_PAGE + 1, // the extra one is the diff base of the oldest on the page
    });
    const page = rows.slice(0, SPLIT_HISTORY_PAGE);
    const versions = page.map((r) => r.version);
    const proposals = versions.length
      ? await this.prisma.groupProposal.findMany({
          where: { workId: project.workId, kind: 'split', OR: [{ appliedVersion: { in: versions } }, { baseVersion: { in: versions }, status: { not: 'applied' } }] },
          orderBy: { createdAt: 'asc' },
          select: { status: true, baseVersion: true, appliedVersion: true, createdAt: true, expiresAt: true, decidedAt: true, proposerId: true, consents: { select: { accountId: true, decision: true } } },
        })
      : [];
    const ids = new Set<string>();
    for (const r of rows) for (const s of r.shares as unknown as Share[]) ids.add(s.accountId);
    for (const p of proposals) {
      if (p.proposerId) ids.add(p.proposerId);
      for (const c of p.consents) ids.add(c.accountId);
    }
    const name = await this.names([...ids]);
    const now = new Date();
    const items: SplitHistoryEntry[] = page.map((r, i) => {
      const shares = r.shares as unknown as Share[];
      const prev = rows[i + 1];
      const applied = proposals.find((p) => p.appliedVersion === r.version && p.status === 'applied');
      const closed = proposals.filter((p) => p.baseVersion === r.version && p.status !== 'applied' && !(p.status === 'pending' && p.expiresAt && p.expiresAt > now));
      return {
        version: r.version,
        at: r.createdAt.toISOString(),
        reason: r.reason === 'account_erased' ? 'account_erased' : null,
        shares: shares.map((s) => ({ name: name(s.accountId), pct: s.pct })),
        changes: prev ? shareChanges(prev.shares as unknown as Share[], shares, name) : [],
        proposal: applied
          ? { proposerName: name(applied.proposerId), acceptedBy: applied.consents.filter((c) => c.decision === 'accept' && c.accountId !== applied.proposerId).map((c) => name(c.accountId)) }
          : null,
        closed: closed.map((p) => {
          const expired = p.status === 'pending' || p.status === 'expired';
          return {
            proposerName: name(p.proposerId),
            status: (expired ? 'expired' : p.status) as 'refused' | 'expired' | 'cancelled',
            at: ((expired ? p.expiresAt : p.decidedAt) ?? p.createdAt).toISOString(),
            refusedBy: p.consents.filter((c) => c.decision === 'refuse').map((c) => name(c.accountId)),
          };
        }),
      };
    });
    return { items, nextBefore: rows.length > SPLIT_HISTORY_PAGE ? page[page.length - 1].version : null };
  }

  // ── GET /group-proposals/:id/location ─────────────────────────────────────
  /** Where a consent request notification opens: the proposal's project, for a current member only (else 404). */
  async proposalLocation(accountId: string, id: string): Promise<GroupProposalLocationResponse> {
    const p = await this.prisma.groupProposal.findUnique({
      where: { id },
      select: { kind: true, project: { select: { slug: true, ownerId: true, deletedAt: true, work: { select: { creators: { where: { retiredAt: null }, select: { accountId: true } } } } } } },
    });
    if (!p?.project?.slug || !isMemberOf(p.project, accountId)) throw new NotFoundException('Proposition introuvable.');
    return { projectSlug: p.project.slug, kind: p.kind as GroupProposalKind };
  }

  /** F-5 notices, after commit and best-effort: a change never fails on its notification. */
  private async send(notices: Notice[], sourceUserId: string): Promise<void> {
    for (const n of notices) {
      try {
        await this.notifications.create({ recipientId: n.recipientId, type: n.type ?? 'project_activity', refId: n.refId, sourceUserId, message: n.message });
      } catch (e) {
        this.logger.error(`CS-10 notification failed for ${n.recipientId}: ${(e as Error).message}`);
      }
    }
  }

  /** Display names by account id; an erased account (F-14) reads as someone. */
  private async names(ids: string[]): Promise<(id: string | null) => string> {
    const rows = ids.length ? await this.prisma.account.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, deletedAt: true } }) : [];
    const map = new Map(rows.filter((r) => !r.deletedAt).map((r) => [r.id, r.displayName]));
    return (id) => (id && map.get(id)) || 'Quelqu’un';
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  /** Same 404/403 matrix as the workspace read: unknown → 404, non-member public → 403, private → 404. */
  private async loadBySlug(accountId: string, slug: string): Promise<GroupProject> {
    const project = (await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      include: GROUP_INCLUDE,
    })) as unknown as GroupProject | null;
    if (!project) throw new NotFoundException('Projet introuvable');
    if (!isMemberOf(project as never, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Projet introuvable');
    }
    return project;
  }

  /** `:id` is a WorkCreator id → resolve its Work's Project. A row with no project → 404. */
  private async loadMemberRow(memberId: string): Promise<{ project: GroupProject; row: CreatorRow }> {
    const ref = await this.prisma.workCreator.findUnique({ where: { id: memberId }, select: { workId: true } });
    if (!ref) throw new NotFoundException('Membre introuvable');
    const project = (await this.prisma.project.findFirst({
      where: { workId: ref.workId, deletedAt: null },
      include: GROUP_INCLUDE,
    })) as unknown as GroupProject | null;
    const row = project?.work?.creators.find((c) => c.id === memberId);
    if (!project || !row) throw new NotFoundException('Membre introuvable');
    return { project, row };
  }

  /** Same shape as the controllers' Redis limiters (fail-closed, e2e escape hatch never in prod), keyed per actor AND project. */
  private async rateLimitPermissionChange(accountId: string, projectId: string): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:group-perm:${accountId}:${projectId}`;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(key);
    } catch {
      throw new HttpException({ statusCode: 429, message: 'Service temporairement indisponible. Réessayez plus tard.', error: 'RATE_LIMIT_UNAVAILABLE' }, 429);
    }
    if (count === 1) await this.redis.expire(key, PERM_RL_WINDOW_SECS);
    if (count > PERM_RL_LIMIT) {
      throw new HttpException({ statusCode: 429, message: 'Trop de changements de droits sur ce projet. Réessayez plus tard.', error: 'RATE_LIMITED' }, 429);
    }
  }

  private assertCanManage(project: GroupProject, accountId: string): void {
    if (!canManageProject(project as never, accountId)) throw new ForbiddenException('Réservé aux responsables de groupe.');
  }

  private leaderCountWithout(project: GroupProject, memberId: string): number {
    return (project.work?.creators ?? []).filter((c) => c.id !== memberId && c.groupRole === 'leader').length;
  }

  /** Re-read the group after a write so the FE swaps one authoritative state object. */
  private async refresh(project: GroupProject, accountId: string): Promise<GroupMembersResponse> {
    const fresh = (await this.prisma.project.findFirst({
      where: { id: project.id },
      include: GROUP_INCLUDE,
    })) as unknown as GroupProject | null;
    return this.respond(fresh ?? project, accountId);
  }
}

// ── CS-10 proposals ─────────────────────────────────────────────────────────

type Share = { accountId: string; pct: number };
/** A notification to send after commit. */
type Notice = { recipientId: string; refId: string; message: string; type?: 'invitation' | 'project_activity' };
type ProposalCore = {
  id: string;
  kind: string;
  proposerId: string | null;
  subjectId: string | null;
  toGroupRole: string | null;
  before: unknown;
  shares: unknown;
};

const SPLIT_PENDING = 'Une modification des parts est déjà en attente : elle doit être acceptée, refusée ou expirer avant une autre.';
const DAY_MS = 86_400_000;
const expiry = () => new Date(Date.now() + PROPOSAL_TTL_DAYS * DAY_MS);

/** split: the members whose share it REDUCES (their consent is required). */
export function reducedBy(before: Share[], after: Share[]): string[] {
  const next = new Map(after.map((s) => [s.accountId, s.pct]));
  return before.filter((b) => (next.get(b.accountId) ?? 0) < b.pct).map((b) => b.accountId);
}

/**
 * Where the answers leave a proposal: 'apply', 'refuse' (closed) or null (still waiting).
 * - split: every member it reduces accepted → apply; any of them refusing → refuse.
 * - demote / revoke: the subject accepting, or every OTHER current leader accepting → apply. The proposer's own
 *   acceptance never suffices alone: with no leader besides the proposer and the subject, only the subject applies it.
 *   The subject refusing leaves the other leaders' path open, and one of them refusing leaves the subject's: closed
 *   only when both are.
 */
export function proposalOutcome(p: ProposalCore, answers: { accountId: string; decision: string }[], others: string[]): 'apply' | 'refuse' | null {
  const said = new Map(answers.map((a) => [a.accountId, a.decision]));
  if (p.kind === 'split') {
    const required = reducedBy(p.before as Share[], p.shares as Share[]);
    if (required.some((a) => said.get(a) === 'refuse')) return 'refuse';
    return required.every((a) => said.get(a) === 'accept') ? 'apply' : null;
  }
  if (p.subjectId && said.get(p.subjectId) === 'accept') return 'apply';
  const rest = others.filter((a) => a !== p.proposerId);
  if (rest.length > 0 && others.every((a) => said.get(a) === 'accept')) return 'apply';
  const subjectClosed = !p.subjectId || said.get(p.subjectId) === 'refuse';
  return subjectClosed && (rest.length === 0 || rest.some((a) => said.get(a) === 'refuse')) ? 'refuse' : null;
}

/** Shares that moved, in %: absent from `from` = enters (null), absent from `to` = leaves (null). */
function shareChanges(from: Share[], to: Share[], name: (id: string) => string): ShareChangeDto[] {
  const a = new Map(from.map((s) => [s.accountId, s.pct]));
  const b = new Map(to.map((s) => [s.accountId, s.pct]));
  return [...new Set([...b.keys(), ...a.keys()])]
    .filter((id) => a.get(id) !== b.get(id))
    .map((id) => ({ name: name(id), from: a.get(id) ?? null, to: b.get(id) ?? null }));
}

/** The « Fusion » state after a change that moved that toggle and nothing else; undefined otherwise. */
function fusionToggle(before: GroupPermission[] | undefined, after: GroupPermission[] | undefined): boolean | undefined {
  if (!before || !after || before.includes('fusion') === after.includes('fusion')) return undefined;
  const rest = (p: GroupPermission[]) => p.filter((x) => x !== 'fusion').sort().join();
  return rest(before) === rest(after) ? after.includes('fusion') : undefined;
}

/** The CURRENT deciders other than `subjectId`, read under the group lock (the set may have changed since the load). */
async function otherLeaders(tx: Prisma.TransactionClient, project: GroupProject, subjectId: string | null): Promise<string[]> {
  const creators = await tx.workCreator.findMany({ where: { workId: project.workId, retiredAt: null }, select: { accountId: true, groupRole: true } });
  return groupDeciders({ ownerId: project.ownerId, work: { creators } }).filter((a) => a !== subjectId);
}

/** A pending proposal past its date is closed as expired (lazily, by the next writer on the work). */
function closeExpired(tx: Prisma.TransactionClient, workId: string) {
  return tx.groupProposal.updateMany({ where: { workId, status: 'pending', expiresAt: { lte: new Date() } }, data: { status: 'expired', decidedAt: new Date() } });
}

/** Harassment-by-renegotiation: proposals that wait for consent, per person and project over the window. */
async function assertQuota(tx: Prisma.TransactionClient, workId: string, proposerId: string): Promise<void> {
  const since = new Date(Date.now() - PROPOSALS_WINDOW_DAYS * DAY_MS);
  const made = await tx.groupProposal.count({ where: { workId, proposerId, expiresAt: { not: null }, createdAt: { gte: since } } });
  if (made >= PROPOSALS_PER_WINDOW) throw new HttpException('Trop de propositions sur ce projet ces derniers jours. Réessayez plus tard.', 429);
}

/** Settles the project's join requests (group lock held) and words what it decided for the askers. */
async function settleWithNotices(tx: Prisma.TransactionClient, projectId: string): Promise<Notice[]> {
  const out: Notice[] = [];
  for (const o of await settleJoinRequests(tx, projectId)) {
    out.push({ recipientId: o.fromUserId, refId: o.invitationId, type: 'invitation', message: joinOutcomeMessage(o) });
    const rights = o.joined ? await rightsConsentNotice(tx, o.workId) : null;
    if (rights) out.push({ recipientId: o.fromUserId, refId: rights.refId, message: rights.message });
  }
  return out;
}

/** Who a pending proposal asks: the members a split reduces · the leaders besides the subject and the proposer. */
function proposalAsked(p: { kind: string; before: unknown; shares: unknown; subjectId: string | null; proposerId: string | null }, project: ProjectWithGroupRoles): string[] {
  return p.kind === 'split'
    ? reducedBy((p.before ?? []) as Share[], (p.shares ?? []) as Share[])
    : groupDeciders(project).filter((a) => a !== p.subjectId && a !== p.proposerId);
}

/** A current member's name from the loaded group. */
function nameIn(project: GroupProject, accountId: string): string {
  return project.work?.creators.find((c) => c.accountId === accountId)?.account.displayName ?? 'Quelqu’un';
}

type GroupEventData = Prisma.GroupEventCreateManyInput & { kind: GroupEventKind };

type GroupEventRow = {
  kind: string;
  createdAt: Date;
  actorId: string | null;
  subjectId: string | null;
  before: unknown;
  after: unknown;
  actor: { displayName: string } | null;
  subject: { displayName: string } | null;
};

const sameSet = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();

/** A GroupEvent row → its « Activité du groupe » line data. A deleted account (SetNull) reads as someone. */
function toActivityItem(
  e: GroupEventRow,
  name: (id: string) => string,
  progress: Map<string, { accepted: number; needed: number }> = new Map(),
): GroupActivityItem {
  const before = (e.before ?? {}) as { sharePct?: number; permissions?: GroupPermission[] };
  const after = (e.after ?? {}) as {
    role?: string;
    permissions?: GroupPermission[];
    groupRole?: GroupRole;
    sharePct?: number;
    version?: number;
    kind?: GroupProposalKind;
    toGroupRole?: GroupRole;
    decision?: ProposalAnswer;
    before?: Share[];
    shares?: Share[];
    proposalId?: string;
  };
  // CS-11: new terms concern the whole group, never one target. CS-10: a split proposal neither.
  // PUB-1: an unpublished chapter neither.
  const own =
    e.subjectId === e.actorId ||
    e.kind === 'rights_changed' ||
    e.kind === 'chapter_unpublished' ||
    ((e.kind === 'proposal_made' || e.kind === 'proposal_withdrawn') && after.kind === 'split');
  const waits = after.proposalId ? progress.get(after.proposalId) : undefined;
  return {
    kind: e.kind as GroupEventKind,
    at: e.createdAt.toISOString(),
    actorName: e.actor?.displayName ?? 'Quelqu’un',
    targetName: own ? null : (e.subject?.displayName ?? 'Quelqu’un'),
    creatorRole: after.role ?? null,
    ...(after.permissions !== undefined && { permissions: after.permissions }),
    // Q2: a change of the « Fusion » toggle alone reads as granted / revoked (« Lecture seule » stays a role change).
    ...(fusionToggle(before.permissions, after.permissions) !== undefined && { fusion: fusionToggle(before.permissions, after.permissions) }),
    ...(after.groupRole !== undefined && { groupRole: after.groupRole }),
    ...(e.kind === 'share_changed' && { share: { from: before.sharePct ?? 0, to: after.sharePct ?? 0 } }),
    // CS-11: the agreement version written or accepted, and for new terms what moved.
    ...((e.kind === 'rights_changed' || e.kind === 'rights_consented') && { rightsVersion: after.version }),
    ...(e.kind === 'rights_changed' && { rightsChange: rightsChangeOf(e.before, e.after) }),
    // CS-10: what was proposed (a split's moves, a demotion's status), and the answer given.
    ...(e.kind === 'proposal_made' &&
      after.kind && {
        proposal: {
          kind: after.kind,
          ...(after.kind === 'split' && { changes: shareChanges(after.before ?? [], after.shares ?? [], name) }),
          ...(after.toGroupRole && { toGroupRole: after.toGroupRole }),
          ...(waits && { progress: waits }),
        },
      }),
    ...(e.kind === 'proposal_answered' && after.kind && { proposal: { kind: after.kind, decision: after.decision } }),
    ...(e.kind === 'proposal_withdrawn' && after.kind && { proposal: { kind: after.kind } }),
    ...(e.kind === 'chapter_unpublished' && { chapterNumber: (e.after as { chapterNumber?: number } | null)?.chapterNumber }),
  };
}

type RightsEventTerms = { ownershipModel?: RightsOwnershipModel; soleOwnerId?: string | null; clauses?: Partial<RightsClauses>; notesChanged?: boolean };

/** CS-11: a terms change, before → after, from the GroupEvent (the first version has no « before »). */
function rightsChangeOf(rawBefore: unknown, rawAfter: unknown): NonNullable<GroupActivityItem['rightsChange']> {
  const b = (rawBefore ?? null) as RightsEventTerms | null;
  const a = (rawAfter ?? {}) as RightsEventTerms;
  const bc = b?.clauses ?? {};
  const ac = a.clauses ?? {};
  return {
    ...(a.ownershipModel && b?.ownershipModel !== a.ownershipModel && { ownership: { from: b?.ownershipModel ?? null, to: a.ownershipModel } }),
    ...(b && a.ownershipModel === 'sole' && b.ownershipModel === 'sole' && 'soleOwnerId' in a && b.soleOwnerId !== a.soleOwnerId && { soleOwnerChanged: true }),
    granted: b ? RIGHTS_CLAUSES.filter((c) => ac[c] && !bc[c]) : [],
    withdrawn: b ? RIGHTS_CLAUSES.filter((c) => bc[c] && !ac[c]) : [],
    ...(a.notesChanged && { notesChanged: true }),
  };
}

/** Owner row first, then WorkCreator.order asc (the prototype's member ordering). */
function orderedCreators(project: GroupProject): CreatorRow[] {
  const rows = [...(project.work?.creators ?? [])];
  rows.sort((a, b) => {
    const ao = a.accountId === project.ownerId ? -1 : 0;
    const bo = b.accountId === project.ownerId ? -1 : 0;
    return ao - bo || a.order - b.order;
  });
  return rows;
}

function toMemberDto(row: CreatorRow, ownerId: string): GroupMemberDto {
  return {
    id: row.id,
    accountId: row.accountId,
    name: row.account.displayName,
    slug: row.account.profileSlug ?? null,
    avatar: row.account.avatar,
    creatorRole: row.role,
    isOwner: row.accountId === ownerId,
    groupRole: row.groupRole as GroupRole,
    permissions: (row.permissions ?? []).filter((p): p is GroupPermission => PERMS.has(p)),
    effectivePermissions: effectiveGroupPermissions(row),
    sharePct: row.sharePct,
  };
}

function toResponse(project: GroupProject, accountId: string, activity: GroupActivityItem[], proposals: GroupProposalDto[]): GroupMembersResponse {
  const rows = orderedCreators(project);
  const members = rows.map((r) => toMemberDto(r, project.ownerId));
  const self = rows.find((r) => r.accountId === accountId);
  const isOwner = project.ownerId === accountId;
  return {
    projectId: project.id,
    projectTitle: project.title,
    members,
    pending: (project.invitations ?? []).map((i) => ({
      invitationId: i.id,
      name: i.toUser.displayName,
      avatar: i.toUser.avatar,
      slug: i.toUser.profileSlug ?? null,
      creatorRole: joiningCraft(i.toUser.profile?.creatorRoles),
      invitedAt: i.createdAt.toISOString(),
    })),
    activity,
    proposals,
    viewer: {
      memberId: self?.id ?? null,
      groupRole: (self?.groupRole as GroupRole | undefined) ?? null,
      canManage: canManageProject(project as never, accountId),
      isLeader: isOwner || self?.groupRole === 'leader',
    },
    splitTotal: members.reduce((sum, m) => sum + m.sharePct, 0),
  };
}
