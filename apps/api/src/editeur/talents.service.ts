import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIENCE_RATING_18PLUS,
  CREATOR_ROLES,
  TALENT_MIN_AUDIENCE_FOR_GROWTH,
  TALENTS_MAX_PAGE_SIZE,
  TALENTS_PAGE_SIZE,
  catalogGenreLabel,
  expandLocationToken,
  type CreatorRole,
  type TalentDto,
  type TalentsResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { TalentsQueryDto } from './dto/talents-query.dto';
import { publicContentSql } from '../moderation/visibility';

interface Row {
  id: string; slug: string; name: string; avatar: string | null; city: string | null;
  roles: string[]; tags: string[]; genres: string[];
  abonnes: number; growth: number; shortlisted: boolean; completed: number; total: number;
}

export interface TalentScope { shortlistOnly?: boolean; talentId?: string }

const norm = (t: string) => t.trim().toLowerCase();

/** Share (0 to 100) of the editor's declared editorial-line tags that the creator covers; null when none declared. */
export function editorialCompatibility(editorTags: string[], creatorTags: string[]): number | null {
  const line = new Set(editorTags.map(norm).filter(Boolean));
  if (!line.size) return null;
  const mine = new Set(creatorTags.map(norm));
  let hit = 0;
  for (const t of line) if (mine.has(t)) hit++;
  return Math.round((hit / line.size) * 100);
}

// Sort expressions are whitelisted (never interpolated from input); id breaks ties so pages are stable.
const SORT_SQL = {
  growth: Prisma.sql`growth`,
  abonnes: Prisma.sql`abonnes`,
  works: Prisma.sql`completed`,
} as const;

/**
 * PE-2 talent radar. Reads PUBLIC data only: a creator shows when they have at least one published,
 * non-18+ work credit (current, not retired) AND at least one follower (the readers' validation).
 * Excluded: the viewer, soft-deleted accounts, any block or mute between the viewer and the creator,
 * non-creator roles. 18+ works never count (the radar is an aggregate, no age gate applies to it).
 * One SQL statement per page (no N+1); the editorial line is the editor's own profile tags.
 * Growth ties break on audience size (near-empty profiles must not outrank real ones).
 *
 * ponytail: every request aggregates all WorkCreator and Follow rows (the CTEs), and the genre / role /
 * tag filters hit unindexed arrays. Fine for the current catalogue; the ceiling is a few thousand
 * creators. Upgrade: a short Redis cache of the unfiltered aggregate or a periodic snapshot table,
 * then GIN indexes on Profile.creatorRoles / tags.
 */
@Injectable()
export class TalentsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Exposed for tests: the filtered, sorted, paginated statement. */
  buildQuery(viewerId: string, q: TalentsQueryDto, page: number, pageSize: number, scope: TalentScope = {}): Prisma.Sql {
    const conds: Prisma.Sql[] = [];
    // PE-3: the shortlist is the radar restricted to the viewer's own entries, so every gate still applies.
    if (scope.shortlistOnly) {
      conds.push(Prisma.sql`a."id" IN (SELECT "talentId" FROM "ShortlistEntry" WHERE "editorId" = ${viewerId}::uuid)`);
    }
    if (scope.talentId) conds.push(Prisma.sql`a."id" = ${scope.talentId}::uuid`);
    if (q.dispoSignature) conds.push(Prisma.sql`p."availability" = ${q.dispoSignature}`);
    if (q.region) {
      const exp = expandLocationToken(q.region);
      if (exp?.region) conds.push(Prisma.sql`p."region" = ${exp.region}`);
      else if (exp?.countries?.length) conds.push(Prisma.sql`p."country" IN (${Prisma.join(exp.countries)})`);
    }
    if (q.genre) {
      const label = catalogGenreLabel(q.genre);
      conds.push(Prisma.sql`(${label} = ANY(p."tags") OR ${label} = ANY(w.genres))`);
    }
    const extra = conds.length ? Prisma.sql`AND ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
    const dir = q.order === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const sort = SORT_SQL[q.sort ?? 'growth'];
    return Prisma.sql`
      WITH w AS (
        SELECT wc."accountId" AS id,
               count(*)::int AS published,
               (count(*) FILTER (WHERE k."complete"))::int AS completed,
               array_agg(DISTINCT k."genre") AS genres
        FROM "WorkCreator" wc
        JOIN "Work" k ON k."id" = wc."workId"
        WHERE wc."retiredAt" IS NULL AND ${publicContentSql('k')} AND k."audienceRating" <> ${AUDIENCE_RATING_18PLUS}
        GROUP BY wc."accountId"
      ), f AS (
        SELECT "creatorId" AS id,
               count(*)::int AS now,
               (count(*) FILTER (WHERE "createdAt" <= now() - interval '30 days'))::int AS before
        FROM "Follow" GROUP BY "creatorId"
      )
      SELECT a."id", a."profileSlug" AS slug, a."displayName" AS name, a."avatar", p."city",
             p."creatorRoles" AS roles, p."tags", w.genres,
             f.now AS abonnes, w.completed,
             EXISTS (SELECT 1 FROM "ShortlistEntry" s WHERE s."editorId" = ${viewerId}::uuid AND s."talentId" = a."id") AS shortlisted,
             CASE WHEN f.now < ${TALENT_MIN_AUDIENCE_FOR_GROWTH} THEN 0
                  WHEN f.before > 0 THEN round((f.now - f.before) * 100.0 / f.before)
                  ELSE 100 END::int AS growth,
             (count(*) OVER ())::int AS total
      FROM "Account" a
      JOIN "Profile" p ON p."accountId" = a."id"
      JOIN w ON w.id = a."id"
      JOIN f ON f.id = a."id"
      WHERE a."deletedAt" IS NULL AND a."role" = 'utilisateur' AND a."id" <> ${viewerId}::uuid
        AND p."creatorRoles" && ${[...CREATOR_ROLES]}::text[]
        AND NOT EXISTS (
          SELECT 1 FROM "UserBlock" b
          WHERE (b."blockerId" = ${viewerId}::uuid AND b."blockedId" = a."id")
             OR (b."blockerId" = a."id" AND b."blockedId" = ${viewerId}::uuid))
        ${extra}
      ORDER BY ${sort} ${dir}, abonnes DESC, a."id"
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  }

  async list(viewerId: string, q: TalentsQueryDto, rawPage?: unknown, rawSize?: unknown, scope: TalentScope = {}): Promise<TalentsResponse> {
    const page = Math.max(1, Math.floor(Number(rawPage)) || 1);
    const pageSize = Math.min(TALENTS_MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(rawSize)) || TALENTS_PAGE_SIZE));
    const [rows, line] = await Promise.all([
      this.prisma.$queryRaw<Row[]>(this.buildQuery(viewerId, q, page, pageSize, scope)),
      this.prisma.profile.findUnique({ where: { accountId: viewerId }, select: { tags: true } }),
    ]);
    const items: TalentDto[] = rows.map((r) => ({
      creatorId: r.id,
      slug: r.slug,
      name: r.name,
      avatar: r.avatar,
      role: (r.roles.includes('dessinateur') ? 'dessinateur' : 'scenariste') as CreatorRole,
      city: r.city,
      abonnes: r.abonnes,
      growth30d: r.growth,
      completedWorks: r.completed,
      editorialCompatibility: editorialCompatibility(line?.tags ?? [], [...r.tags, ...r.genres]),
      shortlisted: r.shortlisted,
    }));
    return { items, total: rows[0]?.total ?? 0, page, pageSize };
  }

  /** PE-3: idempotent add. Only a talent the radar would show this editor can be shortlisted (same 404 otherwise). */
  async addToShortlist(editorId: string, talentId: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<Row[]>(this.buildQuery(editorId, {}, 1, 1, { talentId }));
    if (!rows.length) throw new NotFoundException('Talent introuvable.');
    await this.prisma.shortlistEntry.upsert({
      where: { editorId_talentId: { editorId, talentId } },
      create: { editorId, talentId },
      update: {},
    });
  }

  /** PE-3: idempotent remove, scoped to the caller. */
  async removeFromShortlist(editorId: string, talentId: string): Promise<void> {
    await this.prisma.shortlistEntry.deleteMany({ where: { editorId, talentId } });
  }
}
