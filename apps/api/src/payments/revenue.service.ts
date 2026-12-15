import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  REVENUE_WINDOW_DAYS,
  nextPayoutDate,
  type RevenueActivityItem,
  type RevenueActivityResponse,
  type RevenueActivityType,
  type RevenueByTier,
  type RevenueOverview,
  type RevenueProjectRow,
  type RevenueProjectState,
  type RevenueProjectsResponse,
  type RevenueTrend,
  type SupportScope,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';
import { SubscribersService } from './subscribers.service';
import { isRecurring } from './entitlement';
import { monthStart } from './donations.service';

const DAY_MS = 24 * 3600 * 1000;
const PAGE = 20;
/** « Activité récente » looks this far back: both feeds range-scan their (scope, scopeId, date) index. */
const ACTIVITY_DAYS = 90;

const windowStart = () => new Date(Date.now() - REVENUE_WINDOW_DAYS * DAY_MS);
const addMonths = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const ym = (d: Date) => d.toISOString().slice(0, 7);
const pct1 = (x: number) => Math.round(x * 1000) / 10;

/**
 * My percentage in the split version RECORDED ON the earning (`rs`, joined on `e."splitId"`): 0 when that
 * version does not name me. Never the live split (CLAUDE.md « attributed when EARNED »).
 */
const myPct = (me: string) =>
  Prisma.sql`CROSS JOIN LATERAL (SELECT COALESCE((SELECT (x->>'pct')::numeric FROM jsonb_array_elements(rs.shares) x WHERE x->>'accountId' = ${me} LIMIT 1), 0) AS pct) my`;

/** Rows `alias` of my scopes: the projects given, and my own page. */
const ofScopes = (alias: string, me: string, workIds: string[]) => {
  const a = Prisma.raw(alias);
  return Prisma.sql`((${a}.scope = 'project' AND ${a}."scopeId" = ANY(${workIds}::uuid[])) OR (${a}.scope = 'profile' AND ${a}."scopeId" = ${me}::uuid))`;
};

interface Memberships {
  /** Every project I hold or held a credit on (a removed member keeps its credit: CS-10). */
  projects: { workId: string; role: string; state: RevenueProjectState }[];
  /** Every project, for MY share: what I earned while a member, or before the project went, stays mine. */
  all: string[];
  /** The live projects I am a member of now: the project's own figures. */
  current: string[];
}

/** One scope's money over the window (and since the 1st, for « Ce mois-ci »), my share under each recorded version. */
interface ScopeMoney {
  scope: SupportScope;
  scopeId: string;
  gross: number;
  mine: number;
  subs: number;
  dons: number;
}

interface ActivityRow {
  id: string;
  at: Date;
  type: RevenueActivityType;
  amount: number;
  scope: SupportScope;
  scopeId: string;
  actorId: string;
  tierName: string | null;
}

/**
 * MR-5 « Revenus » › « Aperçu »: a read-side over the earnings ledger, the viewer's own figures only. A
 * project counts while I am a member of it (its gross, subscribers, tiers, activity); MY share counts every
 * earning whose recorded split version names me, so a member who left keeps what it earned while a member,
 * and nobody sees another member's share. Aggregated in SQL; the lists are paginated.
 */
@Injectable()
export class RevenueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscribers: SubscribersService,
    private readonly blocks: BlocksService,
  ) {}

  /** GET /revenue/overview */
  async overview(me: string): Promise<RevenueOverview> {
    const m = await this.memberships(me);
    const win = windowStart();
    const scopes = currentScopes(me, m);
    const [money, count, started, stopped] = await Promise.all([
      this.scopeMoney(me, m),
      this.prisma.subscription.count({ where: { OR: scopes, ...isRecurring() } }),
      this.prisma.subscription.count({ where: { OR: scopes, startedAt: { gte: win } } }),
      this.prisma.subscription.count({ where: { OR: scopes, cancelledAt: { gte: win } } }),
    ]);
    const live = new Set(m.current);
    const [subs, dons] = [Math.round(sum(money, (r) => r.subs)), Math.round(sum(money, (r) => r.dons))];
    return {
      // The same cents as the projects table's Total (each scope rounded once, then summed).
      myMonthlyCents: sum(money, (r) => Math.round(r.mine)),
      thisMonth: { totalCents: subs + dons, subscriptionsCents: subs, donationsCents: dons },
      subscribers: { count, delta: started - stopped },
      grossCents: sum(money, (r) => (r.scope === 'profile' || live.has(r.scopeId) ? Math.round(r.gross) : 0)),
      projectCount: m.current.length,
      nextPayoutDate: nextPayoutDate(), // MR-6: the automatic payout, the 1st of each month
    };
  }

  /**
   * GET /revenue/projects — my current projects (with their figures), the ones I left or whose project is
   * gone that still brought me something over the window (my share only), and my own page when it earned or
   * holds subscribers.
   * ponytail: computed over all my memberships (a few dozen at most) and sliced by offset; keyset in SQL if
   * an account ever holds hundreds.
   */
  async projects(me: string, q: { cursor?: string }, pageSize = PAGE): Promise<RevenueProjectsResponse> {
    const m = await this.memberships(me);
    const [money, subs, latest, works] = await Promise.all([
      this.scopeMoney(me, m),
      this.prisma.subscription.groupBy({ by: ['scope', 'scopeId'], where: { OR: currentScopes(me, m), ...isRecurring() }, _count: { _all: true } }),
      // The share I hold now, for a project that earned nothing over the window: the latest RECORDED version.
      this.prisma.$queryRaw<{ scopeId: string; pct: number }[]>`
        SELECT DISTINCT ON (rs."scopeId") rs."scopeId", my.pct::float8 AS pct
        FROM "RevenueSplit" rs
        ${myPct(me)}
        WHERE rs.scope = 'project' AND rs."scopeId" = ANY(${m.current}::uuid[])
        ORDER BY rs."scopeId", rs.version DESC`,
      this.prisma.work.findMany({ where: { id: { in: m.all } }, select: { id: true, title: true, slug: true } }),
    ]);
    const key = (scope: string, id: string) => `${scope}:${id}`;
    const moneyOf = new Map(money.map((r) => [key(r.scope, r.scopeId), r]));
    const subsOf = new Map(subs.map((r) => [key(r.scope, r.scopeId), r._count._all]));
    const latestOf = new Map(latest.map((r) => [r.scopeId, r.pct]));
    const workOf = new Map(works.map((w) => [w.id, w]));

    const row = (scope: SupportScope, scopeId: string, role: string | null, state: RevenueProjectState): RevenueProjectRow => {
      const mo = moneyOf.get(key(scope, scopeId));
      const gross = mo?.gross ?? 0;
      const mine = mo?.mine ?? 0;
      const work = scope === 'project' ? workOf.get(scopeId) : undefined;
      const live = state === 'current';
      return {
        scope,
        scopeId,
        title: work?.title ?? null,
        slug: work?.slug ?? null,
        role,
        state,
        subscriberCount: live ? (subsOf.get(key(scope, scopeId)) ?? 0) : null,
        grossMonthlyCents: live ? Math.round(gross) : null,
        mySharePct: !live ? null : gross > 0 ? pct1(mine / gross) : scope === 'profile' ? 100 : (latestOf.get(scopeId) ?? null),
        myMonthlyCents: Math.round(mine),
      };
    };
    const byGross = (a: RevenueProjectRow, b: RevenueProjectRow) =>
      (b.grossMonthlyCents ?? 0) - (a.grossMonthlyCents ?? 0) || (a.title ?? '').localeCompare(b.title ?? '', 'fr');
    const current = m.projects.filter((p) => p.state === 'current').map((p) => row('project', p.workId, p.role, p.state));
    const ended = m.projects
      .filter((p) => p.state !== 'current')
      .map((p) => row('project', p.workId, p.role, p.state))
      .filter((r) => r.myMonthlyCents > 0);
    const page = row('profile', me, null, 'current');
    const rows = [
      ...current.sort(byGross),
      ...ended.sort((a, b) => b.myMonthlyCents - a.myMonthlyCents),
      ...((page.grossMonthlyCents ?? 0) > 0 || (page.subscriberCount ?? 0) > 0 ? [page] : []),
    ];

    const offset = Number(q.cursor ?? 0);
    const shown = rows.filter((r) => r.state === 'current');
    return {
      items: rows.slice(offset, offset + pageSize),
      totals: {
        subscriberCount: sum(shown, (r) => r.subscriberCount ?? 0),
        grossMonthlyCents: sum(shown, (r) => r.grossMonthlyCents ?? 0),
        // Every row's cents as shown, summed (a scope with no row rounds to 0 cents of mine).
        myMonthlyCents: sum(money, (r) => Math.round(r.mine)),
      },
      nextCursor: offset + pageSize < rows.length ? String(offset + pageSize) : null,
    };
  }

  /** GET /revenue/trend — my share per calendar month (UTC), the running month last, and the change over a year. */
  async trend(me: string, months: number): Promise<RevenueTrend> {
    const m = await this.memberships(me);
    const start = monthStart();
    const rows = await this.prisma.$queryRaw<{ month: string; mine: number }[]>`
      SELECT to_char(date_trunc('month', e."earnedAt"), 'YYYY-MM') AS month, SUM(e."amountCents" * my.pct)::float8 / 100 AS mine
      FROM "Earning" e
      JOIN "RevenueSplit" rs ON rs.id = e."splitId"
      ${myPct(me)}
      WHERE ${ofScopes('e', me, m.all)} AND e."earnedAt" >= ${addMonths(start, -Math.max(months - 1, 13))}
      GROUP BY 1`;
    const by = new Map(rows.map((r) => [r.month, r.mine]));
    const at = (back: number) => by.get(ym(addMonths(start, -back))) ?? 0;
    // The last complete month against the same month a year earlier.
    const [last, base] = [at(1), at(13)];
    return {
      months: Array.from({ length: months }, (_, i) => {
        const back = months - 1 - i;
        return { month: ym(addMonths(start, -back)), myCents: Math.round(at(back)) };
      }),
      yearOverYearPct: base > 0 ? pct1((last - base) / base) : null,
    };
  }

  /**
   * GET /revenue/by-tier — the one of my CURRENT projects (or my page) that earned most over the window, a
   * project first on a tie; nothing earned: my first project, else my page. Never a project I left.
   */
  async byTier(me: string): Promise<RevenueByTier> {
    const m = await this.memberships(me);
    const win = windowStart();
    const [top] = await this.prisma.$queryRaw<{ scope: SupportScope; scopeId: string }[]>`
      SELECT e.scope, e."scopeId" FROM "Earning" e
      WHERE ${ofScopes('e', me, m.current)} AND e."earnedAt" >= ${win}
      GROUP BY e.scope, e."scopeId"
      ORDER BY SUM(e."amountCents") DESC, (e.scope = 'profile'), e."scopeId"
      LIMIT 1`;
    const target: { scope: SupportScope; scopeId: string } =
      top ?? (m.current.length ? { scope: 'project', scopeId: m.current[0] } : { scope: 'profile', scopeId: me });
    const [metrics, revenue, work] = await Promise.all([
      this.subscribers.tierMetrics(target.scope, target.scopeId),
      this.prisma.earning.groupBy({
        by: ['tierId'],
        where: { scope: target.scope, scopeId: target.scopeId, kind: 'subscription', earnedAt: { gte: win } },
        _sum: { amountCents: true },
      }),
      target.scope === 'project' ? this.prisma.work.findUnique({ where: { id: target.scopeId }, select: { title: true } }) : null,
    ]);
    const earned = new Map(revenue.map((r) => [r.tierId, r._sum.amountCents ?? 0]));
    return {
      ...target,
      title: work?.title ?? null,
      total: metrics.total,
      tiers: metrics.tiers.map((t) => ({ id: t.id, name: t.name, priceCents: t.priceCents, subscriberCount: t.count, revenueCents: earned.get(t.id) ?? 0 })),
      retentionRate: metrics.retentionRate,
      churnRate: metrics.churnRate,
    };
  }

  /**
   * GET /revenue/activity — new subscriptions, upgrades, donations, cancellations and (MR-7) refunds on my CURRENT projects
   * and page, newest first (keyset on time + id). The supporters' identities are the owner's (like « Dons »
   * and the roster): a project I do not own shows the events without them.
   */
  async activity(me: string, q: { cursor?: string }, pageSize = PAGE): Promise<RevenueActivityResponse> {
    const m = await this.memberships(me);
    const [cursorAt, cursorId] = q.cursor ? q.cursor.split('~') : [];
    const cursorDate = new Date(cursorAt);
    // The DTO checks the shape; a shaped string can still name no date (month 13).
    if (q.cursor && Number.isNaN(cursorDate.getTime())) throw new BadRequestException('Curseur de pagination invalide.');
    const before = (at: string, id: string) => (q.cursor ? Prisma.sql`AND (${Prisma.raw(at)}, ${Prisma.raw(id)}) < (${cursorDate}, ${cursorId}::uuid)` : Prisma.empty);
    const since = new Date(Date.now() - ACTIVITY_DAYS * DAY_MS);
    const n = pageSize + 1;
    const rows = await this.prisma.$queryRaw<ActivityRow[]>`
      SELECT * FROM (
        (SELECT e.id, e."earnedAt" AS at,
           CASE WHEN e.reason = 'refund' THEN 'refund' WHEN e.kind = 'donation' THEN 'donation' WHEN e.reason = 'upgrade' THEN 'tier_upgrade' ELSE 'new_sub' END AS type,
           abs(e."amountCents") AS amount, e.scope, e."scopeId", COALESCE(d."donorId", s."supporterId") AS "actorId", t.name AS "tierName"
         FROM "Earning" e
         LEFT JOIN "Donation" d ON d.id = e."donationId"
         LEFT JOIN "Subscription" s ON s.id = e."subscriptionId"
         LEFT JOIN "SupportTier" t ON t.id = e."tierId"
         -- MR-7: a reversal entry (refund, dispute) is never a new gift; a refund is an activity of its own.
         WHERE ${ofScopes('e', me, m.current)} AND e."earnedAt" >= ${since}
           AND ((e."reversesId" IS NULL AND (e.kind = 'donation' OR e.reason IN ('first', 'upgrade'))) OR e.reason = 'refund') ${before('e."earnedAt"', 'e.id')}
         ORDER BY e."earnedAt" DESC, e.id DESC LIMIT ${n})
        UNION ALL
        -- A cancellation names the row's tier: the one in force when it stopped renewing (no renewal follows a
        -- cancel; only a confirmation-pending upgrade paid after it could move it, to the tier then paid for).
        (SELECT s.id, s."cancelledAt", 'cancellation', t."priceCents", s.scope, s."scopeId", s."supporterId", t.name
         FROM "Subscription" s
         JOIN "SupportTier" t ON t.id = s."tierId"
         WHERE ${ofScopes('s', me, m.current)} AND s."cancelledAt" >= ${since} ${before('s."cancelledAt"', 's.id')}
         ORDER BY s."cancelledAt" DESC, s.id DESC LIMIT ${n})
      ) a
      ORDER BY a.at DESC, a.id DESC
      LIMIT ${n}`;
    const page = rows.slice(0, pageSize);

    const [owned, actors, works, hidden] = await Promise.all([
      this.prisma.work.findMany({ where: { id: { in: m.current }, project: { ownerId: me } }, select: { id: true } }),
      this.prisma.account.findMany({
        where: { id: { in: [...new Set(page.map((r) => r.actorId))] } },
        select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true },
      }),
      this.prisma.work.findMany({ where: { id: { in: m.current } }, select: { id: true, title: true } }),
      this.blocks.hiddenAuthorIds(me),
    ]);
    const ownedIds = new Set([me, ...owned.map((w) => w.id)]);
    const actorOf = new Map(actors.map((a) => [a.id, a]));
    const titleOf = new Map(works.map((w) => [w.id, w.title]));
    const last = page[page.length - 1];
    return {
      items: page.map((r): RevenueActivityItem => {
        const a = actorOf.get(r.actorId);
        const shown = a && !a.deletedAt && !hidden.has(a.id) && ownedIds.has(r.scopeId);
        return {
          id: r.id,
          type: r.type,
          actor: shown ? { id: a.id, displayName: a.displayName, slug: a.profileSlug, avatar: a.avatar } : null,
          amountCents: r.amount,
          tierName: r.tierName,
          scope: r.scope,
          scopeId: r.scopeId,
          scopeTitle: r.scope === 'project' ? (titleOf.get(r.scopeId) ?? null) : null,
          createdAt: r.at.toISOString(),
        };
      }),
      nextCursor: rows.length > pageSize ? `${last.at.toISOString()}~${last.id}` : null,
    };
  }

  /**
   * My credits, current and past (WorkCreator is retired, never deleted). A work whose project was deleted
   * (CS-16 grace) or purged (the work and its credits stay, the project row goes) is no live project.
   */
  private async memberships(me: string): Promise<Memberships> {
    const rows = await this.prisma.workCreator.findMany({
      where: { accountId: me },
      select: { workId: true, role: true, retiredAt: true, work: { select: { project: { select: { deletedAt: true } } } } },
      orderBy: { workId: 'asc' },
    });
    const projects = rows.map((r) => ({
      workId: r.workId,
      role: r.role,
      state: (r.retiredAt ? 'left' : !r.work.project || r.work.project.deletedAt ? 'deleted' : 'current') as RevenueProjectState,
    }));
    return { projects, all: projects.map((p) => p.workId), current: projects.filter((p) => p.state === 'current').map((p) => p.workId) };
  }

  /** Per scope I hold or held a share in: gross and my share over the window, and my share since the 1st by kind. */
  private scopeMoney(me: string, m: Memberships): Promise<ScopeMoney[]> {
    const win = windowStart();
    const month = monthStart();
    return this.prisma.$queryRaw<ScopeMoney[]>`
      SELECT e.scope, e."scopeId",
        COALESCE(SUM(e."amountCents") FILTER (WHERE e."earnedAt" >= ${win}), 0)::float8 AS gross,
        COALESCE(SUM(e."amountCents" * my.pct) FILTER (WHERE e."earnedAt" >= ${win}), 0)::float8 / 100 AS mine,
        COALESCE(SUM(e."amountCents" * my.pct) FILTER (WHERE e."earnedAt" >= ${month} AND e.kind = 'subscription'), 0)::float8 / 100 AS subs,
        COALESCE(SUM(e."amountCents" * my.pct) FILTER (WHERE e."earnedAt" >= ${month} AND e.kind = 'donation'), 0)::float8 / 100 AS dons
      FROM "Earning" e
      JOIN "RevenueSplit" rs ON rs.id = e."splitId"
      ${myPct(me)}
      WHERE ${ofScopes('e', me, m.all)} AND e."earnedAt" >= ${win < month ? win : month}
      GROUP BY e.scope, e."scopeId"`;
  }
}

const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);

/** My current projects and my page, as Prisma scope filters. */
function currentScopes(me: string, m: Memberships): Prisma.SubscriptionWhereInput[] {
  return [{ scope: 'profile', scopeId: me }, ...m.current.map((id) => ({ scope: 'project', scopeId: id }))];
}
