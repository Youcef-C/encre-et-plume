import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { SHARE_TARGET_TYPES, type ShareCard, type ShareMeta, type ShareTargetType } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const webOrigin = () => (process.env['WEB_ORIGIN'] ?? 'http://localhost:3000').split(',')[0]!.trim();
const NOT_FOUND = 'Contenu introuvable.';
const trim = (s: string | null | undefined) => (s ? s.slice(0, 200) : '');

/** PUB-5: public share URL + OpenGraph metadata. Only published targets resolve; no auth needed. */
@Injectable()
export class ShareService {
  constructor(private readonly prisma: PrismaService) {}

  getShare(targetType: string, id: string): Promise<ShareMeta> {
    return resolveShare(this.prisma, targetType, id);
  }
}

/** Public metadata of a published target: 400 on a bad type, 404 on unknown or unpublished. Also validates DM shares. */
export async function resolveShare(prisma: PrismaService, targetType: string, id: string): Promise<ShareMeta> {
  if (!(SHARE_TARGET_TYPES as readonly string[]).includes(targetType)) {
    throw new BadRequestException('Type de contenu invalide.');
  }
  const origin = webOrigin();
  switch (targetType as ShareTargetType) {
    case 'work': {
      const w = await prisma.work.findFirst({ where: { id, ...PUBLIC_CONTENT }, select: { slug: true, title: true, synopsis: true, coverImage: true } });
      if (!w) throw new NotFoundException(NOT_FOUND);
      return { url: `${origin}/oeuvre/${w.slug}`, title: w.title, description: trim(w.synopsis), imageUrl: w.coverImage };
    }
    case 'illustration': {
      const i = await prisma.illustration.findFirst({ where: { id, ...PUBLIC_CONTENT }, select: { title: true, description: true, image: true, artistName: true } });
      if (!i) throw new NotFoundException(NOT_FOUND);
      return { url: `${origin}/illustration/${id}`, title: i.title, description: trim(i.description) || `Illustration de ${i.artistName}`, imageUrl: i.image };
    }
    case 'chapter': {
      // Premium chapters share their public teaser: the work's synopsis, never the chapter body.
      const c = await prisma.chapter.findFirst({
        where: { id, status: 'published', work: PUBLIC_CONTENT },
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

/**
 * Preview cards for a whole page of messages: one resolve per DISTINCT shared target (not per row),
 * so a page costs at most (distinct shares) lookups and none when nothing on it is a share. A target
 * that is no longer public simply gets no card (the text body still carries the link).
 */
export async function loadShareCards(
  prisma: PrismaService,
  rows: { id: string; shareRef?: unknown }[],
): Promise<Map<string, ShareCard>> {
  const out = new Map<string, ShareCard>();
  const refs = new Map<string, { targetType: string; targetId: string }>();
  for (const r of rows) {
    const ref = r.shareRef as { targetType?: string; targetId?: string } | null | undefined;
    if (ref?.targetType && ref.targetId) refs.set(`${ref.targetType}:${ref.targetId}`, { targetType: ref.targetType, targetId: ref.targetId });
  }
  const metas = new Map<string, ShareCard>();
  await Promise.all(
    [...refs].map(async ([key, ref]) => {
      try {
        const m = await resolveShare(prisma, ref.targetType, ref.targetId);
        metas.set(key, { targetType: ref.targetType as ShareTargetType, targetId: ref.targetId, title: m.title, url: m.url, imageUrl: m.imageUrl });
      } catch {
        /* unpublished since: no card */
      }
    }),
  );
  for (const r of rows) {
    const ref = r.shareRef as { targetType?: string; targetId?: string } | null | undefined;
    const card = ref ? metas.get(`${ref.targetType}:${ref.targetId}`) : undefined;
    if (card) out.set(r.id, card);
  }
  return out;
}
