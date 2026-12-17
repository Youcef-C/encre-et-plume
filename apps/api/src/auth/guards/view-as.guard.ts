import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  VIEW_AS_PRIVATE_FILE,
  VIEW_AS_PRIVATE_FILE_MESSAGE,
  VIEW_AS_PRIVATE_MESSAGES,
  VIEW_AS_PRIVATE_MESSAGES_MESSAGE,
  VIEW_AS_READ_ONLY,
  VIEW_AS_READ_ONLY_MESSAGE,
  VIEW_AS_SECURITY_DATA,
  VIEW_AS_SECURITY_DATA_MESSAGE,
} from '@encre-et-plume/shared';
import { ViewAsService } from '../view-as.service';
import { requestContext, viewingAs } from '../../observability/request-context';
import { SAFE_METHODS, type AuthRequest } from './session.guard';

/** The only writes the mode lets through: leaving it, and signing out (which also ends it). Anchored, whole path. */
const VIEW_AS_WRITE_OK = /^\/(admin\/view-as\/stop|auth\/logout)\/?$/i;

/**
 * Task 25: GLOBAL (APP_GUARD), so it runs before every controller's own guards on every HTTP route, guarded or not.
 * When the request's session is in the « Voir en tant que » mode it marks the request (SessionGuard and
 * OptionalSessionGuard then bind the target as `accountId`, the admin as `realAccountId`) and the request context, and
 * answers 403 « Lecture seule » to every write. It never authenticates anyone itself: a missing or invalid token
 * passes through untouched to the route's own guards.
 */
@Injectable()
export class ViewAsGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly viewAs: ViewAsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true; // sockets: the gateways refuse a socket opened in the mode
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const token = req.cookies?.['ep_session'] as string | undefined;
    if (!token) return true;
    let payload: { sub: string; jti?: string };
    try {
      payload = this.jwt.verify(token, { algorithms: ['HS256'] });
    } catch {
      return true;
    }
    if (!payload.jti) return true;

    const safe = SAFE_METHODS.has(req.method);
    let va: Awaited<ReturnType<ViewAsService['resolve']>>;
    try {
      va = await this.viewAs.resolve(payload.jti, payload.sub);
    } catch (err) {
      if (safe) return true; // a read: the route's own guards fail closed on the same outage
      throw err; // a write is never let through unverified
    }
    if (!va) return true;

    req.viewAs = va;
    const readOnly = () => new ForbiddenException({ statusCode: 403, message: VIEW_AS_READ_ONLY_MESSAGE, error: VIEW_AS_READ_ONLY });
    // Fix round 2: the services' own checks (skipped side effects, the queue, the action log, private files) read the
    // mode from the request context. Without one they would be blind, so the request is refused (fail closed).
    const store = requestContext.getStore();
    if (!store) throw readOnly();
    store.viewAs = { adminId: va.adminId, targetId: va.targetId };
    if (!safe && !VIEW_AS_WRITE_OK.test(req.path ?? '')) throw readOnly();
    return true;
  }
}

/**
 * Task 25: what the mode never serves, even to read. Private messages and their attachments (AD-11: staff read them only
 * through « Surveillance des messages », a motive and a log line before every read), the person's private files
 * (receipts, credit notes, exports, private documents) and their security data (sessions, IPs, browsers, a pending
 * e-mail). Throws 403 in the mode, read from the request when there is one (fail closed), else the request context.
 */
export function refuseInViewAs(what: 'messages' | 'file' | 'security', req?: Pick<AuthRequest, 'viewAs'>): void {
  if (!req?.viewAs && !viewingAs()) return;
  const [message, error] =
    what === 'messages'
      ? [VIEW_AS_PRIVATE_MESSAGES_MESSAGE, VIEW_AS_PRIVATE_MESSAGES]
      : what === 'file'
        ? [VIEW_AS_PRIVATE_FILE_MESSAGE, VIEW_AS_PRIVATE_FILE]
        : [VIEW_AS_SECURITY_DATA_MESSAGE, VIEW_AS_SECURITY_DATA];
  throw new ForbiddenException({ statusCode: 403, message, error });
}

/** Task 25 fix 1: on every route that reads private messages (conversations, a thread, likers, a project chat, the Comptoir). */
@Injectable()
export class PrivateMessagesGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    refuseInViewAs('messages', context.switchToHttp().getRequest<AuthRequest>());
    return true;
  }
}
