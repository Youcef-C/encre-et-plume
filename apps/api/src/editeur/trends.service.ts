import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIENCE_RATING_18PLUS,
  CREATOR_ROLES,
  TOP_RATED_MIN_REVIEWS,
  TREND_FIGURES,
  TREND_MIN_READS,
  TREND_REGIONS_LIMIT,
  TREND_SHARE_GENRES,
  TREND_SHORT_LIMIT,
  TRENDS_LIMIT,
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
  type TrendWindow,
  type TrendsResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { publicContentSql } from '../moderation/visibility';
import { rightsAllowSql } from '../projects/rights';

/** The momentum rule (same as the SQL `growth` below), for one figure: the base floored at TREND_MIN_READS. */
export function changeOf(value: number, previous: number): { change: number; isNew: boolean } {
  return { change: Math.round(((value - previous) * 100) / Math.max(previous, TREND_MIN_READS)), isNew: previous === 0 && value > 0 };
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

/** The finished UTC day the windows end on (the F-23 rollup's days); `today` itself is never counted. */
const TODAY = Prisma.sql`(now() AT TIME ZONE 'utc')::date`;
/** A work the trends count (`k` = the Work alias): public, never 18+, not withdrawn from the editor space, with a live current creator. */
const COUNTED_WORK = Prisma.sql`${publicContentSql('k')} AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS} AND ${rightsAllowSql('k', 'espace_editeurs')}
  AND EXISTS (SELECT 1 FROM "WorkCreator" wc JOIN "Account" a ON a."id" = wc."accountId"
              WHERE wc."workId" = k."id" AND wc."retiredAt" IS NULL AND a."deletedAt" IS NULL)`;
// The talent radar's gates (talents.service.ts), restated here so this page stays out of the radar's file: a credit
// that counts is current, on a public non-18+ work not withdrawn from the editor space; a creator is a live
// `utilisateur` who declared a creator role (`a` / `p` = Account and Profile).
const CREDIT_GATE = Prisma.sql`EXISTS (SELECT 1 FROM "WorkCreator" wc JOIN "Work" k ON k."id" = wc."workId"
  WHERE wc."accountId" = a."id" AND wc."retiredAt" IS NULL AND ${publicContentSql('k')}
    AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS} AND ${rightsAllowSql('k', 'espace_editeurs')})`;
const CREATOR_GATE = Prisma.sql`a."deletedAt" IS NULL AND a."role" = 'utilisateur' AND p."creatorRoles" && ${[...CREATOR_ROLES]}::text[]`;
/** `[from, to)` as timestamps, `from`/`to` in days before today (Prisma DateTime columns are UTC `timestamp`). */
const between = (col: Prisma.Sql, from: number, to: number) =>
  Prisma.sql`${col} >= (${TODAY} - ${from}::int)::timestamp AND ${col} < (${TODAY} - ${to}::int)::timestamp`;
/** recent / prior counts of rows whose `col` falls in this window / the one before. */
const counts = (col: Prisma.Sql, w: number) =>
  Prisma.sql`(count(*) FILTER (WHERE ${col} >= (${TODAY} - ${w}::int)::timestamp))::int AS recent,
             (count(*) FILTER (WHERE ${col} < (${TODAY} - ${w}::int)::timestamp))::int AS prior`;

/**
 * PE-5. Reads the F-23 rollup (`DailyStat metric='reads', dim=<workId>`, finished UTC days only), no second
 * pipeline: reads over the last `w` days against the `w` days before. Public content only (the shared
 * visibility fragment), never 18+, and only works that still have a live creator account. Aggregates, so
 * nothing here is per-reader. Task 34 adds the figures around the two lists, each one statement, same windows.
 *
 * ponytail: seven statements per request, uncached (the editor space is low traffic). Ceiling: when the trends page
 * shows in a slow-query log, cache the response per window for a few minutes in Redis.
 */
@Injectable()
export class TrendsService {
  constructor(private readonly prisma: PrismaService) {}

  /** One row per eligible work with reads in either window. */
  private series(w: number): Prisma.Sql {
    return Prisma.sql`
      SELECT k."id", k."slug", k."title", k."genre", k."format", s.recent, s.prior
      FROM (
        SELECT ds."dim",
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" >= today - ${w}::int), 0))::int AS recent,
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" < today - ${w}::int), 0))::int AS prior
        FROM "DailyStat" ds, (SELECT ${TODAY} AS today) t(today)
        WHERE ds."metric" = 'reads' AND ds."dim" <> ''
          AND ds."day" >= today - ${2 * w}::int AND ds."day" < today
        GROUP BY ds."dim"
      ) s
      JOIN "Work" k ON k."id"::text = s."dim"
      WHERE ${COUNTED_WORK}`;
  }

  async trends(w: TrendWindow, viewerId: string): Promise<TrendsResponse> {
    const [lists, reads, figures, daily, newTalents, topRated, talentRegions] = await Promise.all([
      this.lists(w),
      this.readShares(w),
      this.figures(w),
      this.daily(w),
      this.newTalents(w, viewerId),
      this.topRated(),
      this.regions(),
    ]);
    const byFigure = new Map<TrendFigureKey, { recent: number; prior: number }>([['reads', reads.total], ...figures.map((f) => [f.key, f] as const)]);
    return {
      window: w,
      ...lists,
      keyFigures: TREND_FIGURES.map((key): TrendFigureDto => {
        const { recent, prior } = byFigure.get(key) ?? { recent: 0, prior: 0 };
        return { key, value: recent, previous: prior, ...changeOf(recent, prior) };
      }),
      dailyReads: daily,
      genreShares: reads.genres,
      newTalents,
      topRated,
      talentRegions,
      formats: reads.formats,
    };
  }

  private async lists(w: number): Promise<Pick<TrendsResponse, 'risingGenres' | 'acceleratingTitles'>> {
    // The base is floored at the noise threshold: 1 read then 10 reads is not +900 %. `isNew` = nothing before the window.
    const growth = Prisma.sql`round((recent - prior) * 100.0 / GREATEST(prior, ${TREND_MIN_READS}))::int`;
    const rising = Prisma.sql`recent >= ${TREND_MIN_READS} AND recent > prior`;
    // One scan of the series feeds both lists (a CTE referenced twice is evaluated once).
    const rows = await this.prisma.$queryRaw<
      { kind: 'genre' | 'title'; id: string | null; slug: string | null; title: string | null; genre: string; reads: number; momentum: number; isnew: boolean }[]
    >(Prisma.sql`
      WITH e AS (${this.series(w)}),
      g AS (SELECT genre, sum(recent)::int AS recent, sum(prior)::int AS prior FROM e GROUP BY genre)
      (SELECT 'genre' AS kind, NULL::text AS id, NULL::text AS slug, NULL::text AS title, genre, recent AS reads,
              ${growth} AS momentum, (prior = 0) AS isnew
       FROM g WHERE ${rising} ORDER BY momentum DESC, reads DESC, genre LIMIT ${TRENDS_LIMIT})
      UNION ALL
      (SELECT 'title', id::text, slug, title, genre, recent, ${growth}, (prior = 0)
       FROM e WHERE ${rising} ORDER BY 7 DESC, 6 DESC, 2 LIMIT ${TRENDS_LIMIT})`);
    return {
      // The UNION ALL has no outer ORDER BY, so each list is re-sorted here: that order is the contract.
      risingGenres: rows.filter((r) => r.kind === 'genre').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || a.genre.localeCompare(b.genre)).map((r): RisingGenreDto => ({ genre: r.genre, momentum: r.momentum, reads: r.reads, isNew: r.isnew })),
      acceleratingTitles: rows.filter((r) => r.kind === 'title').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || (a.id! < b.id! ? -1 : 1)).map((r): AcceleratingTitleDto => ({
        workId: r.id!, slug: r.slug!, title: r.title!, genre: r.genre, acceleration: r.momentum, reads: r.reads, isNew: r.isnew,
      })),
    };
  }

  /** Reads over the window: the total (and the window before), by genre, by format. One scan of the series. */
  private async readShares(w: number): Promise<{ total: { recent: number; prior: number }; genres: GenreShareDto[]; formats: FormatShareDto[] }> {
    const rows = await this.prisma.$queryRaw<{ kind: 'total' | 'genre' | 'format'; label: string | null; recent: number; prior: number }[]>(Prisma.sql`
      WITH e AS (${this.series(w)})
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

  /** Works, chapters and reviews published, creator accounts opened: this window and the one before, one statement. */
  private figures(w: number): Promise<{ key: TrendFigureKey; recent: number; prior: number }[]> {
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT 'works' AS key, ${counts(Prisma.sql`k."publishedAt"`, w)}
      FROM "Work" k WHERE ${between(Prisma.sql`k."publishedAt"`, 2 * w, 0)} AND ${COUNTED_WORK}
      UNION ALL
      SELECT 'chapters', ${counts(Prisma.sql`c."publishAt"`, w)}
      FROM "Chapter" c JOIN "Work" k ON k."id" = c."workId"
      WHERE c."status" = 'published' AND ${between(Prisma.sql`c."publishAt"`, 2 * w, 0)} AND ${COUNTED_WORK}
      UNION ALL
      SELECT 'reviews', ${counts(Prisma.sql`r."createdAt"`, w)}
      FROM "Review" r JOIN "Work" k ON k."id" = r."workId" LEFT JOIN "Account" ra ON ra."id" = r."authorId"
      WHERE r."status" = 'visible' AND (r."authorId" IS NULL OR ra."deletedAt" IS NULL)
        AND ${between(Prisma.sql`r."createdAt"`, 2 * w, 0)} AND ${COUNTED_WORK}
      UNION ALL
      SELECT 'creators', ${counts(Prisma.sql`a."createdAt"`, w)}
      FROM "Account" a JOIN "Profile" p ON p."accountId" = a."id"
      WHERE ${between(Prisma.sql`a."createdAt"`, 2 * w, 0)} AND ${CREATOR_GATE}`);
  }

  /** Reads per finished day over both windows (zero days included), paired day by day: day i and day i - w. */
  private async daily(w: number): Promise<TrendDayDto[]> {
    const rows = await this.prisma.$queryRaw<{ day: string; reads: number }[]>(Prisma.sql`
      SELECT to_char(g.day, 'YYYY-MM-DD') AS day, coalesce(r.reads, 0)::int AS reads
      FROM generate_series((${TODAY} - ${2 * w}::int)::timestamp, (${TODAY} - 1)::timestamp, interval '1 day') AS g(day)
      LEFT JOIN (
        SELECT ds."day", sum(ds."value") AS reads
        FROM "DailyStat" ds JOIN "Work" k ON k."id"::text = ds."dim"
        WHERE ds."metric" = 'reads' AND ds."dim" <> '' AND ds."day" >= ${TODAY} - ${2 * w}::int AND ds."day" < ${TODAY} AND ${COUNTED_WORK}
        GROUP BY ds."day"
      ) r ON r."day" = g.day::date
      ORDER BY g.day`);
    return rows.slice(w).map((r, i) => ({ day: r.day, reads: r.reads, previous: rows[i]!.reads }));
  }

  /**
   * Creators whose first published work (any credit, any work ever published) falls inside the window, with a credit
   * that counts today, ranked by the follows they received inside it. The radar's person gates apply (blocks both ways).
   */
  private async newTalents(w: number, viewerId: string): Promise<NewTalentDto[]> {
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
             (SELECT count(*) FROM "Follow" f WHERE f."creatorId" = a."id" AND ${between(Prisma.sql`f."createdAt"`, w, 0)})::int AS gained,
             fi.at
      FROM first fi
      JOIN "Account" a ON a."id" = fi.id
      JOIN "Profile" p ON p."accountId" = a."id"
      WHERE ${between(Prisma.sql`fi.at`, w, 0)} AND ${CREATOR_GATE} AND ${CREDIT_GATE}
        AND a."id" <> ${viewerId}::uuid
        AND NOT EXISTS (SELECT 1 FROM "UserBlock" b
                        WHERE (b."blockerId" = ${viewerId}::uuid AND b."blockedId" = a."id")
                           OR (b."blockerId" = a."id" AND b."blockedId" = ${viewerId}::uuid))
      ORDER BY gained DESC, fi.at DESC, a."id"
      LIMIT ${TREND_SHORT_LIMIT}`);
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

  /** The work page's count and average (works.service): visible reviews whose author is absent or not deleted. All time. */
  private topRated(): Promise<TopRatedWorkDto[]> {
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT k."id" AS "workId", k."slug", k."title", k."genre", count(*)::int AS reviews,
             ((avg(r."storyRating") + avg(r."artRating")) / 2)::float8 AS average
      FROM "Review" r JOIN "Work" k ON k."id" = r."workId" LEFT JOIN "Account" ra ON ra."id" = r."authorId"
      WHERE r."status" = 'visible' AND (r."authorId" IS NULL OR ra."deletedAt" IS NULL) AND ${COUNTED_WORK}
      GROUP BY k."id"
      HAVING count(*) >= ${TOP_RATED_MIN_REVIEWS}
      ORDER BY average DESC, reviews DESC, k."id"
      LIMIT ${TREND_SHORT_LIMIT}`);
  }

  /** Creators with a credit that counts, by French region. A stock, not a window: where the talents are today. */
  private regions(): Promise<TalentRegionDto[]> {
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT p."region", count(*)::int AS creators
      FROM "Account" a JOIN "Profile" p ON p."accountId" = a."id"
      WHERE p."country" = 'FR' AND p."region" IS NOT NULL AND ${CREATOR_GATE} AND ${CREDIT_GATE}
      GROUP BY p."region"
      ORDER BY creators DESC, p."region"
      LIMIT ${TREND_REGIONS_LIMIT}`);
  }
}
