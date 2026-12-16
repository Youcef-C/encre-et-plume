import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AccountSearchResponse, AccountSummary, UserRole, AccountPreferences, ReachableUser, ThemePreference, DmPolicy, UpdatePreferencesRequest, MediaVariants, BirthdateResponse, AdminUsersResponse, AdminUserRow, AdminUserStatus, AdminUserDetail } from '@encre-et-plume/shared';
import { ACCOUNT_SEARCH_MAX, ADMIN_USER_STATUSES, USER_ROLES, deriveIsAdult, DM_POLICIES, DM_POLICY_DEFAULT } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';
import { ConnectionsService } from '../connections/connections.service';
import { BlocksService } from '../blocks/blocks.service';
import { Prisma, type Account } from '@prisma/client';
import { activeSanction } from './sanction';
import { pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { OPEN_REPORT_STATUSES, receivedReportsWhere } from '../reports/received-reports';

const SEARCH_QUERY_MAX = 100; // bound the input at the trust boundary

export type UserSort = 'name' | 'email' | 'role' | 'createdAt';
export type UserFilter = 'role' | 'status' | 'emailVerified' | 'publisherVerified' | 'createdFrom' | 'createdTo';
export const USERS_LIST_SPEC: AdminListSpec<UserSort, UserFilter> = {
  sorts: ['name', 'email', 'role', 'createdAt'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['role', 'status', 'emailVerified', 'publisherVerified', 'createdFrom', 'createdTo'],
};
export type UsersQuery = AdminListQuery<UserSort, UserFilter>;
const SORT_FIELD: Record<UserSort, 'displayName' | 'email' | 'role' | 'createdAt'> = { name: 'displayName', email: 'email', role: 'role', createdAt: 'createdAt' };

const bad = (m: string): never => {
  throw new BadRequestException(m);
};
function oneOf<T extends string>(vals: string[] | undefined, allowed: readonly T[], k: string): T[] | undefined {
  if (!vals) return undefined;
  if (vals.some((v) => !(allowed as readonly string[]).includes(v))) bad(`Valeur invalide : ${k}`);
  return vals as T[];
}
function yesNo(vals: string[] | undefined, k: string): boolean | undefined {
  if (!vals) return undefined;
  if (vals.length !== 1 || (vals[0] !== 'yes' && vals[0] !== 'no')) bad(`Valeur invalide : ${k}`);
  return vals[0] === 'yes';
}
function ymd(vals: string[] | undefined, k: string): string | undefined {
  if (!vals) return undefined;
  const v = vals[0] ?? '';
  const d = new Date(`${v}T00:00:00Z`);
  // Out-of-range parts give an Invalid Date; 2026-02-30 rolls over, so it must round-trip to the same day.
  if (vals.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) bad(`Valeur invalide : ${k}`);
  return v;
}
/** The instant a Paris calendar day starts (Paris midnight is never inside a DST gap). */
function parisDayStart(day: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  const hour = (d: Date) => parseInt(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(d), 10);
  const summer = new Date(utc.getTime() - 2 * 3600_000);
  return hour(summer) === 0 ? summer : new Date(utc.getTime() - 3600_000);
}
const nextDay = (day: string): string => new Date(new Date(`${day}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const SEARCH_CANDIDATE_WINDOW = 60; // DB window before the in-memory reachability filter caps at ACCOUNT_SEARCH_MAX

type SearchRow = { id: string; displayName: string; avatar: string | null; profileSlug: string; preferences: unknown };

const VALID_THEMES: readonly ThemePreference[] = ['light', 'dark', 'system'];

// ponytail: duplicated in auth.service.ts / onboarding.service.ts — a small coercion is cheaper than a shared util that ties auth↔accounts↔onboarding
function readPreferences(raw: unknown): AccountPreferences {
  const obj = raw as Record<string, unknown> | null | undefined;
  const theme = obj?.['theme'];
  const dmPolicy = obj?.['dmPolicy'];
  return {
    theme: VALID_THEMES.includes(theme as ThemePreference) ? (theme as ThemePreference) : 'system',
    dmPolicy: DM_POLICIES.includes(dmPolicy as DmPolicy) ? (dmPolicy as DmPolicy) : DM_POLICY_DEFAULT,
  };
}

function toSummary(account: Account): AccountSummary {
  return {
    id: account.id,
    displayName: account.displayName,
    email: account.email,
    role: account.role as UserRole,
    verified: account.verified,
    slug: account.profileSlug,
    avatar: account.avatar,
    createdAt: account.createdAt.toISOString(),
    preferences: readPreferences(account.preferences),
    emailVerified: account.emailVerifiedAt !== null, // F-11
    needsCguReconsent: false, // F-13: accounts endpoints don't compute the live flag; /auth/me does
    onboarded: false, // F-17: ponytail: hardcoded like needsCguReconsent; accounts endpoints don't need live onboarding state
    isAdult: deriveIsAdult(account.birthdate), // DR-10
  };
}

/** AD-13: the console status filter, derived from the sanction rows (a ban also keeps the Account.bannedAt flag). */
function statusWhere(status: AdminUserStatus): Prisma.AccountWhereInput {
  if (status === 'banned') return { bannedAt: { not: null } };
  if (status === 'suspended') return { bannedAt: null, sanctions: { some: { type: 'suspension', ...activeSanction() } } };
  if (status === 'warned') return { bannedAt: null, sanctions: { some: { type: 'warning', liftedAt: null, acknowledgedAt: null } } };
  return { bannedAt: null, sanctions: { none: { OR: [{ type: 'suspension', ...activeSanction() }, { type: 'warning', liftedAt: null, acknowledgedAt: null }] } } };
}
function userStatus(a: { bannedAt: Date | null; sanctions: { type: string }[] }): AdminUserStatus {
  if (a.bannedAt) return 'banned';
  if (a.sanctions.some((x) => x.type === 'suspension')) return 'suspended';
  return a.sanctions.some((x) => x.type === 'warning') ? 'warned' : 'active';
}

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly connections: ConnectionsService,
    private readonly blocks: BlocksService,
  ) {}

  /**
   * MC-13 reachable-user search (backs the group pickers, the collab-invite picker and the widget's
   * "Contacts" tab). Accounts whose displayName matches `q` (case-insensitive contains), RESTRICTED to
   * users the caller may reach: their contacts (MC-8) OR users whose dmPolicy ∈ {anyone, requests}
   * (F-19) — contacts-only non-contacts are dropped. Excludes the caller and any blocked pair (MC-10).
   * Capped at ACCOUNT_SEARCH_MAX. Deliberately NOT /partners (creator-only, excludes readers).
   *
   * Contacts-DM follow-up (2026-07-26): contacts come FIRST and carry `isContact: true`, and an EMPTY
   * `q` returns the caller's contacts instead of nothing — that idle state is what replaced the
   * "Contacts" dropdown in the pickers, so a contact stays one click away.
   * ponytail: in-memory policy filter over a 60-row window; move dmPolicy to a queryable column if
   * search volume demands.
   */
  async search(callerId: string, rawQ: string): Promise<AccountSearchResponse> {
    const q = (rawQ ?? '').trim().slice(0, SEARCH_QUERY_MAX);
    const [contacts, blocked] = await Promise.all([
      this.connections.connectedIds(callerId),
      this.blocks.blockedPairIds(callerId),
    ]);

    // Idle state: list the contacts themselves (always reachable — no dmPolicy filter needed).
    if (q.length === 0) {
      const ids = [...contacts].filter((id) => id !== callerId && !blocked.has(id));
      if (ids.length === 0) return { items: [] };
      const rows = await this.searchCandidates({ deletedAt: null, id: { in: ids } });
      return {
        items: rows.slice(0, ACCOUNT_SEARCH_MAX).map((c) => this.toReachable(c, true)),
      };
    }

    const candidates = await this.searchCandidates({
      deletedAt: null,
      id: { not: callerId },
      displayName: { contains: q, mode: 'insensitive' },
    });

    // Two buckets keep the alphabetical order inside each while ranking contacts first.
    const contactHits: ReachableUser[] = [];
    const others: ReachableUser[] = [];
    for (const c of candidates) {
      if (blocked.has(c.id)) continue;
      const isContact = contacts.has(c.id);
      if (!isContact && readPreferences(c.preferences).dmPolicy === 'contacts') continue;
      (isContact ? contactHits : others).push(this.toReachable(c, isContact));
    }
    return { items: [...contactHits, ...others].slice(0, ACCOUNT_SEARCH_MAX) };
  }

  private searchCandidates(where: Record<string, unknown>): Promise<SearchRow[]> {
    return this.prisma.account.findMany({
      where,
      select: { id: true, displayName: true, avatar: true, profileSlug: true, preferences: true },
      orderBy: { displayName: 'asc' },
      take: SEARCH_CANDIDATE_WINDOW,
    }) as unknown as Promise<SearchRow[]>;
  }

  private toReachable(c: SearchRow, isContact: boolean): ReachableUser {
    return { id: c.id, name: c.displayName, avatarUrl: c.avatar, slug: c.profileSlug, isContact };
  }

  /**
   * AD-1: change a role, audited. Never a no-op write; refuses to remove the last admin (the admin rows
   * are locked FOR UPDATE inside the transaction, so two concurrent demotions cannot both pass).
   * Row locks are transaction-scoped, so this is safe behind PgBouncer.
   */
  async updateRole(id: string, role: UserRole, actorId: string | null = null, reason?: string): Promise<AccountSummary> {
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.account.findUnique({ where: { id } });
      if (!target) throw new NotFoundException();
      if (target.role === role) return toSummary(target);

      if (target.role === 'admin') {
        const admins = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Account" WHERE role = 'admin' AND "deletedAt" IS NULL AND "bannedAt" IS NULL FOR UPDATE`;
        if (admins.length <= 1) throw new ConflictException('Impossible de retirer le dernier compte admin.');
      }

      const account = await tx.account.update({ where: { id }, data: { role } });
      await tx.roleChangeAudit.create({
        data: { userId: id, oldRole: target.role, newRole: role, changedBy: actorId, reason: reason ?? null },
      });
      return toSummary(account);
    });
  }

  /** AD-1: the where of the admin users list and export. Unknown filter values are a 400, never a silent no-op. */
  usersWhere(q: UsersQuery): Prisma.AccountWhereInput {
    const f = q.filters;
    const roles = oneOf(f.role, USER_ROLES, 'role');
    const statuses = oneOf(f.status, ADMIN_USER_STATUSES, 'status');
    const emailVerified = yesNo(f.emailVerified, 'emailVerified');
    const publisherVerified = yesNo(f.publisherVerified, 'publisherVerified');
    const from = ymd(f.createdFrom, 'createdFrom');
    const to = ymd(f.createdTo, 'createdTo');
    const search = (q.q ?? '').trim().slice(0, SEARCH_QUERY_MAX);
    const and: Prisma.AccountWhereInput[] = [];
    if (statuses) and.push({ OR: statuses.map(statusWhere) });
    if (search) {
      const c = { contains: search, mode: 'insensitive' as const };
      and.push({ OR: [{ displayName: c }, { email: c }, { profileSlug: c }] });
    }
    return {
      deletedAt: null,
      ...(roles ? { role: { in: roles } } : {}),
      ...(emailVerified === undefined ? {} : { emailVerifiedAt: emailVerified ? { not: null } : null }),
      ...(publisherVerified === undefined ? {} : { verified: publisherVerified }),
      ...(from || to ? { createdAt: { ...(from ? { gte: parisDayStart(from) } : {}), ...(to ? { lt: parisDayStart(nextDay(to)) } : {}) } } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
      ...(and.length ? { AND: and } : {}),
    };
  }

  async countUsers(q: UsersQuery): Promise<number> {
    return this.prisma.account.count({ where: this.usersWhere(q) });
  }

  /** AD-1: one slice of the filtered, sorted list, with the live counts of those rows only. */
  async usersRange(q: UsersQuery, skip: number, take: number): Promise<AdminUserRow[]> {
    const rows = await this.prisma.account.findMany({
      where: this.usersWhere(q),
      orderBy: [{ [SORT_FIELD[q.sort]]: q.dir }, { id: 'asc' }],
      skip,
      take,
      // One indexed lookup per page row set, no N+1: the active ban, the running suspension, the unacknowledged warnings (AD-13).
      include: { sanctions: { where: { OR: [{ type: 'ban', liftedAt: null }, { type: 'suspension', ...activeSanction() }, { type: 'warning', liftedAt: null, acknowledgedAt: null }] }, select: { type: true, reason: true, endsAt: true } } },
    });
    const counts = await this.countsFor(rows.map((a) => a.id));
    return rows.map((a) => ({
      id: a.id,
      displayName: a.displayName,
      email: a.email,
      role: a.role as UserRole,
      slug: a.profileSlug,
      avatarUrl: a.avatar,
      createdAt: a.createdAt.toISOString(),
      status: userStatus(a),
      emailVerified: a.emailVerifiedAt !== null,
      publisherVerified: a.verified,
      worksPublished: counts.get(a.id)?.worksPublished ?? 0,
      reportsOpen: counts.get(a.id)?.reportsOpen ?? 0,
      sanctionTypes: [...new Set(a.sanctions.map((x) => x.type))] as AdminUserRow['sanctionTypes'],
      banReason: a.bannedAt ? (a.sanctions.find((x) => x.type === 'ban')?.reason ?? null) : null,
      bannedAt: a.bannedAt?.toISOString() ?? null,
      suspendedUntil: a.sanctions.find((x) => x.type === 'suspension')?.endsAt?.toISOString() ?? null,
    }));
  }

  /** AD-1: paginated, sortable, filterable user list for the admin console. */
  async listUsers(q: UsersQuery): Promise<AdminUsersResponse> {
    const { skip, take } = pageArgs(q);
    const [items, total] = await Promise.all([this.usersRange(q, skip, take), this.countUsers(q)]);
    return { items, total, page: q.page, size: q.size };
  }

  /** AD-1: the user page: the table row plus the lists and counts behind its tabs (works and projects: 50 newest). */
  async userDetail(id: string): Promise<AdminUserDetail> {
    const [row] = await this.usersRange({ sort: 'createdAt', dir: 'desc', page: 1, size: 25, filters: {}, ids: [id] }, 0, 1);
    if (!row) throw new NotFoundException('Compte introuvable.');
    const [acc, active, works, projects, followers, reportsFiled, received, sanctions, nProjects] = await Promise.all([
      this.prisma.account.findUnique({ where: { id }, select: { emailVerifiedAt: true } }),
      this.prisma.sanction.findMany({
        where: { userId: id, OR: [{ type: 'ban', liftedAt: null }, { type: 'suspension', ...activeSanction() }, { type: 'warning', liftedAt: null, acknowledgedAt: null }] },
        orderBy: { startsAt: 'desc' },
        select: { id: true, type: true, reason: true, endsAt: true },
      }),
      this.prisma.workCreator.findMany({ where: { accountId: id, retiredAt: null }, orderBy: { work: { createdAt: 'desc' } }, take: 50, select: { work: { select: { id: true, title: true, slug: true, publishedAt: true } } } }),
      this.prisma.project.findMany({ where: { ownerId: id }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, title: true, slug: true } }),
      this.prisma.follow.count({ where: { creatorId: id } }),
      this.prisma.report.count({ where: { reporterId: id } }),
      receivedReportsWhere(this.prisma, id).then((where) => this.prisma.report.count({ where })),
      this.prisma.sanction.count({ where: { userId: id } }),
      this.prisma.project.count({ where: { ownerId: id } }),
    ]);
    return {
      ...row,
      emailVerifiedAt: acc?.emailVerifiedAt?.toISOString() ?? null,
      activeSanctions: active.map((s) => ({ id: s.id, type: s.type as AdminUserDetail['activeSanctions'][number]['type'], reason: s.reason, endsAt: s.endsAt?.toISOString() ?? null })),
      counts: { worksPublished: row.worksPublished, projects: nProjects, followers, reportsFiled, reportsReceived: received, sanctions },
      works: works.map(({ work: w }) => ({ id: w.id, title: w.title, slug: w.slug, publishedAt: w.publishedAt?.toISOString() ?? null })),
      projects,
    };
  }

  /**
   * AD-1: published works and open received reports for the given accounts, two queries whatever the
   * count. Must stay equal to `receivedReportsWhere` (reports/received-reports.ts), which the integration
   * spec admin-users-counts checks on the same rows.
   */
  async countsFor(ids: string[]): Promise<Map<string, { worksPublished: number; reportsOpen: number }>> {
    const out = new Map(ids.map((id) => [id, { worksPublished: 0, reportsOpen: 0 }]));
    if (!ids.length) return out;
    const open = Prisma.raw(OPEN_REPORT_STATUSES.map((x) => `'${x}'`).join(','));
    const [works, reports] = await Promise.all([
      this.prisma.workCreator.groupBy({ by: ['accountId'], where: { accountId: { in: ids }, retiredAt: null, work: { publishedAt: { not: null } } }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ id: string; n: number }[]>(Prisma.sql`
        SELECT t.owner AS id, count(*)::int AS n FROM (
          SELECT r."targetId" AS owner FROM "Report" r
            WHERE r.status IN (${open}) AND r."targetType" = 'profile' AND r."targetId" = ANY(${ids}::uuid[])
          UNION ALL SELECT c."authorId" FROM "Report" r JOIN "Comment" c ON c.id = r."targetId"
            WHERE r.status IN (${open}) AND r."targetType" = 'comment' AND c."authorId" = ANY(${ids}::uuid[])
          UNION ALL SELECT v."authorId" FROM "Report" r JOIN "Review" v ON v.id = r."targetId"
            WHERE r.status IN (${open}) AND r."targetType" = 'review' AND v."authorId" = ANY(${ids}::uuid[])
          UNION ALL SELECT m."senderId" FROM "Report" r JOIN "Message" m ON m.id = r."targetId"
            WHERE r.status IN (${open}) AND r."targetType" = 'message' AND m."senderId" = ANY(${ids}::uuid[])
          UNION ALL SELECT w."accountId" FROM "Report" r JOIN "WorkCreator" w ON w."workId" = r."targetId" AND w."retiredAt" IS NULL
            WHERE r.status IN (${open}) AND r."targetType" = 'work' AND w."accountId" = ANY(${ids}::uuid[])
          UNION ALL SELECT i."artistId" FROM "Report" r JOIN "Illustration" i ON i.id = r."targetId"
            WHERE r.status IN (${open}) AND r."targetType" = 'illustration' AND i."artistId" = ANY(${ids}::uuid[])
        ) t GROUP BY t.owner`),
    ]);
    for (const w of works) out.get(w.accountId)!.worksPublished = w._count._all;
    for (const r of reports) out.get(r.id)!.reportsOpen = r.n;
    return out;
  }

  /**
   * F-6 + F-19: merge the patch into the stored preferences JSON (never overwrite the whole column —
   * a theme-only body must not drop dmPolicy and vice-versa). At least one field is required.
   */
  async updatePreferences(accountId: string, patch: UpdatePreferencesRequest): Promise<AccountSummary> {
    if (patch.theme === undefined && patch.dmPolicy === undefined) {
      throw new BadRequestException('Requête invalide.');
    }
    const current = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { preferences: true },
    });
    if (!current) throw new NotFoundException();
    const merged = { ...((current.preferences as Record<string, unknown> | null) ?? {}), ...patch };
    const account = await this.prisma.account.update({
      where: { id: accountId },
      data: { preferences: merged },
    });
    return toSummary(account);
  }

  /** DR-10 BE-9: existing-account birthdate prompt — persists and returns the recomputed isAdult. */
  async setBirthdate(accountId: string, birthdate: string): Promise<AccountSummary> {
    const account = await this.prisma.account.update({
      where: { id: accountId },
      data: { birthdate: new Date(birthdate) },
    });
    return toSummary(account);
  }

  /**
   * Owner-only read of the caller's OWN raw birthdate, so the 18+ settings panel can prefill its
   * input — not a PII leak (DR-10's concern is birthdate in PUBLIC/other-user responses like
   * AccountSummary, which stays derived-only via isAdult). Never logged: the raw value only ever
   * flows into this response body, and `redaction.ts` already scrubs any `birthdate` key from logs.
   */
  async getBirthdate(accountId: string): Promise<BirthdateResponse> {
    const account = await this.prisma.account.findUnique({ where: { id: accountId }, select: { birthdate: true } });
    if (!account) throw new NotFoundException();
    return { birthdate: account.birthdate ? account.birthdate.toISOString().slice(0, 10) : null };
  }

  /**
   * B8: Set the account avatar to the ready public `variants.web` URL of a Media record.
   * The media must be owned by the caller, kind=avatar, and status=ready.
   * Stores the CDN URL in Account.avatar (existing URL column — long-term form uses mediaId).
   */
  async setAvatar(accountId: string, mediaId: string): Promise<AccountSummary> {
    const mediaResponse = await this.media.getForOwner(accountId, mediaId);
    // getForOwner already enforces ownership (throws ForbiddenException if not owner)

    if (mediaResponse.kind !== 'avatar') {
      throw new BadRequestException('Media kind must be "avatar"');
    }

    if (mediaResponse.status !== 'ready') {
      throw new ConflictException('Media is not ready yet');
    }

    const variants = mediaResponse.variants as MediaVariants | Record<string, never>;
    const avatarUrl = (variants as MediaVariants).web ?? null;

    const account = await this.prisma.account.update({
      where: { id: accountId },
      data: { avatar: avatarUrl },
    });

    // Cleanup prior avatar media (RGPD: no orphaned bytes); best-effort, don't block the response
    await this.media.deleteOwnerAvatarMedia(accountId, mediaId).catch(() => {});

    return toSummary(account);
  }

  /**
   * DELETE /accounts/me/avatar — clears avatar and deletes all owner avatar Media + S3 objects.
   * Order matters (ACID): null the column FIRST so a mid-crash never leaves Account.avatar
   * pointing at deleted S3 bytes; leftover media is swept by the orphan cleanup, a dangling
   * URL is not.
   */
  async deleteAvatar(accountId: string): Promise<AccountSummary> {
    const account = await this.prisma.account.update({
      where: { id: accountId },
      data: { avatar: null },
    });

    // Best-effort cleanup, like setAvatar — don't fail the request once the column is cleared.
    await this.media.deleteOwnerAvatarMedia(accountId).catch(() => {});

    return toSummary(account);
  }
}
