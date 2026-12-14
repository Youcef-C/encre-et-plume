import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { EditorAccessDto, EditorVerificationRequestDto, EditorVerificationStatus } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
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

/** PE-1. Verification itself is AD-3's admin action; an editor can only ask. */
@Injectable()
export class EditeurService {
  constructor(private readonly prisma: PrismaService) {}

  /** Role + flag always come from the DB, never the client. Only an `editor` account passes. */
  private async editor(accountId: string) {
    const a = await this.prisma.account.findUnique({ where: { id: accountId }, select: { role: true, verified: true, deletedAt: true } });
    if (!a || a.deletedAt || a.role !== 'editor') throw new ForbiddenException();
    return a;
  }

  async access(accountId: string): Promise<EditorAccessDto> {
    const a = await this.editor(accountId);
    const last = await this.prisma.editorVerificationRequest.findFirst({ where: { accountId }, orderBy: { createdAt: 'desc' } });
    return { verified: a.verified, request: last ? toDto(last) : null };
  }

  async request(accountId: string, dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    const a = await this.editor(accountId);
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
}
