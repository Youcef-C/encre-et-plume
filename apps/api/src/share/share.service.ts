import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { SHARE_TARGET_TYPES, type ShareMeta, type ShareTargetType } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';

const webOrigin = () => (process.env['WEB_ORIGIN'] ?? 'http://localhost:3000').split(',')[0]!.trim();
const NOT_FOUND = 'Contenu introuvable.';
const trim = (s: string | null | undefined) => (s ? s.slice(0, 200) : '');

/** PUB-5: public share URL + OpenGraph metadata. Only published targets resolve; no auth needed. */
@Injectable()
export class ShareService {
  constructor(private readonly prisma: PrismaService) {}

  async getShare(targetType: string, id: string): Promise<ShareMeta> {
    if (!(SHARE_TARGET_TYPES as readonly string[]).includes(targetType)) {
      throw new BadRequestException('Type de contenu invalide.');
    }
    const origin = webOrigin();
    switch (targetType as ShareTargetType) {
      case 'work': {
        const w = await this.prisma.work.findFirst({ where: { id, publishedAt: { not: null } }, select: { slug: true, title: true, synopsis: true, coverImage: true } });
        if (!w) throw new NotFoundException(NOT_FOUND);
        return { url: `${origin}/oeuvre/${w.slug}`, title: w.title, description: trim(w.synopsis), imageUrl: w.coverImage };
      }
      case 'illustration': {
        const i = await this.prisma.illustration.findFirst({ where: { id, publishedAt: { not: null } }, select: { title: true, description: true, image: true, artistName: true } });
        if (!i) throw new NotFoundException(NOT_FOUND);
        return { url: `${origin}/illustration/${id}`, title: i.title, description: trim(i.description) || `Illustration de ${i.artistName}`, imageUrl: i.image };
      }
      case 'chapter': {
        // Premium chapters share their public teaser: the work's synopsis, never the chapter body.
        const c = await this.prisma.chapter.findFirst({
          where: { id, status: 'published', work: { publishedAt: { not: null } } },
          select: { number: true, title: true, coverImage: true, work: { select: { slug: true, title: true, synopsis: true, coverImage: true } } },
        });
        if (!c) throw new NotFoundException(NOT_FOUND);
        return {
          url: `${origin}/lecteur/${c.work.slug}?chapitre=${c.number}`,
          title: `${c.work.title}, chapitre ${c.number}${c.title ? ` : ${c.title}` : ''}`,
          description: trim(c.work.synopsis),
          imageUrl: c.coverImage ?? c.work.coverImage,
        };
      }
    }
  }
}
