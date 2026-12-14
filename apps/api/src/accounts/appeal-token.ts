import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';

const APPEAL_TOKEN_TTL = '90d';

/**
 * AD-13: a banned person has no session, so the sanction e-mail carries a signed link to the appeal page.
 * Signed with a DIFFERENT secret than the session cookie (a session JWT can never pass as an appeal token and
 * the reverse), scoped to ONE sanction. "One-time" is structural: one appeal per sanction (unique index).
 */
const secret = () => `${getJwtSecret()}:appeal`;

export function signAppealToken(jwt: Pick<JwtService, 'sign'>, sanctionId: string): string {
  return jwt.sign({ sid: sanctionId }, { secret: secret(), expiresIn: APPEAL_TOKEN_TTL });
}

export function verifyAppealToken(jwt: Pick<JwtService, 'verify'>, token: string): string {
  try {
    const p = jwt.verify<{ sid?: string }>(token, { secret: secret(), algorithms: ['HS256'] });
    if (p.sid) return p.sid;
  } catch {
    /* falls through */
  }
  throw new UnauthorizedException("Ce lien d'appel n'est plus valable.");
}

export const appealUrl = (jwt: Pick<JwtService, 'sign'>, sanctionId: string): string =>
  `${(process.env['WEB_ORIGIN'] ?? 'http://localhost:3000').split(',')[0].trim()}/sanctions/appel?token=${signAppealToken(jwt, sanctionId)}`;
