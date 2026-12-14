import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { BanRequest, UnbanRequest } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { PUBLIC_LIST_CACHES } from '../moderation/visibility';
import { applyBan, applyUnban, type BanResult } from './ban';

/** AD-6: POST /admin/users/:id/ban and /unban. The decision is one transaction (ban.ts); the caches and the e-mail follow it, best-effort. */
@Injectable()
export class BansService {
  private readonly logger = new Logger(BansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
  ) {}

  async ban(actorId: string, userId: string, dto: BanRequest): Promise<void> {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('Indiquez le motif du bannissement.');
    const result = await this.prisma.$transaction((tx) => applyBan(tx, this.redis, actorId, userId, { ...dto, reason }));
    await this.afterBan(result, reason);
  }

  async unban(actorId: string, userId: string, dto: UnbanRequest): Promise<void> {
    const reason = dto.reason?.trim() || null;
    const result = await this.prisma.$transaction((tx) => applyUnban(tx, this.redis, actorId, userId, reason));
    await this.sideEffects(result.workSlugs, () => this.email.send('account_unbanned', result.email, { displayName: result.displayName }));
  }

  /** After a committed ban (here or from a report decision): drop the caches that would keep serving the hidden content, tell the person. */
  async afterBan(r: BanResult, reason: string): Promise<void> {
    await this.sideEffects(r.workSlugs, () => this.email.send('account_banned', r.email, { displayName: r.displayName, reason }));
  }

  private async sideEffects(workSlugs: string[], notify: () => Promise<void>): Promise<void> {
    try {
      for (const slug of workSlugs) {
        await this.redis.del(`work:${slug}`);
        await this.redis.delByPattern(`work:${slug}:*`);
      }
      for (const pattern of PUBLIC_LIST_CACHES) await this.redis.delByPattern(pattern);
      await notify();
    } catch (e) {
      this.logger.error(`ban side effects failed: ${(e as Error).message}`); // the decision is committed and audited
    }
  }
}
