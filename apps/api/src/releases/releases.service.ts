import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CATALOG_FORMATS, isWork18Plus, RELEASES_MAX_RANGE_DAYS } from '@encre-et-plume/shared';
import type { CatalogFormat, ReleaseContest, ReleaseFollowState, ReleaseItem } from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

export interface ReleasesQuery {
  from?: string;
  to?: string;
  scope?: string;
  genre?: string;
  format?: string;
}

const MAX_ITEMS = 500; // 6 weeks of a very busy platform; the window is the pagination
const DAY_MS = 86_400_000;
/** The works a public release may belong to: public content, project not deleted/archived (a work without a project stays). */
export const RELEASABLE_WORK = {
  ...PUBLIC_CONTENT,
  NOT: { project: { OR: [{ deletedAt: { not: null } }, { archivedAt: { not: null } }] } },
} satisfies Prisma.WorkWhereInput;
const list = (v?: string) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** DR-15: the release calendar. A release is a Chapter (`scheduled` or `published`) whose `publishAt` falls in the window. */
@Injectable()
export class ReleasesService {
  constructor(private readonly prisma: PrismaService) {}

  /** The next scheduled releases (the home « Sorties programmées »): same visibility as the calendar. */
  upcoming(take: number) {
    return this.prisma.chapter.findMany({
      where: { status: 'scheduled', publishAt: { gt: new Date() }, work: RELEASABLE_WORK },
      orderBy: { publishAt: 'asc' },
      take,
      include: { work: true },
    });
  }

  async list(q: ReleasesQuery, viewerId?: string): Promise<{ items: ReleaseItem[]; contests: ReleaseContest[]; truncated: boolean }> {
    const from = new Date(q.from ?? '');
    const to = new Date(q.to ?? '');
    if (Number.isNaN(+from) || Number.isNaN(+to) || to <= from) throw new BadRequestException('Période invalide.');
    // + 2 h: a 6-week local-midnight grid spans 42 days plus a DST hour
    if (+to - +from > RELEASES_MAX_RANGE_DAYS * DAY_MS + 2 * 3_600_000) throw new BadRequestException(`La période ne peut pas dépasser ${RELEASES_MAX_RANGE_DAYS} jours.`);
    const mine = q.scope === 'mine';
    if (mine && !viewerId) return { items: [], contests: await this.contests(from, to), truncated: false };
    const genres = list(q.genre);
    const formats = list(q.format).filter((f): f is CatalogFormat => (CATALOG_FORMATS as readonly string[]).includes(f));

    const work: Prisma.WorkWhereInput = {
      ...RELEASABLE_WORK,
      ...(genres.length ? { genre: { in: genres } } : {}),
      ...(formats.length ? { format: { in: formats } } : {}),
      ...(mine ? { watchlistedBy: { some: { accountId: viewerId } } } : {}),
    };
    const rows = await this.prisma.chapter.findMany({
      where: { status: { in: ['scheduled', 'published'] }, publishAt: { gte: from, lt: to }, work },
      orderBy: [{ publishAt: 'asc' }, { id: 'asc' }],
      take: MAX_ITEMS + 1, // one extra row tells the window was cut
      select: {
        id: true, number: true, title: true, status: true, publishAt: true, premium: true,
        work: { select: { id: true, slug: true, title: true, coverImage: true, genre: true, format: true, audienceRating: true } },
      },
    });
    const truncated = rows.length > MAX_ITEMS;
    if (truncated) rows.pop();
    const followed = new Set<string>();
    if (viewerId && rows.length) {
      const f = await this.prisma.releaseFollow.findMany({ where: { accountId: viewerId, workId: { in: [...new Set(rows.map((r) => r.work.id))] } }, select: { workId: true } });
      for (const r of f) followed.add(r.workId);
    }
    const items = rows.map((c) => ({
      chapterId: c.id,
      chapterNumber: c.number,
      chapterTitle: c.title ?? '',
      workId: c.work.id,
      workSlug: c.work.slug,
      workTitle: c.work.title,
      cover: c.work.coverImage,
      genre: c.work.genre,
      format: c.work.format as CatalogFormat,
      is18plus: isWork18Plus(c.work.audienceRating),
      premium: c.premium,
      releaseAt: c.publishAt.toISOString(),
      status: c.status as 'scheduled' | 'published',
      isFollowed: followed.has(c.work.id),
    }));
    return { items, contests: await this.contests(from, to), truncated };
  }

  /** Published (so approved, not draft/pending/rejected) contests with a deadline that overlap the window; the start falls back to the publication date. */
  private async contests(from: Date, to: Date): Promise<ReleaseContest[]> {
    const rows = await this.prisma.contest.findMany({
      where: {
        publishedAt: { not: null },
        endsAt: { gte: from },
        OR: [{ startAt: { lt: to } }, { startAt: null, publishedAt: { lt: to } }],
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: 20,
      select: { id: true, title: true, startAt: true, publishedAt: true, endsAt: true },
    });
    return rows.map((c) => ({ id: c.id, title: c.title, startAt: (c.startAt ?? c.publishedAt!).toISOString(), endsAt: c.endsAt!.toISOString() }));
  }

  /** Unknown, unpublished and moderation-hidden works answer the same 404. */
  private async publicWorkId(slug: string): Promise<string> {
    const w = await this.prisma.work.findFirst({ where: { slug, ...PUBLIC_CONTENT }, select: { id: true } });
    if (!w) throw new NotFoundException('Œuvre introuvable.');
    return w.id;
  }

  async state(slug: string, accountId: string): Promise<ReleaseFollowState> {
    const workId = await this.publicWorkId(slug);
    return { following: !!(await this.prisma.releaseFollow.findUnique({ where: { accountId_workId: { accountId, workId } }, select: { id: true } })) };
  }

  async follow(slug: string, accountId: string): Promise<void> {
    const workId = await this.publicWorkId(slug);
    await this.prisma.releaseFollow.createMany({ data: [{ accountId, workId }], skipDuplicates: true });
  }

  async unfollow(slug: string, accountId: string): Promise<void> {
    const workId = await this.publicWorkId(slug);
    await this.prisma.releaseFollow.deleteMany({ where: { accountId, workId } });
  }
}
