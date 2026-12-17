import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, PublisherHouse } from '@prisma/client';
import type {
  HouseNameDecisionRequest,
  MediaVariants,
  PublisherHouseDto,
  PublisherHouseResponse,
  UpdatePublisherHouseRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ActionLogService } from '../action-log/action-log.service';
import { viewingAs } from '../observability/request-context';

const NO_HOUSE = "Les comptes admin n'ont pas de maison.";

/** The one rule for a shown house name (Task 35): the house's own name, else the approved request's. */
export const shownHouseName = (house: { name: string } | null | undefined, approvedRequestName: string | null | undefined): string | null =>
  house ? house.name : (approvedRequestName ?? null);

/** An editor's maison wherever the API shows or snapshots it (contracts, branded contests, the vitrine): else their own name. */
export async function houseNameOf(prisma: Pick<PrismaService, 'publisherHouse' | 'editorVerificationRequest' | 'account'>, editorId: string): Promise<string> {
  const house = await prisma.publisherHouse.findUnique({ where: { accountId: editorId } });
  if (house) return house.name;
  const [req, me] = await Promise.all([
    prisma.editorVerificationRequest.findFirst({ where: { accountId: editorId, status: 'approved' }, orderBy: { decidedAt: 'desc' }, select: { houseName: true } }),
    prisma.account.findUnique({ where: { id: editorId }, select: { displayName: true } }),
  ]);
  return shownHouseName(null, req?.houseName) ?? me?.displayName ?? '';
}

/** PE-1 « Votre vitrine »: a slot's line in the « Sélection éditeur » rail. */
export const vitrineBlurb = (title: string, house: string) => `« ${title} » repéré par ${house}`;

/** Approving an access request (member request or admin add) founds the house, or renames it, in the decision's transaction. */
export function foundHouse(tx: Prisma.TransactionClient, accountId: string, name: string, website: string | null) {
  return tx.publisherHouse.upsert({
    where: { accountId },
    create: { accountId, name, website },
    update: { name, ...(website ? { website } : {}), pendingName: null, pendingNameAt: null },
  });
}

const toDto = (h: PublisherHouse): PublisherHouseDto => ({
  name: h.name, website: h.website, description: h.description, logoUrl: h.logoUrl,
  pendingName: h.pendingName, pendingNameAt: h.pendingNameAt?.toISOString() ?? null,
});

/**
 * Task 35 « Ma maison ». The publisher edits the site, the presentation and the logo directly; a new name waits for an
 * admin, whose decision (one transaction: the name, the vitrine lines, the action log) is notified to the publisher.
 */
@Injectable()
export class PublisherHouseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly actionLog: ActionLogService,
  ) {}

  /** The route lets a verified publisher or an admin in. An admin has no house; a publisher flagged before houses existed gets one. */
  private async houseOf(accountId: string): Promise<PublisherHouse | null> {
    const row = await this.prisma.publisherHouse.findUnique({ where: { accountId } });
    if (row) return row;
    const a = await this.prisma.account.findUnique({ where: { id: accountId }, select: { role: true } });
    if (a?.role !== 'editor') return null;
    const name = await houseNameOf(this.prisma, accountId);
    // Task 25: an admin viewing the site as the publisher only reads: the house shows, its row waits for the publisher.
    if (viewingAs()) return { id: '', accountId, name, website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null, createdAt: new Date(), updatedAt: new Date() };
    return this.prisma.publisherHouse.upsert({ where: { accountId }, create: { accountId, name }, update: {} });
  }

  private async mine(accountId: string): Promise<PublisherHouse> {
    const h = await this.houseOf(accountId);
    if (!h) throw new NotFoundException(NO_HOUSE);
    return h;
  }

  async get(accountId: string): Promise<PublisherHouseResponse> {
    const h = await this.houseOf(accountId);
    return { house: h ? toDto(h) : null };
  }

  async update(accountId: string, dto: UpdatePublisherHouseRequest): Promise<PublisherHouseResponse> {
    const h = await this.mine(accountId);
    const website = dto.website?.trim() || null;
    // The DTO already checks it; the site is rendered as a link (admin list), so the write refuses anything but https.
    if (website && !/^https:\/\//i.test(website)) throw new BadRequestException('Le site doit commencer par https://');
    let logoUrl: string | null | undefined;
    if (dto.logoMediaId) {
      const m = await this.media.getForOwner(accountId, dto.logoMediaId); // 404 / 403 for someone else's file
      if (m.kind !== 'house_logo') throw new BadRequestException('Ce fichier n’est pas un logo.');
      if (m.status !== 'ready') throw new ConflictException('Le logo est encore en cours de traitement.');
      logoUrl = (m.variants as MediaVariants).web ?? null;
    } else if (dto.logoMediaId === null) logoUrl = null;

    const row = await this.prisma.publisherHouse.update({
      where: { id: h.id },
      data: {
        ...(dto.website !== undefined && { website }),
        ...(dto.description !== undefined && { description: dto.description?.trim() || null }),
        ...(logoUrl !== undefined && { logoUrl }),
      },
    });
    // Like the avatar: the column first, then the older files (best-effort; never a dangling URL).
    if (logoUrl !== undefined) await this.media.deleteOwnerAvatarMedia(accountId, dto.logoMediaId ?? undefined, 'house_logo').catch(() => {});
    return { house: toDto(row) };
  }

  /** A new request replaces a waiting one; the admin decides on the name they see (see decideName). */
  async requestNameChange(accountId: string, raw: string): Promise<PublisherHouseResponse> {
    const name = raw.trim();
    if (!name) throw new BadRequestException('Indiquez le nouveau nom.');
    const h = await this.mine(accountId);
    if (name === h.name) throw new BadRequestException("C'est déjà le nom de votre maison.");
    const row = await this.prisma.publisherHouse.update({ where: { id: h.id }, data: { pendingName: name, pendingNameAt: new Date() } });
    return { house: toDto(row) };
  }

  async cancelNameChange(accountId: string): Promise<PublisherHouseResponse> {
    const h = await this.mine(accountId);
    const row = await this.prisma.publisherHouse.update({ where: { id: h.id }, data: { pendingName: null, pendingNameAt: null } });
    return { house: toDto(row) };
  }

  /**
   * The admin's « Valider » / « Refuser ». The conditional update re-reads the waiting name inside the transaction: if
   * it is no longer the one the admin saw (cancelled, replaced, or decided by someone else), nothing is written: 409.
   */
  async decideName(accountId: string, actorId: string, dto: HouseNameDecisionRequest): Promise<PublisherHouseResponse> {
    const approve = dto.decision === 'approve';
    const reason = dto.reason?.trim() || null;
    if (!approve && !reason) throw new BadRequestException('Un motif est requis pour refuser.');

    const row = await this.prisma.$transaction(async (tx) => {
      const before = await tx.publisherHouse.findUnique({ where: { accountId } });
      if (!before) throw new NotFoundException('Maison introuvable.');
      const { count } = await tx.publisherHouse.updateMany({
        where: { accountId, pendingName: dto.name },
        data: { ...(approve && { name: dto.name }), pendingName: null, pendingNameAt: null },
      });
      if (!count) throw new ConflictException('Cette demande de changement de nom a changé entre-temps. Rechargez la liste.');
      if (approve) {
        // ponytail: at most EDITOR_VITRINE_SLOTS rows, one update each.
        const picks = await tx.editorPick.findMany({ where: { editorId: accountId }, select: { id: true, work: { select: { title: true } } } });
        for (const p of picks) await tx.editorPick.update({ where: { id: p.id }, data: { blurb: vitrineBlurb(p.work.title, dto.name) } });
      }
      await this.actionLog.recordOrFail(
        { actorId, action: 'house_name_decided', targetType: 'account', targetId: accountId, metadata: { action: dto.decision, from: before.name, to: dto.name, ...(reason && { reason }) } },
        tx,
      );
      return tx.publisherHouse.findUniqueOrThrow({ where: { accountId } });
    });

    try {
      await this.notifications.create({
        recipientId: accountId,
        type: 'editor_verification',
        refId: row.id,
        sourceUserId: actorId,
        message: approve ? 'Le nouveau nom de votre maison est validé.' : `Le nouveau nom de votre maison est refusé : ${reason}`,
      });
    } catch {
      /* best-effort: the decision is saved */
    }
    return { house: toDto(row) };
  }
}
