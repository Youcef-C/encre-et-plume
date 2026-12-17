import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CATALOG_PAGE_SIZE,
  EDITOR_VITRINE_SLOTS,
  type CatalogResponse,
  type EditorAccessDto,
  type EditorVerificationRequestDto,
  type EditorVerificationStatus,
  type EditorVitrineResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { rightsAllowWhere } from '../projects/rights';
import { SCOUTABLE, mapToCard } from '../catalog/catalog.service';
import type { VerificationRequestDto } from './dto/verification-request.dto';

type Row = {
  id: string; houseName: string; website: string | null; message: string | null; status: string;
  createdAt: Date; decidedAt: Date | null; decisionNote: string | null;
};

const toDto = (r: Row): EditorVerificationRequestDto => ({
  id: r.id, houseName: r.houseName, website: r.website, message: r.message,
  status: r.status as EditorVerificationStatus, createdAt: r.createdAt.toISOString(),
  decidedAt: r.decidedAt?.toISOString() ?? null, decisionNote: r.decisionNote,
});

/** There is no house entity: an editor's maison is the name of their approved verification (PE-1 / AD-3), else their own. */
export async function houseNameOf(prisma: Pick<PrismaService, 'editorVerificationRequest' | 'account'>, editorId: string): Promise<string> {
  const [house, me] = await Promise.all([
    prisma.editorVerificationRequest.findFirst({ where: { accountId: editorId, status: 'approved' }, orderBy: { decidedAt: 'desc' }, select: { houseName: true } }),
    prisma.account.findUnique({ where: { id: editorId }, select: { displayName: true } }),
  ]);
  return house?.houseName ?? me?.displayName ?? '';
}

/** A vitrine slot shows only a public work whose group grants « promotion » (CS-11), like the catalogue rail. */
const PROMOTABLE = { ...PUBLIC_CONTENT, ...rightsAllowWhere('promotion') };
const SLOT_WORK = { id: true, slug: true, title: true, coverImage: true } as const;
/** The catalogue card's columns (`mapToCard`). */
const CARD_WORK = { id: true, slug: true, title: true, genre: true, chapterCount: true, likeCount: true, complete: true, format: true, coverImage: true, audienceRating: true } as const;

/** PE-1. Verification itself is AD-3's admin action; an editor (or, Task 26, a member) can only ask. */
@Injectable()
export class EditeurService {
  constructor(private readonly prisma: PrismaService) {}

  /** Role + flag always come from the DB, never the client. A live editor or (Task 26) member account passes; staff never
   *  ask (they do not need the space). `verified` counts for an editor only: a member's stale flag means nothing. */
  private async requester(accountId: string) {
    const a = await this.prisma.account.findUnique({ where: { id: accountId }, select: { role: true, verified: true, deletedAt: true } });
    if (!a || a.deletedAt || (a.role !== 'editor' && a.role !== 'utilisateur')) throw new ForbiddenException();
    return { verified: a.role === 'editor' && a.verified };
  }

  async access(accountId: string): Promise<EditorAccessDto> {
    const a = await this.requester(accountId);
    const last = await this.prisma.editorVerificationRequest.findFirst({ where: { accountId }, orderBy: { createdAt: 'desc' } });
    return { verified: a.verified, request: last ? toDto(last) : null };
  }

  async request(accountId: string, dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    const a = await this.requester(accountId);
    if (a.verified) throw new ConflictException('Compte déjà vérifié');
    try {
      const row = await this.prisma.editorVerificationRequest.create({
        data: { accountId, houseName: dto.houseName.trim(), website: dto.website?.trim() || null, message: dto.message?.trim() || null },
      });
      return toDto(row);
    } catch (e) {
      // the partial unique index: one pending request per account
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Une demande est déjà en attente');
      throw e;
    }
  }

  /** P22 « Votre vitrine »: the verified editor's own slots (the route is verified-editor only). */
  async vitrine(editorId: string): Promise<EditorVitrineResponse> {
    const rows = await this.prisma.editorPick.findMany({
      where: { editorId, work: PROMOTABLE }, orderBy: { order: 'asc' }, take: EDITOR_VITRINE_SLOTS, select: { order: true, work: { select: SLOT_WORK } },
    });
    return { slots: rows.map((r) => ({ workId: r.work.id, slug: r.work.slug, title: r.work.title, cover: r.work.coverImage })) };
  }

  /** « Remplacer un emplacement » / « Retirer de la vitrine »: the complete new set, written in one transaction. */
  async setVitrine(editorId: string, workIds: string[]): Promise<EditorVitrineResponse> {
    if (workIds.length > EDITOR_VITRINE_SLOTS) throw new BadRequestException(`La vitrine compte ${EDITOR_VITRINE_SLOTS} emplacements.`);
    if (new Set(workIds).size !== workIds.length) throw new BadRequestException('Une série n’occupe qu’un emplacement.');
    const works = workIds.length ? await this.prisma.work.findMany({ where: { id: { in: workIds }, ...PROMOTABLE }, select: SLOT_WORK }) : [];
    if (works.length !== workIds.length) throw new NotFoundException('Cette série est introuvable.');
    const house = await houseNameOf(this.prisma, editorId);
    const byId = new Map(works.map((w) => [w.id, w]));
    await this.prisma.$transaction(async (tx) => {
      await tx.editorPick.deleteMany({ where: { editorId } });
      if (workIds.length) {
        await tx.editorPick.createMany({ data: workIds.map((workId, order) => ({ editorId, workId, order, blurb: `« ${byId.get(workId)!.title} » repéré par ${house}` })) });
      }
    });
    return { slots: workIds.map((id) => byId.get(id)!).map((w) => ({ workId: w.id, slug: w.slug, title: w.title, cover: w.coverImage })) };
  }

  /** Task 24 « À repérer »: the publisher's own picks, newest first, as catalogue cards. A pick that stopped being scoutable
   *  (revoked, unpublished, withdrawn from the editor space) drops out of the list and its count, like everywhere else. */
  async scouted(editorId: string, page?: string): Promise<CatalogResponse> {
    const p = Math.max(1, Number.parseInt(page ?? '', 10) || 1);
    const where = { editorId, work: SCOUTABLE };
    const [rows, total] = await Promise.all([
      this.prisma.scoutedWork.findMany({ where, orderBy: [{ addedAt: 'desc' }, { id: 'desc' }], skip: (p - 1) * CATALOG_PAGE_SIZE, take: CATALOG_PAGE_SIZE, select: { work: { select: CARD_WORK } } }),
      this.prisma.scoutedWork.count({ where }),
    ]);
    return { items: rows.map((r) => mapToCard(r.work)), total, page: p, pageSize: CATALOG_PAGE_SIZE, totalPages: Math.ceil(total / CATALOG_PAGE_SIZE) };
  }

  async isScouted(editorId: string, workId: string): Promise<boolean> {
    return (await this.prisma.scoutedWork.count({ where: { editorId, workId } })) > 0;
  }

  /** Idempotent: a second add is a no-op. Only a scoutable work (public, open to the editor space). */
  async scout(editorId: string, workId: string): Promise<void> {
    const work = await this.prisma.work.findFirst({ where: { id: workId, ...SCOUTABLE }, select: { id: true } });
    if (!work) throw new NotFoundException('Cette série ne peut pas être ajoutée à À repérer.');
    await this.prisma.scoutedWork.upsert({ where: { editorId_workId: { editorId, workId } }, create: { editorId, workId }, update: {} });
  }

  /** Idempotent, scoped to the caller. */
  async unscout(editorId: string, workId: string): Promise<void> {
    await this.prisma.scoutedWork.deleteMany({ where: { editorId, workId } });
  }
}
