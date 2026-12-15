import { Logger } from '@nestjs/common';
import { webOrigin } from '../payments/payment-provider';

type Env = Record<string, string | undefined>;

/** The API's public origin, for the one-click unsubscribe URL (the same variable the web calls the API with). */
export const apiOrigin = (env: Env = process.env): string => (env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001').replace(/\/+$/, '');

const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\]|.*\.localhost)$/i;
const isPublicHttps = (value: string): boolean => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !LOCAL.test(u.hostname);
  } catch {
    return false;
  }
};

/**
 * F-16: in production the e-mails' links (the footer, /desabonnement, the List-Unsubscribe one-click URL) are built
 * from WEB_ORIGIN and NEXT_PUBLIC_API_URL. A missing, non-https or local one would ship localhost links in real
 * mail: refuse to boot instead, with one clear log line. Outside production, localhost is the norm.
 */
export function assertMailOrigins(env: Env = process.env): void {
  if (env['NODE_ENV'] !== 'production') return;
  const bad = [
    ['WEB_ORIGIN', env['WEB_ORIGIN'] && webOrigin(env)],
    ['NEXT_PUBLIC_API_URL', env['NEXT_PUBLIC_API_URL'] && apiOrigin(env)],
  ].filter(([, value]) => !value || !isPublicHttps(value));
  if (!bad.length) return;
  const message = `F-16: ${bad.map(([name, value]) => `${name} (${value ? `"${value}"` : 'missing'})`).join(' and ')} must be a public https origin in production: e-mail links and List-Unsubscribe are built from it`;
  new Logger('MailOrigins').error(message);
  throw new Error(message);
}
