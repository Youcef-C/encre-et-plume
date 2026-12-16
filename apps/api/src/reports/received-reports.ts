import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/** Reports still open (queued or being reviewed); a decided report (resolved, dismissed) is history. */
export const OPEN_REPORT_STATUSES = ['queued', 'reviewing'] as const;

/**
 * AD-1: the reports « received » by a person, without any status condition: their profile, the comments,
 * reviews and messages they wrote, and the works and illustrations they are actively credited on (a retired
 * credit no longer counts). AccountsService.countsFor computes the same set for a whole page in SQL; the
 * integration spec admin-users-counts checks both agree.
 */
export async function receivedReportsWhere(prisma: PrismaService, accountId: string): Promise<Prisma.ReportWhereInput> {
  const [comments, reviews, messages, credits, illustrations] = await Promise.all([
    prisma.comment.findMany({ where: { authorId: accountId }, select: { id: true } }),
    prisma.review.findMany({ where: { authorId: accountId }, select: { id: true } }),
    prisma.message.findMany({ where: { senderId: accountId }, select: { id: true } }),
    prisma.workCreator.findMany({ where: { accountId, retiredAt: null }, select: { workId: true } }),
    prisma.illustration.findMany({ where: { artistId: accountId }, select: { id: true } }),
  ]);
  return {
    OR: [
      { targetType: 'profile', targetId: accountId },
      { targetType: 'comment', targetId: { in: comments.map((x) => x.id) } },
      { targetType: 'review', targetId: { in: reviews.map((x) => x.id) } },
      { targetType: 'message', targetId: { in: messages.map((x) => x.id) } },
      { targetType: 'work', targetId: { in: credits.map((x) => x.workId) } },
      { targetType: 'illustration', targetId: { in: illustrations.map((x) => x.id) } },
    ],
  };
}
