import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  addDays,
  AUDIENCE_RATING_18PLUS,
  TOP_RATED_MIN_REVIEWS,
  TREND_FIGURES,
  TREND_MIN_READS,
  TREND_SHARE_GENRES,
  type AcceleratingTitleDto,
  type CreatorRole,
  type FormatShareDto,
  type GenreShareDto,
  type NewTalentDto,
  type RisingGenreDto,
  type TalentRegionDto,
  type TopRatedWorkDto,
  type TrendDayDto,
  type TrendFigureDto,
  type TrendFigureKey,
  type TrendFormat,
  type TrendsResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { publicContentSql } from '../moderation/visibility';
import { rightsAllowSql } from '../projects/rights';
import { CREATOR_ACCOUNT_GATE, hasCredit, talentGate } from './talents.service';
import { trendsKey, type TrendsQuery } from './trends-query';

/** A key figure's real change in %, or null when the previous window holds under TREND_MIN_READS: on a base that small a
 *  percentage misleads (4 then 0 is −100 %, 6 then 12 is +100 %), so the tile states the previous value instead. */
export function changeOf(value: number, previous: number): number | null {
  return previous < TREND_MIN_READS ? null : Math.round(((value - previous) * 100) / previous);
}

/** Whole percentages that add up to exactly 100 (largest remainder, ties to the earlier entry); all zeros when nothing. */
export function sharesOf(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) return values.map(() => 0);
  const exact = values.map((v) => (v * 100) / total);
  const out = exact.map(Math.floor);
  const byRemainder = values.map((_, i) => i).sort((a, b) => exact[b]! - out[b]! - (exact[a]! - out[a]!) || a - b);
  for (const i of byRemainder.slice(0, 100 - out.reduce((a, b) => a + b, 0))) out[i]!++;
  return out;
}

const CACHE_TTL_S = 60;
/** A work the trends count (`k` = the Work alias): public, never 18+, not withdrawn from the editor space, with a live current creator. */
const COUNTED_WORK = Prisma.sql`${publicContentSql('k')} AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS} AND ${rightsAllowSql('k', 'espace_editeurs')}
  AND EXISTS (SELECT 1 FROM "WorkCreator" wc JOIN "Account" a ON a."id" = wc."accountId"
              WHERE wc."workId" = k."id" AND wc."retiredAt" IS NULL AND a."deletedAt" IS NULL)`;
/** Task 36 fix 2: a work the admin scope counts: public (published, not taken down), 18+ and opted-out ones included. */
const ADMIN_WORK = publicContentSql('k');
/** The works a query counts, its scope's gate and its filters (`k` = the Work alias). */
const countedWork = (q: TrendsQuery) => Prisma.sql`${q.scope === 'admin' ? ADMIN_WORK : COUNTED_WORK}${workFilter(q)}`;

/** Task 36: the « Genre » and « Format » filters on the Work aliased `k`, nothing when unset. Manga = Manga and One-shot,
 *  Histoire = Roman (an illustration collection is neither, so either format leaves it out). */
export function workFilter(q: Pick<TrendsQuery, 'genres' | 'format'>): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (q.genres.length) parts.push(Prisma.sql` AND k."genre" IN (${Prisma.join(q.genres)})`);
  if (q.format === 'histoire') parts.push(Prisma.sql` AND k."format" = 'Roman'`);
  if (q.format === 'manga') parts.push(Prisma.sql` AND k."format" NOT IN ('Roman', 'Illustration(s)')`);
  return parts.length ? Prisma.join(parts, '') : Prisma.empty;
}

/** The query's days as SQL bounds: the previous period starts at `prev`, this one at `start`, both end before `end`. */
interface Bounds {
  prev: string;
  start: string;
  end: string;
  days: number;
}
const boundsOf = (q: TrendsQuery): Bounds => ({ prev: q.period.prevFrom, start: q.period.from, end: addDays(q.period.to, 1), days: q.period.days });
/** `[from, to)` on a UTC `timestamp` (Prisma DateTime) or `date` column, the ends yyyy-mm-dd days. */
const between = (col: Prisma.Sql, from: string, to: string) => Prisma.sql`${col} >= ${from}::date AND ${col} < ${to}::date`;
/** recent / prior counts of rows whose `col` falls in this period / the one before (the caller bounds both). */
const counts = (col: Prisma.Sql, b: Bounds) =>
  Prisma.sql`(count(*) FILTER (WHERE ${col} >= ${b.start}::date))::int AS recent,
             (count(*) FILTER (WHERE ${col} < ${b.start}::date))::int AS prior`;

/**
 * PE-5. Reads the F-23 rollup (`DailyStat metric='reads', dim=<workId>`, finished UTC days only), no second
 * pipeline: reads over the period against the equal-length period before. Public content only (the shared
 * visibility fragment), never 18+, and only works that still have a live creator account. Aggregates, so
 * nothing here is per-reader. Task 34 adds the figures around the two lists, each one statement, same windows.
 * Task 36: any period of finished days (presets or from/to, `trendPeriod`), the « Genre » / « Format » filters on every
 * statement that has a work to filter, and the ranked lists' depth; the section methods are public for the admin exports.
 * Fix 2: `q.scope`: `publisher` keeps the rules above (and the radar's gates for talents); `admin` (the admin endpoints
 * only) counts every public work, 18+ and opted-out ones included, keeps deleted accounts out and only the admin's own
 * blocks for « Nouveaux talents ».
 *
 * ponytail: seven statements per request behind a 60 s Redis cache per viewer and query (`newTalents` follows the viewer's
 * blocks, so an entry is never shared between viewers); the full scans are the reviews by date, the `first` CTE of
 * `newTalents` over every credit and `regions` over every creator. Ceiling: when a miss shows in a slow-query log, cache
 * the viewer-free sections apart (shared between viewers) or index `Review.createdAt`.
 */
@Injectable()
export class TrendsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** One row per eligible work (filters applied) with reads in either period. */
  private series(q: TrendsQuery): Prisma.Sql {
    const b = boundsOf(q);
    return Prisma.sql`
      SELECT k."id", k."slug", k."title", k."genre", k."format", s.recent, s.prior
      FROM (
        SELECT ds."dim",
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" >= ${b.start}::date), 0))::int AS recent,
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" < ${b.start}::date), 0))::int AS prior
        FROM "DailyStat" ds
        WHERE ds."metric" = 'reads' AND ds."dim" <> '' AND ${between(Prisma.sql`ds."day"`, b.prev, b.end)}
        GROUP BY ds."dim"
      ) s
      JOIN "Work" k ON k."id"::text = s."dim"
      WHERE ${countedWork(q)}`;
  }

  /** 60 s, fail-open (RedisService treats an outage as a miss), keyed by the viewer and the normalised query. */
  async trends(q: TrendsQuery, viewerId: string): Promise<TrendsResponse> {
    const key = `trends:${viewerId}:${trendsKey(q)}`;
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as TrendsResponse;
    const value = await this.compute(q, viewerId);
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }

  /**
   * Task 36 fix: the admin « Genres les plus lus » and « Œuvres les plus lues » over the period, ranked on the same series
   * and gates (filters included) as every other « lectures » figure, so the page has one source for reads.
   */
  async mostRead(q: TrendsQuery, genres: number, works: number): Promise<{ genres: { genre: string; works: number; reads: number }[]; works: { id: string; slug: string; title: string; reads: number }[] }> {
    const rows = await this.prisma.$queryRaw<{ kind: 'genre' | 'work'; id: string | null; slug: string | null; label: string; works: number; reads: number }[]>(Prisma.sql`
      WITH e AS (${this.series(q)})
      (SELECT 'genre' AS kind, NULL::text AS id, NULL::text AS slug, genre AS label, (count(*) FILTER (WHERE recent > 0))::int AS works,
              sum(recent)::int AS reads
       FROM e GROUP BY genre HAVING sum(recent) > 0 ORDER BY 6 DESC, 4 LIMIT ${genres})
      UNION ALL
      (SELECT 'work', id::text, slug, title, 1, recent FROM e WHERE recent > 0 ORDER BY 6 DESC, 2 LIMIT ${works})`);
    // The UNION ALL has no outer ORDER BY: each list is re-sorted here.
    const of = (kind: 'genre' | 'work') => rows.filter((r) => r.kind === kind).sort((a, b) => b.reads - a.reads || a.label.localeCompare(b.label));
    return {
      genres: of('genre').map((r) => ({ genre: r.label, works: r.works, reads: r.reads })),
      works: of('work').map((r) => ({ id: r.id!, slug: r.slug!, title: r.label, reads: r.reads })),
    };
  }

  private async compute(q: TrendsQuery, viewerId: string): Promise<TrendsResponse> {
    const [lists, reads, figures, daily, newTalents, topRated, talentRegions] = await Promise.all([
      this.lists(q),
      this.readShares(q),
      this.figures(q),
      this.daily(q),
      this.newTalents(q, viewerId),
      this.topRated(q),
      this.regions(q),
    ]);
    const byFigure = new Map<TrendFigureKey, { recent: number; prior: number }>([['reads', reads.total], ...figures.map((f) => [f.key, f] as const)]);
    return {
      period: q.period,
      ...lists,
      keyFigures: TREND_FIGURES.map((key): TrendFigureDto => {
        const { recent, prior } = byFigure.get(key) ?? { recent: 0, prior: 0 };
        return { key, value: recent, previous: prior, change: changeOf(recent, prior) };
      }),
      dailyReads: daily,
      genreShares: reads.genres,
      newTalents,
      topRated,
      talentRegions,
      formats: reads.formats,
    };
  }

  async lists(q: TrendsQuery): Promise<Pick<TrendsResponse, 'risingGenres' | 'acceleratingTitles'>> {
    // The base is floored at the noise threshold: 1 read then 10 reads is not +900 %. `isNew` = nothing before the window.
    const growth = Prisma.sql`round((recent - prior) * 100.0 / GREATEST(prior, ${TREND_MIN_READS}))::int`;
    const rising = Prisma.sql`recent >= ${TREND_MIN_READS} AND recent > prior`;
    // One scan of the series feeds both lists (a CTE referenced twice is evaluated once).
    const rows = await this.prisma.$queryRaw<
      { kind: 'genre' | 'title'; id: string | null; slug: string | null; title: string | null; genre: string; reads: number; momentum: number; isnew: boolean }[]
    >(Prisma.sql`
      WITH e AS (${this.series(q)}),
      g AS (SELECT genre, sum(recent)::int AS recent, sum(prior)::int AS prior FROM e GROUP BY genre)
      (SELECT 'genre' AS kind, NULL::text AS id, NULL::text AS slug, NULL::text AS title, genre, recent AS reads,
              ${growth} AS momentum, (prior = 0) AS isnew
       FROM g WHERE ${rising} ORDER BY momentum DESC, reads DESC, genre LIMIT ${q.limit})
      UNION ALL
      (SELECT 'title', id::text, slug, title, genre, recent, ${growth}, (prior = 0)
       FROM e WHERE ${rising} ORDER BY 7 DESC, 6 DESC, 2 LIMIT ${q.limit})`);
    return {
      // The UNION ALL has no outer ORDER BY, so each list is re-sorted here: that order is the contract.
      risingGenres: rows.filter((r) => r.kind === 'genre').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || a.genre.localeCompare(b.genre)).map((r): RisingGenreDto => ({ genre: r.genre, momentum: r.momentum, reads: r.reads, isNew: r.isnew })),
      acceleratingTitles: rows.filter((r) => r.kind === 'title').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || (a.id! < b.id! ? -1 : 1)).map((r): AcceleratingTitleDto => ({
        workId: r.id!, slug: r.slug!, title: r.title!, genre: r.genre, acceleration: r.momentum, reads: r.reads, isNew: r.isnew,
      })),
    };
  }

  /** Reads over the window: the total (and the window before), by genre, by format. One scan of the series. */
  private async readShares(q: TrendsQuery): Promise<{ total: { recent: number; prior: number }; genres: GenreShareDto[]; formats: FormatShareDto[] }> {
    const rows = await this.prisma.$queryRaw<{ kind: 'total' | 'genre' | 'format'; label: string | null; recent: number; prior: number }[]>(Prisma.sql`
      WITH e AS (${this.series(q)})
      SELECT 'total' AS kind, NULL::text AS label, coalesce(sum(recent), 0)::int AS recent, coalesce(sum(prior), 0)::int AS prior FROM e
      UNION ALL
      SELECT 'genre', genre, sum(recent)::int, 0 FROM e GROUP BY genre HAVING sum(recent) > 0
      UNION ALL
      SELECT 'format', CASE WHEN format = 'Roman' THEN 'histoire' ELSE 'manga' END, sum(recent)::int, 0
      FROM e WHERE format <> 'Illustration(s)' GROUP BY 2 HAVING sum(recent) > 0`);
    const total = rows.find((r) => r.kind === 'total') ?? { recent: 0, prior: 0 };
    // Genres are a bounded vocabulary, so ranking and the « Autres » bucket happen here.
    const genres = rows.filter((r) => r.kind === 'genre').sort((a, b) => b.recent - a.recent || a.label!.localeCompare(b.label!));
    const top: { genre: string | null; reads: number }[] = genres.slice(0, TREND_SHARE_GENRES).map((g) => ({ genre: g.label, reads: g.recent }));
    const rest = genres.slice(TREND_SHARE_GENRES).reduce((n, g) => n + g.recent, 0);
    if (rest > 0) top.push({ genre: null, reads: rest });
    const genreShares = sharesOf(top.map((g) => g.reads));
    const format = (f: TrendFormat) => rows.find((r) => r.kind === 'format' && r.label === f)?.recent ?? 0;
    const both = [format('manga'), format('histoire')];
    const formatShares = sharesOf(both);
    return {
      total: { recent: total.recent, prior: total.prior },
      genres: top.map((g, i) => ({ ...g, share: genreShares[i]! })),
      formats: both[0]! + both[1]! ? (['manga', 'histoire'] as const).map((f, i) => ({ format: f, reads: both[i]!, share: formatShares[i]! })) : [],
    };
  }

  /** Works, chapters and reviews published (filters applied), creator accounts opened (no work to filter: the page says
   *  so): this period and the one before, one statement. */
  private figures(q: TrendsQuery): Promise<{ key: TrendFigureKey; recent: number; prior: number }[]> {
    const b = boundsOf(q);
    const counted = countedWork(q);
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT 'works' AS key, ${counts(Prisma.sql`k."publishedAt"`, b)}
      FROM "Work" k WHERE ${between(Prisma.sql`k."publishedAt"`, b.prev, b.end)} AND ${counted}
      UNION ALL
      SELECT 'chapters', ${counts(Prisma.sql`c."publishAt"`, b)}
      FROM "Chapter" c JOIN "Work" k ON k."id" = c."workId"
      WHERE c."status" = 'published' AND ${between(Prisma.sql`c."publishAt"`, b.prev, b.end)} AND ${counted}
      UNION ALL
      SELECT 'reviews', ${counts(Prisma.sql`r."createdAt"`, b)}
      FROM "Review" r JOIN "Work" k ON k."id" = r."workId" LEFT JOIN "Account" ra ON ra."id" = r."authorId"
      WHERE r."status" = 'visible' AND (r."authorId" IS NULL OR ra."deletedAt" IS NULL)
        AND ${between(Prisma.sql`r."createdAt"`, b.prev, b.end)} AND ${counted}
      UNION ALL
      SELECT 'creators', ${counts(Prisma.sql`a."createdAt"`, b)}
      FROM "Account" a JOIN "Profile" p ON p."accountId" = a."id"
      WHERE ${between(Prisma.sql`a."createdAt"`, b.prev, b.end)} AND ${CREATOR_ACCOUNT_GATE}`);
  }

  /** Reads per finished day over both periods (zero days included), paired day by day: day i and day i - days. */
  async daily(q: TrendsQuery): Promise<TrendDayDto[]> {
    const b = boundsOf(q);
    const rows = await this.prisma.$queryRaw<{ day: string; reads: number }[]>(Prisma.sql`
      SELECT to_char(g.day, 'YYYY-MM-DD') AS day, coalesce(r.reads, 0)::int AS reads
      FROM generate_series(${b.prev}::date::timestamp, (${b.end}::date - 1)::timestamp, interval '1 day') AS g(day)
      LEFT JOIN (
        SELECT ds."day", sum(ds."value") AS reads
        FROM "DailyStat" ds JOIN "Work" k ON k."id"::text = ds."dim"
        WHERE ds."metric" = 'reads' AND ds."dim" <> '' AND ${between(Prisma.sql`ds."day"`, b.prev, b.end)} AND ${countedWork(q)}
        GROUP BY ds."day"
      ) r ON r."day" = g.day::date
      ORDER BY g.day`);
    return rows.slice(b.days).map((r, i) => ({ day: r.day, reads: r.reads, previous: rows[i]!.reads }));
  }

  /**
   * Creators whose first published work (any credit, any work ever published) falls inside the period and whom the radar
   * would show this viewer (its whole `talentGate`: a counted credit, at least one follower, no block either way),
   * ranked by the follows they received inside the period. With a filter, only creators holding a counted credit on a
   * matching work. Admin scope (Task 36 fix 2): a live creator account with any credit on a public work, no follower
   * asked, and only the creators this admin has blocked or muted left out.
   */
  async newTalents(q: TrendsQuery, viewerId: string): Promise<NewTalentDto[]> {
    const b = boundsOf(q);
    const filter = workFilter(q);
    const rows = await this.prisma.$queryRaw<
      { id: string; slug: string; name: string; avatar: string | null; city: string | null; roles: string[]; gained: number }[]
    >(Prisma.sql`
      WITH first AS (
        SELECT wc."accountId" AS id, min(k."publishedAt") AS at
        FROM "WorkCreator" wc JOIN "Work" k ON k."id" = wc."workId"
        WHERE k."publishedAt" IS NOT NULL
        GROUP BY wc."accountId"
      )
      SELECT a."id", a."profileSlug" AS slug, a."displayName" AS name, a."avatar", p."city", p."creatorRoles" AS roles,
             (SELECT count(*) FROM "Follow" f WHERE f."creatorId" = a."id" AND ${between(Prisma.sql`f."createdAt"`, b.start, b.end)})::int AS gained,
             fi.at
      FROM first fi
      JOIN "Account" a ON a."id" = fi.id
      JOIN "Profile" p ON p."accountId" = a."id"
      WHERE ${between(Prisma.sql`fi.at`, b.start, b.end)} AND ${
        q.scope === 'admin'
          ? Prisma.sql`${CREATOR_ACCOUNT_GATE} AND ${hasCredit(filter, ADMIN_WORK)}
              AND NOT EXISTS (SELECT 1 FROM "UserBlock" b WHERE b."blockerId" = ${viewerId}::uuid AND b."blockedId" = a."id")`
          : Prisma.sql`${talentGate(viewerId)}${filter === Prisma.empty ? Prisma.empty : Prisma.sql` AND ${hasCredit(filter)}`}`
      }
      ORDER BY gained DESC, fi.at DESC, a."id"
      LIMIT ${q.limit}`);
    return rows.map((r) => ({
      creatorId: r.id,
      slug: r.slug,
      name: r.name,
      avatar: r.avatar,
      role: (r.roles.includes('dessinateur') ? 'dessinateur' : 'scenariste') as CreatorRole,
      city: r.city,
      followersGained: r.gained,
    }));
  }

  /** The work page's count and average (works.service): visible reviews whose author is absent or not deleted, posted in
   *  the period (Task 36: every section follows it). */
  topRated(q: TrendsQuery): Promise<TopRatedWorkDto[]> {
    const b = boundsOf(q);
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT k."id" AS "workId", k."slug", k."title", k."genre", count(*)::int AS reviews,
             ((avg(r."storyRating") + avg(r."artRating")) / 2)::float8 AS average
      FROM "Review" r JOIN "Work" k ON k."id" = r."workId" LEFT JOIN "Account" ra ON ra."id" = r."authorId"
      WHERE r."status" = 'visible' AND (r."authorId" IS NULL OR ra."deletedAt" IS NULL)
        AND ${between(Prisma.sql`r."createdAt"`, b.start, b.end)} AND ${countedWork(q)}
      GROUP BY k."id"
      HAVING count(*) >= ${TOP_RATED_MIN_REVIEWS}
      ORDER BY average DESC, reviews DESC, k."id"
      LIMIT ${q.limit}`);
  }

  /** Creators with a credit that counts (on a matching work when filtered), by French region (the radar's creator gates
   *  without its viewer part: a count, no person shown; no follower asked either, the brief counts creators with a
   *  published work). A stock, not a window: the period does not apply (the page says so). */
  regions(q: TrendsQuery): Promise<TalentRegionDto[]> {
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT p."region", count(*)::int AS creators
      FROM "Account" a JOIN "Profile" p ON p."accountId" = a."id"
      WHERE p."country" = 'FR' AND p."region" IS NOT NULL AND ${CREATOR_ACCOUNT_GATE}
        AND ${q.scope === 'admin' ? hasCredit(workFilter(q), ADMIN_WORK) : hasCredit(workFilter(q))}
      GROUP BY p."region"
      ORDER BY creators DESC, p."region"
      LIMIT ${q.limit}`);
  }
}
