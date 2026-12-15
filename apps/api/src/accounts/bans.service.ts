import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { BanRequest, UnbanRequest } from '@encre-et-plume/shared';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ContentModerationService } from '../moderation/content-moderation.service';
import { MessagingGateway } from '../messaging/messaging.gateway';
import { appealUrl } from './appeal-token';
import { applyBan, applyUnban, syncBanFlag, BAN_TX_OPTIONS, type BanResult, type Touched } from './ban';

/** AD-6: POST /admin/users/:id/ban and /unban. The decision is one transaction (ban.ts); sockets, caches and the e-mail follow it, best-effort. */
@Injectable()
export class BansService {
  private readonly logger = new Logger(BansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly content: ContentModerationService,
    private readonly gateway: MessagingGateway,
    private readonly jwt: JwtService,
    private readonly notifications: NotificationsService,
  ) {}

  async ban(actorId: string, userId: string, dto: BanRequest): Promise<void> {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('Indiquez le motif du bannissement.');
    const result = await this.guarded(userId, () => this.prisma.$transaction((tx) => applyBan(tx, this.redis, actorId, userId, { ...dto, reason }), BAN_TX_OPTIONS));
    await this.afterBan(userId, result, reason);
  }

  async unban(actorId: string, userId: string, dto: UnbanRequest): Promise<void> {
    const reason = dto.reason?.trim() || null;
    const result = await this.guarded(userId, () => this.prisma.$transaction((tx) => applyUnban(tx, this.redis, actorId, userId, reason), BAN_TX_OPTIONS));
    await this.notify(userId, 'Votre compte est de nouveau actif.', userId);
    await this.sideEffects(result.touched, () => this.email.send('account_unbanned', result.email, { displayName: result.displayName }));
  }

  /** Runs a ban transaction; when it is rejected (the flag was written inside it) the Redis flag is made to match the database again. */
  async guarded<T>(userId: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      await syncBanFlag(this.prisma, this.redis, userId);
      throw e;
    }
  }

  /** After a committed ban (here or from a report decision): end the sockets, drop the caches of what was hidden, tell the person. */
  async afterBan(userId: string, r: BanResult, reason: string): Promise<void> {
    try {
      await this.gateway.disconnectUser(userId);
    } catch (e) {
      this.logger.error(`ban socket disconnect failed: ${(e as Error).message}`); // the token check already refuses every new request
    }
    await this.notify(userId, 'Votre compte a été banni. Le motif et le lien pour faire appel figurent dans votre e-mail.', r.sanctionId);
    await this.sideEffects(r.touched, () => this.email.send('account_banned', r.email, { displayName: r.displayName, reason, appealUrl: appealUrl(this.jwt, r.sanctionId) })); // AD-13: the only way back for a person without a session
  }

  /** F-5 in-app notice next to the e-mail (stored for when the account is active again); best-effort. */
  private async notify(recipientId: string, message: string, refId: string): Promise<void> {
    try {
      await this.notifications.create({ recipientId, type: 'sanction', refId, message });
    } catch (e) {
      this.logger.error(`ban notification failed: ${(e as Error).message}`);
    }
  }

  async sideEffects(t: Touched, notify: () => Promise<void>): Promise<void> {
    try {
      await this.content.dropCaches('work', t.work);
      await this.content.dropCaches('illustration', t.illustration);
      for (const slug of t.reviewSlugs) await this.redis.del(`work:${slug}`);
      await notify();
    } catch (e) {
      this.logger.error(`ban side effects failed: ${(e as Error).message}`); // the decision is committed and audited
    }
  }
}
