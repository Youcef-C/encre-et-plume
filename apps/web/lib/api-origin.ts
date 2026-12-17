// The API origin the browser calls. In dev the app is opened on several addresses (localhost, the
// LAN IP from a phone, the Mac's .local name) while NEXT_PUBLIC_API_URL names one of them. The
// session cookie is SameSite=Lax, so an API on a different address is another site to the browser:
// it drops the cookie and the login never sticks. A local API therefore follows the page's address.
// Production builds and public hosts are left alone.
const LOCAL_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+(\.[a-z0-9-]+)*\.local)$/i;

export function apiOriginFor(configured: string, pageHostname: string | undefined): string {
  if (!pageHostname) return configured;
  const url = new URL(configured);
  if (!LOCAL_HOST.test(url.hostname) || !LOCAL_HOST.test(pageHostname)) return configured;
  url.hostname = pageHostname;
  return url.href.replace(/\/$/, '');
}

export const API_ORIGIN = apiOriginFor(
  (process.env.NEXT_PUBLIC_API_URL as string | undefined) ?? 'http://localhost:3001',
  process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' ? window.location.hostname : undefined,
);
