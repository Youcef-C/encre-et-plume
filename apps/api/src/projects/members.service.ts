import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type {
  GroupMemberDto,
  GroupMembersResponse,
  GroupPermission,
  GroupRole,
  UpdateGroupMemberRequest,
  UpdateRevenueSplitRequest,
} from '@encre-et-plume/shared';
import type { GroupActivityItem, GroupEventKind, RightsClauses, RightsOwnershipModel } from '@encre-et-plume/shared';
import { RIGHTS_CLAUSES } from '@encre-et-plume/shared';
import {
  GROUP_ACTIVITY_LIMIT,
  GROUP_PERMISSIONS,
  GROUP_ROLES,
  PROJECT_CREATOR_ROLES,
  effectiveGroupPermissions,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { redistributeShare, snapshotSplit } from '../payments/ledger';
import { syncRightsOptOuts } from './rights';
import { NotificationsService } from '../notifications/notifications.service';
import { isMemberOf } from './projects.service';
import { setProjectConversationMember } from './project-conversation';

const ROLES = new Set<string>(GROUP_ROLES);
const PERMS = new Set<string>(GROUP_PERMISSIONS);
const CRAFTS = new Set<string>(PROJECT_CREATOR_ROLES);
const LEAD = new Set(['leader', 'coleader']);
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
 */
export function assertCanMerge(project: ProjectWithCreators, accountId: string): void {
  if (!hasGroupPermission(project, accountId, 'fusion')) {
    throw new ForbiddenException("Vous n'avez pas la permission « Fusion » sur ce projet.");
  }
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
}

/** Who decides for the group: the owner and every current leader / co-leader (the « gérer le groupe » set). */
export function groupDeciders(project: ProjectWithGroupRoles): string[] {
  const ids = [project.ownerId, ...(project.work?.creators ?? []).map((c) => c.accountId)];
  return [...new Set(ids)].filter((id) => canManageProject(project, id));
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
  ) {}

  // ── GET /projects/:slug/members ───────────────────────────────────────────
  async getMembers(accountId: string, slug: string): Promise<GroupMembersResponse> {
    const project = await this.ensureOwnerMembership(await this.loadBySlug(accountId, slug), accountId, slug);
    return toResponse(project, accountId, await this.loadActivity(project.id, project.workId));
  }

  /**
   * Studio 5B « Activité du groupe » — invitations sent / accepted / declined, merged with the
   * append-only group history (`GroupEvent`: removals, departures, role / leadership / share changes).
   * Capped, newest first.
   */
  private async loadActivity(projectId: string, workId: string): Promise<GroupActivityItem[]> {
    const [rows, events] = await Promise.all([this.loadInvitationRows(projectId), this.loadGroupEvents(workId)]);
    const items: GroupActivityItem[] = [];
    for (const r of rows) {
      if (!r.toUser) {
        // MC-3 Mode B: a join request, then the leaders' outcome; the person asking is the actor throughout.
        const creatorRole = joiningCraft(r.fromUser.profile?.creatorRoles);
        items.push({ kind: 'join_requested', at: r.createdAt.toISOString(), actorName: r.fromUser.displayName, targetName: null, creatorRole });
        if (r.respondedAt && (r.status === 'accepted' || r.status === 'declined')) {
          const kind = r.status === 'accepted' ? 'joined' : 'join_declined';
          items.push({ kind, at: r.respondedAt.toISOString(), actorName: r.fromUser.displayName, targetName: null, creatorRole });
        }
        continue;
      }
      const creatorRole = joiningCraft(r.toUser.profile?.creatorRoles);
      items.push({ kind: 'invited', at: r.createdAt.toISOString(), actorName: r.fromUser.displayName, targetName: r.toUser.displayName, creatorRole });
      if (r.respondedAt && (r.status === 'accepted' || r.status === 'declined')) {
        const kind = r.status === 'accepted' ? 'joined' : 'declined';
        items.push({ kind, at: r.respondedAt.toISOString(), actorName: r.toUser.displayName, targetName: null, creatorRole });
      }
    }
    for (const e of events) items.push(toActivityItem(e));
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
        status: true,
        createdAt: true,
        respondedAt: true,
        fromUser: { select: { displayName: true, profile: { select: { creatorRoles: true } } } },
        toUser: { select: { displayName: true, profile: { select: { creatorRoles: true } } } },
      },
    })) as {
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

    if (dto.creatorRole !== undefined) {
      if (!CRAFTS.has(dto.creatorRole)) throw new BadRequestException('Rôle invalide.');
      data.role = dto.creatorRole;
    }

    if (dto.permissions !== undefined) {
      if (!Array.isArray(dto.permissions) || dto.permissions.some((p) => !PERMS.has(p))) {
        throw new BadRequestException('Permission invalide.');
      }
      data.permissions = [...new Set(dto.permissions)];
    }

    if (dto.groupRole !== undefined) {
      if (!ROLES.has(dto.groupRole)) throw new BadRequestException('Statut de groupe invalide.');
      // Granting OR removing the `leader` status is a leader-only (or owner) decision.
      if ((dto.groupRole === 'leader' || row.groupRole === 'leader') && !isGroupLeader(project, accountId)) {
        throw new ForbiddenException('Seule une personne responsable de groupe peut modifier le statut de responsable.');
      }
      // CLAUDE.md « nothing consequential is unilateral »: a leader / co-leader is demoted only with
      // their consent. The one consent the server can verify is the caller's own — stepping down.
      // ponytail: « or all other leaders' consent » needs a proposal model; add it with one.
      if ((RANK[dto.groupRole] ?? 0) < (RANK[row.groupRole] ?? 0) && row.accountId !== accountId) {
        throw new ForbiddenException('Rétrograder une personne responsable exige son accord.');
      }
      if (row.groupRole === 'leader' && dto.groupRole !== 'leader' && this.leaderCountWithout(project, row.id) === 0) {
        throw new BadRequestException('Le groupe doit garder au moins une personne responsable.');
      }
      data.groupRole = dto.groupRole;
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

    if (Object.keys(data).length > 0) {
      await this.prisma.$transaction(async (tx) => {
        await tx.workCreator.update({ where: { id: memberId }, data });
        if (events.length > 0) await tx.groupEvent.createMany({ data: events });
      });
    }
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
    // Same consent rule as a demotion: removing a leader / co-leader is their call (leaving).
    if (LEAD.has(row.groupRole) && row.accountId !== accountId) {
      throw new ForbiddenException('Retirer une personne responsable du projet exige son accord.');
    }
    if (row.groupRole === 'leader' && this.leaderCountWithout(project, row.id) === 0) {
      throw new BadRequestException('Le groupe doit garder au moins une personne responsable.');
    }

    // The "sum = 100" invariant must survive every membership change: the revoked share goes back to
    // the owner's row (new members always join at 0 %).
    const ownerRow = project.work?.creators.find((c) => c.accountId === project.ownerId);
    await this.prisma.$transaction(async (tx) => {
      // MR-1 « attributed when EARNED »: pin the split in force before the change, version the new one after.
      await snapshotSplit(tx, 'project', project.workId);
      // RETIRE, never delete (CLAUDE.md): the credit (role, order) stays on the work; access, toggles and
      // the share of FUTURE revenue go — zeroed on the row too, so even a reader that forgot the
      // `retiredAt: null` filter grants nothing. Guarded on `retiredAt: null`: a concurrent second revoke
      // matches no row and rolls back here instead of transferring the share twice.
      const retired = await tx.workCreator.updateMany({
        where: { id: memberId, retiredAt: null },
        data: { retiredAt: new Date(), groupRole: 'member', permissions: [], sharePct: 0 },
      });
      if (retired.count !== 1) throw new NotFoundException('Membre introuvable');
      // CS-8 R2-1c: evict them from the project's Discussion thread HERE, in the same transaction.
      // MC-9's /conversations/:id/messages authorizes on the participant row alone, so a row left
      // behind is read+write access to the team thread for an account that is no longer a member.
      await setProjectConversationMember(tx as never, project.id, row.accountId, 'remove');
      if (ownerRow && row.sharePct > 0) {
        // N2: atomic increment — a precomputed `ownerRow.sharePct + row.sharePct` read from the
        // pre-transaction snapshot loses one transfer when two revokes race (sum ≠ 100).
        await tx.workCreator.update({ where: { id: ownerRow.id }, data: { sharePct: { increment: row.sharePct } } });
      } else if (row.sharePct > 0) {
        // F-14 fallback: the owner holds no live row (erased before its project passed on): the share goes to the
        // remaining live members pro rata, as an erasure does, read inside this transaction.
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
      await tx.groupEvent.create({
        data: {
          projectId: project.id,
          workId: project.workId,
          actorId: accountId,
          subjectId: row.accountId,
          kind: leaving ? 'left' : 'removed',
          before: { groupRole: row.groupRole, permissions: row.permissions, sharePct: row.sharePct },
        },
      });
      // CS-11: they stay a rights-holder (former co-author), but a departure can complete the agreement (a version that
      // only grants more than they accepted no longer waits on them): keep the withdrawn clauses and held releases in
      // step. AFTER the GroupEvent insert on purpose: every writer takes the Project (that insert's FK lock) before the
      // Work (this sync), the order the publish path uses (Project FOR UPDATE, then Work FOR SHARE); the reverse
      // order deadlocks against a concurrent publish.
      await syncRightsOptOuts(tx, project.workId);
    });

    // F-5 side effect — best-effort, never fails the revoke. Leaving is their own move: no notice.
    if (!leaving) {
      try {
        await this.notifications.create({
          recipientId: row.accountId,
          type: 'project_activity',
          refId: project.id,
          sourceUserId: accountId,
          message: `Vous ne faites plus partie du groupe « ${project.title} »`,
        });
      } catch (e) {
        this.logger.error(`CS-10 revoke notification failed for ${row.accountId}: ${(e as Error).message}`);
      }
    }

    return this.refresh(project, accountId);
  }

  // ── PATCH /projects/:slug/revenue-split ───────────────────────────────────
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

    // N3: the member set is re-read INSIDE the transaction so validation and writes see one
    // snapshot. Reading it from the pre-transaction load let a concurrent revoke slip in between
    // and turned a `workCreator.update` into a raw Prisma P2025 → 500 instead of the French 400.
    try {
      await this.prisma.$transaction(async (tx) => {
        // CURRENT members only: a retired row keeps its credit, not a share of future revenue.
        const rows = await tx.workCreator.findMany({
          where: { workId: project.workId, retiredAt: null },
          select: { id: true, accountId: true, sharePct: true },
        });
        const memberIds = new Set(rows.map((r) => r.id));
        const sent = new Set(shares.map((s) => s.memberId));
        if (shares.length !== memberIds.size || [...memberIds].some((id) => !sent.has(id))) {
          throw new BadRequestException('Chaque membre du groupe doit avoir une part.');
        }
        // CLAUDE.md « a change that reduces someone's share needs their consent ». Without a
        // proposal model the only verifiable consent is the caller's: give from your own share,
        // never take from another's. Checked on the in-transaction snapshot (N3).
        // ponytail: proposals + approvals (« Modification en attente ») need a model.
        const before = new Map(rows.map((r) => [r.id, r]));
        if (shares.some((s) => before.get(s.memberId)!.accountId !== accountId && s.pct < before.get(s.memberId)!.sharePct)) {
          throw new ForbiddenException('Seule la personne concernée peut réduire sa part.');
        }
        // MR-1 « attributed when EARNED »: pin the split in force before the change, version the new one after.
        await snapshotSplit(tx, 'project', project.workId);
        for (const s of shares) {
          await tx.workCreator.update({ where: { id: s.memberId }, data: { sharePct: s.pct } });
        }
        await snapshotSplit(tx, 'project', project.workId);
        const moved = shares.filter((s) => before.get(s.memberId)!.sharePct !== s.pct);
        if (moved.length > 0) {
          await tx.groupEvent.createMany({
            data: moved.map((s) => ({
              projectId: project.id,
              workId: project.workId,
              actorId: accountId,
              subjectId: before.get(s.memberId)!.accountId,
              kind: 'share_changed' as const,
              before: { sharePct: before.get(s.memberId)!.sharePct },
              after: { sharePct: s.pct },
            })),
          });
        }
      });
    } catch (e) {
      // Belt and braces: any row that still vanished under the transaction stays a French 400.
      if ((e as { code?: string }).code === 'P2025') throw new BadRequestException('Membre introuvable');
      throw e;
    }
    return this.refresh(project, accountId);
  }

  /**
   * Every accountId with leadership (leader OR co-leader) on a project.
   *
   * MC-3 Mode B seam — a `join` collab proposal is **established only when every one of these accounts
   * accepts** (unanimity); a single decline closes the proposal. CS-10 ships the seam only; the join
   * flow itself lands with the MC-3 Mode B follow-up.
   */
  async getGroupLeaders(projectId: string): Promise<string[]> {
    const project = (await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      include: GROUP_INCLUDE,
    })) as unknown as GroupProject | null;
    if (!project) return [];
    return (project.work?.creators ?? [])
      .filter((c) => c.groupRole === 'leader' || c.groupRole === 'coleader')
      .map((c) => c.accountId);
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
    return toResponse(fresh ?? project, accountId, await this.loadActivity(project.id, project.workId));
  }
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
function toActivityItem(e: GroupEventRow): GroupActivityItem {
  const before = (e.before ?? {}) as { sharePct?: number };
  const after = (e.after ?? {}) as { role?: string; permissions?: GroupPermission[]; groupRole?: GroupRole; sharePct?: number; version?: number };
  // CS-11: new terms concern the whole group, never one target.
  const own = e.subjectId === e.actorId || e.kind === 'rights_changed';
  return {
    kind: e.kind as GroupEventKind,
    at: e.createdAt.toISOString(),
    actorName: e.actor?.displayName ?? 'Quelqu’un',
    targetName: own ? null : (e.subject?.displayName ?? 'Quelqu’un'),
    creatorRole: after.role ?? null,
    ...(after.permissions !== undefined && { permissions: after.permissions }),
    ...(after.groupRole !== undefined && { groupRole: after.groupRole }),
    ...(e.kind === 'share_changed' && { share: { from: before.sharePct ?? 0, to: after.sharePct ?? 0 } }),
    // CS-11: the agreement version written or accepted, and for new terms what moved.
    ...((e.kind === 'rights_changed' || e.kind === 'rights_consented') && { rightsVersion: after.version }),
    ...(e.kind === 'rights_changed' && { rightsChange: rightsChangeOf(e.before, e.after) }),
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

function toResponse(project: GroupProject, accountId: string, activity: GroupActivityItem[]): GroupMembersResponse {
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
    proposals: [],
    viewer: {
      memberId: self?.id ?? null,
      groupRole: (self?.groupRole as GroupRole | undefined) ?? null,
      canManage: canManageProject(project as never, accountId),
      isLeader: isOwner || self?.groupRole === 'leader',
    },
    splitTotal: members.reduce((sum, m) => sum + m.sharePct, 0),
  };
}
