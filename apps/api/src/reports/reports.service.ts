import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { CreateReportRequest, CreateReportResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { assertMayAccessTarget, findCommentTarget, parentNotDeleted } from '../comments/comment-target';
import { PUBLIC_CONTENT } from '../moderation/visibility';

/**
 * PUB-6 « Signaler ». One report model for every reportable target; AD-2 builds the moderation queue
 * on top of it. A repeat report of a target the reporter already has open returns that report.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ageGate: AgeGateService,
  ) {}

  async create(reporterId: string, dto: CreateReportRequest): Promise<CreateReportResponse> {
    const { targetType, targetId } = dto;
    if (targetType === 'profile' && targetId === reporterId) {
      throw new BadRequestException('Vous ne pouvez pas signaler votre propre profil.');
    }
    const snapshot = await this.resolveTarget(targetType, targetId, reporterId);
    if (!snapshot) throw new NotFoundException('Ce contenu est introuvable.');

    const findOpen = () =>
      this.prisma.report.findFirst({
        where: { reporterId, targetType, targetId, status: { in: ['queued', 'reviewing'] } },
        select: { id: true, status: true },
      });
    const open = await findOpen();
    if (open) return { reportId: open.id, status: open.status };

    try {
      const row = await this.prisma.report.create({
        data: { targetType, targetId, reporterId, reason: dto.reason, details: dto.details?.trim() || null, ...snapshot },
        select: { id: true, status: true },
      });
      return { reportId: row.id, status: row.status };
    } catch (e) {
      // A double submit lost the race on the partial unique index: return the winner.
      if ((e as { code?: string }).code !== 'P2002') throw e;
      const winner = await findOpen();
      if (!winner) throw e;
      return { reportId: winner.id, status: winner.status };
    }
  }

  /** The target if it is reportable, as the snapshot AD-2's queue keeps after the target is deleted. */
  private async resolveTarget(type: CreateReportRequest['targetType'], id: string, reporterId: string): Promise<TargetSnapshot | null> {
    switch (type) {
      case 'work': {
        const w = await this.prisma.work.findFirst({
          where: { id, ...PUBLIC_CONTENT },
          select: { id: true, title: true, slug: true, creators: { orderBy: { order: 'asc' }, take: 2, select: { account: { select: { displayName: true } } } } },
        });
        return w && { targetTitle: w.title, targetPath: `/oeuvre/${w.slug}`, targetOwnerName: w.creators?.map((c) => c.account.displayName).join(', ') || null };
      }
      case 'illustration': {
        const i = await this.prisma.illustration.findFirst({
          where: { id, ...PUBLIC_CONTENT },
          select: { id: true, title: true, artistName: true },
        });
        return i && { targetTitle: i.title, targetPath: `/illustration/${i.id}`, targetOwnerName: i.artistName };
      }
      case 'profile': {
        const a = await this.prisma.account.findFirst({ where: { id, deletedAt: null }, select: { id: true, displayName: true, profileSlug: true } });
        return a && { targetTitle: a.displayName, targetPath: `/${a.profileSlug}`, targetOwnerName: null };
      }
      case 'comment': {
        // Reportable while it is visible on a public target; the snapshot keeps an excerpt for the queue.
        const c = await this.prisma.comment.findFirst({
          where: { id, status: 'visible', author: { deletedAt: null }, ...parentNotDeleted },
          select: { body: true, targetType: true, targetId: true, author: { select: { displayName: true } } },
        });
        const t = c && (await findCommentTarget(this.prisma, c.targetType, c.targetId));
        if (!c || !t) return null;
        await assertMayAccessTarget(this.prisma, t, this.ageGate, reporterId);
        const excerpt = c.body.length > 80 ? `${c.body.slice(0, 80)}…` : c.body;
        return { targetTitle: excerpt, targetPath: t.path, targetOwnerName: c.author.displayName };
      }
      case 'review': {
        // Reportable while it is visible on a public work and its author is not erased.
        const r = await this.prisma.review.findFirst({
          where: { id, status: 'visible', OR: [{ authorId: null }, { author: { deletedAt: null } }] },
          select: { text: true, authorName: true, workId: true, author: { select: { displayName: true } } },
        });
        const t = r && (await findCommentTarget(this.prisma, 'work', r.workId));
        if (!r || !t) return null;
        await assertMayAccessTarget(this.prisma, t, this.ageGate, reporterId);
        const excerpt = r.text.length > 80 ? `${r.text.slice(0, 80)}…` : r.text;
        return { targetTitle: excerpt || `Avis sur ${t.title}`, targetPath: t.path, targetOwnerName: r.author?.displayName ?? r.authorName };
      }
      case 'message': {
        // MC-10: a participant reports a message someone else sent. The snapshot keeps no text: staff read
        // the message in its conversation through AD-11, where every read is logged with this report as purpose.
        const m = await this.prisma.message.findFirst({
          where: { id, conversation: { participants: { some: { accountId: reporterId } } }, sender: { deletedAt: null } },
          select: { senderId: true, conversationId: true, sender: { select: { displayName: true } } },
        });
        if (m?.senderId === reporterId) throw new BadRequestException('Vous ne pouvez pas signaler votre propre message.');
        return m && { targetTitle: null, targetPath: `/admin/messages/${m.conversationId}`, targetOwnerName: m.sender.displayName };
      }
      default:
        return null;
    }
  }
}

interface TargetSnapshot {
  targetTitle: string | null;
  targetPath: string;
  targetOwnerName: string | null;
}
