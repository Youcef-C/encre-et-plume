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
      WHERE ${publicContentSql('k')} AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS}
        AND EXISTS (SELECT 1 FROM "WorkCreator" wc JOIN "Account" a ON a."id" = wc."accountId"
                    WHERE wc."workId" = k."id" AND wc."retiredAt" IS NULL AND a."deletedAt" IS NULL)`;
  }

  async trends(w: TrendWindow): Promise<TrendsResponse> {
    const growth = Prisma.sql`CASE WHEN prior > 0 THEN round((recent - prior) * 100.0 / prior) ELSE 100 END::int`;
    const [genres, titles] = await Promise.all([
      this.prisma.$queryRaw<{ genre: string; reads: number; momentum: number }[]>(Prisma.sql`
        SELECT genre, recent AS reads, ${growth} AS momentum
        FROM (SELECT genre, sum(recent)::int AS recent, sum(prior)::int AS prior FROM (${this.series(w)}) e GROUP BY genre) g
        WHERE recent >= ${TREND_MIN_READS} AND recent > prior
        ORDER BY momentum DESC, reads DESC, genre
        LIMIT ${TRENDS_LIMIT}`),
      this.prisma.$queryRaw<{ id: string; slug: string; title: string; genre: string; reads: number; acceleration: number }[]>(Prisma.sql`
        SELECT id, slug, title, genre, recent AS reads, ${growth} AS acceleration
        FROM (${this.series(w)}) e
        WHERE recent >= ${TREND_MIN_READS} AND recent > prior
        ORDER BY acceleration DESC, reads DESC, id
        LIMIT ${TRENDS_LIMIT}`),
    ]);
    return {
      window: w,
      risingGenres: genres satisfies RisingGenreDto[],
      acceleratingTitles: titles.map((t): AcceleratingTitleDto => ({
        workId: t.id, slug: t.slug, title: t.title, genre: t.genre, acceleration: t.acceleration, reads: t.reads,
      })),
    };
  }
}
