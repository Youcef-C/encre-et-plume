import { BadRequestException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { QueueService } from '../queue/queue.service';
import { viewAsKey } from './session-token';
import type { ViewAsContext } from './guards/session.guard';

/** Task 25: the mode lasts at most 60 minutes (the Redis TTL, and the stored expiry re-checked on every request). */
export const VIEW_AS_TTL_S = 60 * 60;
/** Task 25 fix 3: the delayed `maintenance` job that writes the end row of a session nobody ended by a request. */
export const VIEW_AS_END_JOB = 'view-as-end';

type Client = { ip?: string | null; userAgent?: string | null };
type EndReason = 'stop' | 'logout' | 'expired' | 'revoked' | 'aborted';
interface Stored {
  adminId: string;
  targetId: string;
  expiresAt: number;
  /** One id per session: the start row, every end row and the end job carry it. */
  sid: string;
}
export interface ViewAsEndJob {
  jti: string;
  sid: string;
  adminId: string;
  targetId: string;
  startedAt: number;
  expiresAt: number;
}

const endRow = (s: Pick<Stored, 'adminId' | 'targetId' | 'sid'>, reason: EndReason, extra: Record<string, string> = {}) => ({
  actorId: s.adminId,
  action: 'admin_view_as_end' as const,
  targetType: 'account',
  targetId: s.targetId,
  metadata: { reason, sessionId: s.sid, ...extra },
});

/**
 * Task 25 « Voir en tant que »: an admin browses the site as one account, read-only. The mode is server state keyed by
 * the admin's session (`view-as:<jti>` in Redis), never a client claim; ViewAsGuard resolves it on every request against
 * the admin's live role and refuses every write. Start and end go to the action log (fix 3: every session gets its end
 * row, by a request or by the end job at the expiry).
 */
@Injectable()
export class ViewAsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
    private readonly queue: QueueService,
  ) {}

  /** Any existing, non-deleted account except admin accounts and the admin themself. Logged first: no log, no mode. */
  async start(adminId: string, jti: string | undefined, targetId: string, client: Client): Promise<void> {
    if (!jti) throw new ForbiddenException(); // every session token carries one (AuthService.signToken)
    if (targetId === adminId) throw new BadRequestException('Vous ne pouvez pas consulter le site en tant que vous-même.');
    const target = await this.prisma.account.findUnique({ where: { id: targetId }, select: { role: true, deletedAt: true } });
    if (!target || target.deletedAt) throw new NotFoundException('Compte introuvable.');
    if (target.role === 'admin') throw new ForbiddenException('Un compte admin ne peut pas être consulté.');

    const startedAt = Date.now();
    const value: Stored = { adminId, targetId, expiresAt: startedAt + VIEW_AS_TTL_S * 1000, sid: randomUUID() };
    await this.actionLog.recordOrFail({
      actorId: adminId,
      action: 'admin_view_as_start',
      targetType: 'account',
      targetId,
      metadata: { expiresAt: new Date(value.expiresAt).toISOString(), sessionId: value.sid },
      ...client,
    });
    try {
      const job: ViewAsEndJob = { jti, sid: value.sid, adminId, targetId, startedAt, expiresAt: value.expiresAt };
      await this.queue.enqueue('maintenance', VIEW_AS_END_JOB, job, { delayMs: VIEW_AS_TTL_S * 1000, idempotencyKey: `view-as-end-${value.sid}` });
      await this.redis.setOrThrow(viewAsKey(jti), JSON.stringify(value), VIEW_AS_TTL_S);
    } catch (err) {
      // The start row is written: close the pair (the end job, if queued, then finds this row and stays silent).
      await this.actionLog.record({ ...endRow(value, 'aborted'), ...client });
      throw err;
    }
  }

  /** « Quitter » and logout. A no-op outside the mode; never « done » while the mode is still stored. */
  async stop(jti: string | undefined, reason: 'stop' | 'logout', client: Client): Promise<void> {
    if (!jti) return;
    const raw = await this.redis.getOrThrow(viewAsKey(jti));
    if (!raw || (await this.end(jti, raw, reason, client))) return;
    // Not deleted: someone else ended it (fine), or the delete failed (Redis) and the mode is still on.
    if ((await this.redis.getOrThrow(viewAsKey(jti))) === raw) throw new ServiceUnavailableException('Impossible de quitter pour le moment, réessayez.');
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
    return { jti, adminId: s.adminId, adminName: admin.displayName, targetId: s.targetId, until: new Date(s.expiresAt).toISOString() };
  }

  /** Whoever removes the key writes the end line: two concurrent ends log once. Best-effort log: ending never fails. */
  private async end(jti: string, raw: string, reason: EndReason, client: Client = {}): Promise<boolean> {
    if (!(await this.redis.delIfEquals(viewAsKey(jti), raw))) return false;
    await this.actionLog.record({ ...endRow(JSON.parse(raw) as Stored, reason), ...client });
    return true;
  }
}

/**
 * Task 25 fix 3 (the `view-as-end` job, at the expiry): the end row of a session that ended without a request (60-minute
 * expiry, the admin demoted or banned, the session revoked or reset elsewhere). Once per session: a mode still stored is
 * compare-and-deleted (the deleter logs); otherwise it is logged only if no end row carries its id.
 * Fail-closed write: a failure retries the job (the id check keeps it idempotent).
 */
export async function closeViewAsSession(
  deps: { prisma: Pick<PrismaService, 'userActionLog' | 'account'>; redis: Pick<RedisService, 'getOrThrow' | 'delIfEquals'>; actionLog: Pick<ActionLogService, 'recordOrFail'> },
  job: ViewAsEndJob,
): Promise<void> {
  const raw = await deps.redis.getOrThrow(viewAsKey(job.jti));
  const deleted = !!raw && (JSON.parse(raw) as Stored).sid === job.sid && (await deps.redis.delIfEquals(viewAsKey(job.jti), raw));
  // Not deleted here: the mode is gone (ended by a request, which logged; its TTL lapsed, even between the read and the
  // delete; a Redis error). Log only if no end row carries this session: a rare duplicate beats a missing row.
  if (!deleted) {
    const logged = await deps.prisma.userActionLog.findFirst({
      where: { actorId: job.adminId, action: 'admin_view_as_end', metadata: { path: ['sessionId'], equals: job.sid } },
      select: { id: true },
    });
    if (logged) return;
  }
  // Why it ended: the session died or lost its admin power before the expiry, or the hour simply ran out.
  const admin = await deps.prisma.account.findUnique({ where: { id: job.adminId }, select: { role: true, deletedAt: true } });
  const [denied, banned, epoch] = await Promise.all([
    deps.redis.getOrThrow(`denylist:${job.jti}`),
    deps.redis.getOrThrow(`banned:${job.adminId}`),
    deps.redis.getOrThrow(`session-epoch-ms:${job.adminId}`),
  ]);
  const revoked = !admin || admin.role !== 'admin' || !!admin.deletedAt || !!denied || !!banned || (epoch !== null && Number(epoch) > job.startedAt);
  await deps.actionLog.recordOrFail(endRow(job, revoked ? 'revoked' : 'expired', { expiresAt: new Date(job.expiresAt).toISOString() }));
}
