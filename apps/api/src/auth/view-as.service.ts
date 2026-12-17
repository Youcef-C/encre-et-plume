import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { viewAsKey } from './session-token';
import type { ViewAsContext } from './guards/session.guard';

/** Task 25: the mode lasts at most 60 minutes (the Redis TTL, and the stored expiry re-checked on every request). */
export const VIEW_AS_TTL_S = 60 * 60;

type Client = { ip?: string | null; userAgent?: string | null };
type EndReason = 'stop' | 'logout' | 'expired' | 'revoked';
interface Stored {
  adminId: string;
  targetId: string;
  expiresAt: number;
}

/**
 * Task 25 « Voir en tant que »: an admin browses the site as one account, read-only. The mode is server state keyed by
 * the admin's session (`view-as:<jti>` in Redis), never a client claim; ViewAsGuard resolves it on every request against
 * the admin's live role and refuses every write. Start and end go to the action log.
 */
@Injectable()
export class ViewAsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  /** Any existing, non-deleted account except admin accounts and the admin themself. Logged first: no log, no mode. */
  async start(adminId: string, jti: string | undefined, targetId: string, client: Client): Promise<void> {
    if (!jti) throw new ForbiddenException(); // every session token carries one (AuthService.signToken)
    if (targetId === adminId) throw new BadRequestException('Vous ne pouvez pas consulter le site en tant que vous-même.');
    const target = await this.prisma.account.findUnique({ where: { id: targetId }, select: { role: true, deletedAt: true } });
    if (!target || target.deletedAt) throw new NotFoundException('Compte introuvable.');
    if (target.role === 'admin') throw new ForbiddenException('Un compte admin ne peut pas être consulté.');

    const expiresAt = Date.now() + VIEW_AS_TTL_S * 1000;
    await this.actionLog.recordOrFail({
      actorId: adminId,
      action: 'admin_view_as_start',
      targetType: 'account',
      targetId,
      metadata: { expiresAt: new Date(expiresAt).toISOString() },
      ...client,
    });
    const value: Stored = { adminId, targetId, expiresAt };
    await this.redis.setOrThrow(viewAsKey(jti), JSON.stringify(value), VIEW_AS_TTL_S);
  }

  /** « Quitter » and logout. A no-op outside the mode. */
  async stop(jti: string | undefined, reason: 'stop' | 'logout', client: Client): Promise<void> {
    if (!jti) return;
    const raw = await this.redis.getOrThrow(viewAsKey(jti));
    if (raw) await this.end(jti, raw, reason, client);
  }

  /**
   * The mode of this session, or null. Ends it (and logs the end) once it expired, the admin lost the role, or the
   * target can no longer be viewed. Strict Redis read: an outage rethrows, so ViewAsGuard can fail a write closed.
   */
  async resolve(jti: string, realAccountId: string): Promise<ViewAsContext | null> {
    const raw = await this.redis.getOrThrow(viewAsKey(jti));
    if (!raw) return null;
    const s = JSON.parse(raw) as Stored;
    if (s.adminId !== realAccountId) return null; // not this token's mode (cannot happen with a real jti; never swap on it)
    if (Date.now() >= s.expiresAt) {
      await this.end(jti, raw, 'expired');
      return null;
    }
    const rows = await this.prisma.account.findMany({
      where: { id: { in: [s.adminId, s.targetId] } },
      select: { id: true, role: true, deletedAt: true, displayName: true },
    });
    const admin = rows.find((r) => r.id === s.adminId);
    const target = rows.find((r) => r.id === s.targetId);
    if (!admin || admin.role !== 'admin' || admin.deletedAt || !target || target.deletedAt || target.role === 'admin') {
      await this.end(jti, raw, 'revoked');
      return null;
    }
    return { jti, adminId: s.adminId, adminName: admin.displayName, targetId: s.targetId };
  }

  /** Whoever removes the key writes the end line: two concurrent ends log once. Best-effort log: ending never fails. */
  private async end(jti: string, raw: string, reason: EndReason, client: Client = {}): Promise<void> {
    if (!(await this.redis.delIfEquals(viewAsKey(jti), raw))) return;
    const s = JSON.parse(raw) as Stored;
    await this.actionLog.record({ actorId: s.adminId, action: 'admin_view_as_end', targetType: 'account', targetId: s.targetId, metadata: { reason }, ...client });
  }
}
