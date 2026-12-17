import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { VIEW_AS_READ_ONLY, VIEW_AS_READ_ONLY_MESSAGE } from '@encre-et-plume/shared';
import { ViewAsService } from '../view-as.service';
import { requestContext } from '../../observability/request-context';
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
    const store = requestContext.getStore();
    if (store) store.viewAs = { adminId: va.adminId, targetId: va.targetId };
    if (!safe && !VIEW_AS_WRITE_OK.test(req.path ?? '')) {
      throw new ForbiddenException({ statusCode: 403, message: VIEW_AS_READ_ONLY_MESSAGE, error: VIEW_AS_READ_ONLY });
    }
    return true;
  }
}
