import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIENCE_RATING_18PLUS,
  TREND_MIN_READS,
  TRENDS_LIMIT,
  type AcceleratingTitleDto,
  type RisingGenreDto,
  type TrendWindow,
  type TrendsResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { publicContentSql } from '../moderation/visibility';
import { rightsAllowSql } from '../projects/rights';

/**
 * PE-5. Reads the F-23 rollup (`DailyStat metric='reads', dim=<workId>`, finished UTC days only), no second
 * pipeline: reads over the last `w` days against the `w` days before. Public content only (the shared
 * visibility fragment), never 18+, and only works that still have a live creator account. Aggregates, so
 * nothing here is per-reader.
 */
@Injectable()
export class TrendsService {
  constructor(private readonly prisma: PrismaService) {}

  /** One row per eligible work with reads in either window. */
  private series(w: number): Prisma.Sql {
    return Prisma.sql`
      SELECT k."id", k."slug", k."title", k."genre", s.recent, s.prior
      FROM (
        SELECT ds."dim",
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" >= today - ${w}::int), 0))::int AS recent,
               (coalesce(sum(ds."value") FILTER (WHERE ds."day" < today - ${w}::int), 0))::int AS prior
        FROM "DailyStat" ds, (SELECT (now() AT TIME ZONE 'utc')::date AS today) t(today)
        WHERE ds."metric" = 'reads' AND ds."dim" <> ''
          AND ds."day" >= today - ${2 * w}::int AND ds."day" < today
        GROUP BY ds."dim"
      ) s
      JOIN "Work" k ON k."id"::text = s."dim"
      WHERE ${publicContentSql('k')} AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS} AND ${rightsAllowSql('k', 'espace_editeurs')}
        AND EXISTS (SELECT 1 FROM "WorkCreator" wc JOIN "Account" a ON a."id" = wc."accountId"
                    WHERE wc."workId" = k."id" AND wc."retiredAt" IS NULL AND a."deletedAt" IS NULL)`;
  }

  async trends(w: TrendWindow): Promise<TrendsResponse> {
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
      window: w,
      // The UNION ALL has no outer ORDER BY, so each list is re-sorted here: that order is the contract.
      risingGenres: rows.filter((r) => r.kind === 'genre').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || a.genre.localeCompare(b.genre)).map((r): RisingGenreDto => ({ genre: r.genre, momentum: r.momentum, reads: r.reads, isNew: r.isnew })),
      acceleratingTitles: rows.filter((r) => r.kind === 'title').sort((a, b) => b.momentum - a.momentum || b.reads - a.reads || (a.id! < b.id! ? -1 : 1)).map((r): AcceleratingTitleDto => ({
        workId: r.id!, slug: r.slug!, title: r.title!, genre: r.genre, acceleration: r.momentum, reads: r.reads, isNew: r.isnew,
      })),
    };
  }
}
