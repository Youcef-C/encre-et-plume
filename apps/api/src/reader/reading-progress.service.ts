import { Injectable, NotFoundException } from '@nestjs/common';
import type { ReadingDirection, ReadingDirectionState, ReadingProgressInput } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { chapterTotalPages } from './chapter-pagination';

/** DR-4 — persists per-user/chapter reading position (B9). Feeds DR-8's "Ma liste" resume. */
@Injectable()
export class ReadingProgressService {
  constructor(private readonly prisma: PrismaService) {}

  async save(accountId: string, input: ReadingProgressInput): Promise<void> {
    const work = await this.prisma.work.findFirst({ where: { slug: input.workSlug, ...PUBLIC_CONTENT } });
    if (!work) throw new NotFoundException('Chapitre introuvable');

    const chapter = await this.prisma.chapter.findFirst({ where: { workId: work.id, number: input.chapterNumber } });
    if (!chapter) throw new NotFoundException('Chapitre introuvable');

    await this.prisma.readingProgress.upsert({
      where: { accountId_chapterId: { accountId, chapterId: chapter.id } },
      create: { accountId, chapterId: chapter.id, workId: work.id, page: input.page },
      update: { page: input.page },
    });
  }

  /** DR-3 « Marquer comme lu »: the last page of the latest released chapter, so history and Ma liste read it as done. */
  async markRead(accountId: string, workSlug: string): Promise<void> {
    const work = await this.prisma.work.findFirst({ where: { slug: workSlug, ...PUBLIC_CONTENT }, select: { id: true, format: true } });
    if (!work) throw new NotFoundException('Œuvre introuvable.');
    const chapter = await this.prisma.chapter.findFirst({
      where: { workId: work.id, status: 'published', publishAt: { lte: new Date() } },
      orderBy: { number: 'desc' },
      select: { id: true, prose: true, _count: { select: { pages: true } } },
    });
    if (!chapter) throw new NotFoundException("Aucun chapitre n'est encore paru.");
    const page = Math.max(1, chapterTotalPages(work.format === 'Roman', chapter.prose, chapter._count.pages)); // a reader page is 1-based
    await this.prisma.readingProgress.upsert({
      where: { accountId_chapterId: { accountId, chapterId: chapter.id } },
      create: { accountId, chapterId: chapter.id, workId: work.id, page },
      update: { page },
    });
  }

  /** DR-4: the reader's own « Sens de lecture » for one public work (null: the format default applies). */
  async getDirection(accountId: string, workSlug: string): Promise<ReadingDirectionState> {
    const workId = await this.publicWorkId(workSlug);
    const row = await this.prisma.workPreference.findUnique({ where: { accountId_workId: { accountId, workId } }, select: { readingDirection: true } });
    return { direction: row?.readingDirection ?? null };
  }

  async setDirection(accountId: string, workSlug: string, direction: ReadingDirection): Promise<void> {
    const workId = await this.publicWorkId(workSlug);
    await this.prisma.workPreference.upsert({
      where: { accountId_workId: { accountId, workId } },
      create: { accountId, workId, readingDirection: direction },
      update: { readingDirection: direction },
    });
  }

  private async publicWorkId(slug: string): Promise<string> {
    const w = await this.prisma.work.findFirst({ where: { slug, ...PUBLIC_CONTENT }, select: { id: true } });
    if (!w) throw new NotFoundException('Œuvre introuvable.');
    return w.id;
  }
}
