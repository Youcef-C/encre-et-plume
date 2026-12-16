import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ADMIN_BULK_REASON_MIN, type AdminBulkResult } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AccountsService } from './accounts.service';
import { SanctionsService } from './sanctions.service';
import { activeSanction } from './sanction';
import type { BulkUsersDto } from './dto/bulk-users.dto';

const NONE_ACTIVE = { warning: 'Aucun avertissement actif', suspension: 'Aucune suspension active', ban: 'Aucun bannissement actif' } as const;
const LEVEL = { warn: 'warning', suspend: 'suspension', ban: 'ban' } as const;
/** « 1 avertissement sur 2 levé » */
const LIFTED = { warning: ['avertissement', 'levé'], suspension: ['suspension', 'levée'], ban: ['bannissement', 'levé'] } as const;

/** A row the batch skips on purpose: reported, never processed. */
class Skip extends Error {}

/**
 * AD-6: POST /admin/users/bulk. One person at a time through the existing services, so each row gets its own
 * guards, notice and trigger-mirrored action-log entry (nothing is logged again here). A row that fails is
 * reported with its reason and the batch goes on.
 */
@Injectable()
export class AdminUsersBulkService {
  private readonly logger = new Logger(AdminUsersBulkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sanctions: SanctionsService,
    private readonly accounts: AccountsService,
  ) {}

  async run(actorId: string, dto: BulkUsersDto): Promise<AdminBulkResult> {
    const ids = [...new Set(dto.ids)];
    const reason = dto.reason?.trim();
    if (dto.action !== 'role' && (reason?.length ?? 0) < ADMIN_BULK_REASON_MIN) throw new BadRequestException('Indiquez un motif de 3 caractères au moins.');
    // Two reads for the whole batch, not two per row.
    const roles = new Map((await this.prisma.account.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, role: true } })).map((a) => [a.id, a.role]));
    const toLift = new Map<string, string[]>();
    if (dto.action === 'lift') {
      const rows = await this.prisma.sanction.findMany({ where: { userId: { in: ids }, type: dto.liftType, ...activeSanction() }, select: { id: true, userId: true } });
      for (const s of rows) toLift.set(s.userId!, [...(toLift.get(s.userId!) ?? []), s.id]);
    }

    const result: AdminBulkResult = { done: 0, failed: [] };
    for (const id of ids) {
      try {
        if (id === actorId) throw new Skip('Votre propre compte');
        const role = roles.get(id);
        if (!role) throw new NotFoundException('Compte introuvable.');
        if (role === 'admin') throw new Skip('Compte administrateur');
        if (dto.action === 'role') await this.accounts.updateRole(id, dto.role!, actorId, reason);
        else if (dto.action === 'lift') {
          const sanctionIds = toLift.get(id);
          if (!sanctionIds) throw new Skip(NONE_ACTIVE[dto.liftType!]);
          await this.liftEach(actorId, sanctionIds, reason!, dto.liftType!);
        } else {
          await this.sanctions.issue(actorId, id, { level: LEVEL[dto.action], reason: reason!, ...(dto.action === 'suspend' ? { durationHours: dto.durationHours } : {}) });
        }
        result.done++;
      } catch (e) {
        result.failed.push({ id, reason: this.reasonOf(e, dto.action) });
      }
    }
    return result;
  }

  /**
   * A person may hold several active sanctions of the type (warnings never end): each is lifted on its own, so one
   * failure never stops the others. One already lifted by someone else meanwhile (404/409) counts as lifted.
   */
  private async liftEach(actorId: string, sanctionIds: string[], reason: string, type: keyof typeof LIFTED): Promise<void> {
    let lifted = 0;
    let firstError: unknown;
    for (const sid of sanctionIds) {
      try {
        await this.sanctions.lift(actorId, sid, reason);
        lifted++;
      } catch (e) {
        if (e instanceof ConflictException || e instanceof NotFoundException) lifted++;
        else firstError ??= e;
      }
    }
    if (lifted === sanctionIds.length) return;
    const n = sanctionIds.length;
    const [noun, verb] = LIFTED[type];
    const plural = lifted > 1 ? 's' : '';
    const why = this.reasonOf(firstError, 'lift');
    throw new Skip(n === 1 ? why : `${lifted} ${noun}${plural} sur ${n} ${verb}${plural} : ${why}`);
  }

  /** The reason reported for a row: our own skips and HTTP errors say why; anything else is logged, never shown. */
  private reasonOf(e: unknown, action: string): string {
    if (e instanceof Skip || e instanceof HttpException) return e.message;
    this.logger.error(`bulk ${action} failed for one account: ${(e as Error).message}`);
    return 'Erreur inattendue.';
  }
}
