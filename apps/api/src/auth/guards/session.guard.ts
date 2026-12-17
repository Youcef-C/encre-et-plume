import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { RedisService } from '../../redis/redis.service';
import { verifySessionToken } from '../session-token';

// Avoid circular import: SessionStore lives in SecurityModule (which imports AuthModule).
// We use a structural interface to decouple the types.
interface SessionStoreApi {
  touch(accountId: string, jti: string, userAgent: string | null, ip: string | null): Promise<void>;
}

export type AuthRequest = Request & {
  accountId: string;
  jti?: string;
  tokenExp?: number;
  /**
   * B-5: set by OptionalSessionGuard when it could NOT resolve the caller's identity because Redis
   * was unavailable — as opposed to the caller genuinely being a visitor. The two are indistinguishable
   * downstream (`accountId` is undefined either way), and AgeGateService lets visitors through by
   * design, so without this flag a Redis blip silently downgrades a signed-in minor to a visitor.
   */
  identityDegraded?: boolean;
  /** Task 25: set by the global ViewAsGuard while this session's admin views the site as `targetId` (read-only). */
  viewAs?: ViewAsContext;
  /** Task 25: the signed-in admin while `accountId` is the account they view as; for logs and the mode's own routes. */
  realAccountId?: string;
};

export interface ViewAsContext {
  jti: string;
  adminId: string;
  adminName: string;
  targetId: string;
  /** When the mode ends on its own (ISO). */
  until: string;
}

/**
 * Task 25: the identity the handlers see. In the « Voir en tant que » mode every read handler serves the target
 * unchanged, the admin staying on `realAccountId`. Only the mode of THIS token counts (same jti, same admin).
 */
export function bindIdentity(req: AuthRequest, verified: { accountId: string; jti?: string }): void {
  const va = req.viewAs;
  if (va && va.jti === verified.jti && va.adminId === verified.accountId) {
    req.accountId = va.targetId;
    req.realAccountId = verified.accountId;
  } else {
    req.accountId = verified.accountId;
  }
}

// Module-scoped, NOT an instance field: several feature modules re-provide SessionGuard
// locally, so multiple instances enforce requests. SecurityModule.onModuleInit() wires the
// store on ONE instance — module scope makes the wiring visible to all of them.
let sharedSessionStore: SessionStoreApi | undefined;

// AD-13: a suspended account signs in but is read-only. Reads pass; these write routes stay open (sign out, security,
// support, the sanction notice and appeal, RGPD export/erasure), everything else answers 403 until the end date.
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Protective actions stay open too (blocks, sessions, password, 2FA, notification settings), and only the support TICKETS
// of /support: its tiers and goals are paid-content writes.
const SUSPENDED_WRITE_OK = /^\/(auth|support\/tickets|me\/(sanctions|data-export|account|blocks|sessions|password|2fa|notification-preferences))(\/|$)/;

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
  ) {}

  /** F-18: called by SecurityModule.onModuleInit() to wire the session index. @Optional via setter. */
  setSessionStore(store: SessionStoreApi): void {
    sharedSessionStore = store;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const token = req.cookies?.['ep_session'] as string | undefined;
    if (!token) throw new UnauthorizedException();

    // Shared with the MC-9 WS gateway: HS256 verify + denylist + session-epoch checks.
    // Returns null → 401; a Redis outage propagates (M3 fail-closed) exactly as before.
    const verified = await verifySessionToken(this.jwt, this.redis, token);
    if (!verified) throw new UnauthorizedException();

    if (!SAFE_METHODS.has(req.method) && !SUSPENDED_WRITE_OK.test(req.path ?? '')) {
      const until = await this.redis.getOrThrow(`suspended:${verified.accountId}`); // strict: an outage never lets a write through
      if (until !== null) {
        const date = new Date(parseInt(until, 10)).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });
        throw new ForbiddenException({ statusCode: 403, message: `Votre compte est suspendu jusqu'au ${date}.`, error: 'ACCOUNT_SUSPENDED' });
      }
    }

    bindIdentity(req, verified);
    req.jti = verified.jti;
    req.tokenExp = verified.tokenExp;

    // F-18: best-effort session index touch (always the signed-in account's own session, never a viewed one) — never blocks auth on failure.
    if (sharedSessionStore && verified.jti) {
      const ua = req.headers['user-agent'] ?? null;
      sharedSessionStore.touch(verified.accountId, verified.jti, ua, req.ip ?? null).catch(() => {});
    }

    return true;
  }
}
