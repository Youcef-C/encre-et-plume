import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/** Reports still open (queued or being reviewed); a decided report (resolved, dismissed) is history. */
export const OPEN_REPORT_STATUSES = ['queued', 'reviewing'] as const;

/**
 * AD-1: the reports « received » by the given accounts, as SQL rows (id, owner): their profile, the comments,
 * reviews and messages they wrote, and the works and illustrations they are actively credited on (a retired
 * credit no longer counts). It starts from Report, so it reads the reports a person received, never every
 * row they ever wrote. `openOnly` keeps the open ones (the users table counts those).
 */
export function receivedReportRows(ids: string[], openOnly = false): Prisma.Sql {
  const st = openOnly ? Prisma.raw(`r.status IN (${OPEN_REPORT_STATUSES.map((x) => `'${x}'`).join(',')}) AND`) : Prisma.empty;
  return Prisma.sql`
    SELECT r.id, r."targetId" AS owner FROM "Report" r
      WHERE ${st} r."targetType" = 'profile' AND r."targetId" = ANY(${ids}::uuid[])
    UNION ALL SELECT r.id, c."authorId" FROM "Report" r JOIN "Comment" c ON c.id = r."targetId"
      WHERE ${st} r."targetType" = 'comment' AND c."authorId" = ANY(${ids}::uuid[])
    UNION ALL SELECT r.id, v."authorId" FROM "Report" r JOIN "Review" v ON v.id = r."targetId"
      WHERE ${st} r."targetType" = 'review' AND v."authorId" = ANY(${ids}::uuid[])
    UNION ALL SELECT r.id, m."senderId" FROM "Report" r JOIN "Message" m ON m.id = r."targetId"
      WHERE ${st} r."targetType" = 'message' AND m."senderId" = ANY(${ids}::uuid[])
    UNION ALL SELECT r.id, w."accountId" FROM "Report" r JOIN "WorkCreator" w ON w."workId" = r."targetId" AND w."retiredAt" IS NULL
      WHERE ${st} r."targetType" = 'work' AND w."accountId" = ANY(${ids}::uuid[])
    UNION ALL SELECT r.id, i."artistId" FROM "Report" r JOIN "Illustration" i ON i.id = r."targetId"
      WHERE ${st} r."targetType" = 'illustration' AND i."artistId" = ANY(${ids}::uuid[])`;
}

/** The reports received by one person, without any status condition (the user page, the reports ?target= filter). */
export async function receivedReportsWhere(prisma: PrismaService, accountId: string): Promise<Prisma.ReportWhereInput> {
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT t.id FROM (${receivedReportRows([accountId])}) t`);
  return { id: { in: rows.map((r) => r.id) } };
}
