/**
 * F-16 — Transactional e-mail catalog: the user-facing edges of the opt-out e-mails.
 *
 * E-mails themselves are not observable here (hermetic suite, no inbox: F-16 notes), the API unit specs cover each
 * template and trigger. This spec covers what a person and a mail client actually touch:
 *   F16-E2E-1  /parametres: « Nouveaux chapitres » has both channels; « Résumé d'activité hebdomadaire » is e-mail only,
 *              and turning it off persists across a reload
 *   F16-E2E-2  RFC 8058 one-click: POST <API>/unsubscribe/one-click?token=… with the form body a mail client sends
 *              turns that category's e-mails off (the in-app channel untouched)
 *   F16-E2E-2  …with an opaque token (no account id inside), read through the non-production dev seam
 *   F16-E2E-3  the one-click URL refuses a tampered token (400) and never unsubscribes on GET (link scanners)
 *   F16-E2E-4  responsive: the settings rows hold at 375 / 768 / 1280 with the new categories
 *
 * Hermetic: every test signs up a fresh account through the dev-latest verify seam.
 */

import { test, expect, type APIRequestContext } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

(function loadLocalEnv(): void {
  if (process.env['JWT_SECRET']) return;
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) {
      for (const line of readFileSync(candidate, 'utf8').split('\n')) {
        const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!m) continue;
        let v = m[2].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        if (!process.env[m[1]]) process.env[m[1]] = v;
      }
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
})();

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const PASSWORD = 'password123';

/** The opaque token an e-mail to this address would carry, through the non-production seam (ENABLE_DEV_AUTH_SEAMS). */
async function unsubscribeToken(request: APIRequestContext, email: string, type: string): Promise<string> {
  const res = await request.get(`${API}/unsubscribe/dev-token?email=${encodeURIComponent(email)}&type=${type}`);
  expect(res.ok(), `dev unsubscribe token ${res.status()}`).toBeTruthy();
  return ((await res.json()) as { token: string }).token;
}

function freshEmail(): string {
  return `qa_f16_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@test.com`;
}

async function signUpVerifyAndLogin(request: APIRequestContext, displayName: string): Promise<{ accountId: string; email: string }> {
  const email = freshEmail();
  const username = email.split('@')[0].replace(/[^a-z0-9-]/g, '-').slice(0, 28);
  const signup = await request.post(`${API}/auth/signup`, {
    data: { email, displayName, username, password: PASSWORD, birthdate: '1990-01-01', acceptCgu: true },
  });
  expect(signup.ok(), `signup ${signup.status()}`).toBeTruthy();
  let token: string | null = null;
  for (let i = 0; i < 10 && !token; i++) {
    const r = await request.get(`${API}/auth/verify-email/dev-latest?email=${encodeURIComponent(email)}`);
    if (r.ok()) token = ((await r.json()) as { token: string }).token;
    else await new Promise((res) => setTimeout(res, 300));
  }
  expect(token, 'dev-latest verify token').toBeTruthy();
  await request.post(`${API}/auth/verify-email/confirm`, { data: { token } });
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.ok(), `login ${login.status()}`).toBeTruthy();
  const me = (await (await request.get(`${API}/auth/me`)).json()) as { id: string };
  return { accountId: me.id, email };
}

type Row = { type: string; inApp: boolean; email: boolean };
async function preferences(request: APIRequestContext): Promise<Row[]> {
  const res = await request.get(`${API}/me/notification-preferences`);
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { preferences: Row[] }).preferences;
}

test('F16-E2E-1: the new categories in Paramètres; the e-mail-only digest turns off and stays off', async ({ page }) => {
  await signUpVerifyAndLogin(page.request, 'F16 Réglages');
  await page.goto('/parametres');
  const section = page.locator('details#notifications');
  await expect(section).toBeVisible({ timeout: 10_000 });

  await expect(section.getByRole('group', { name: 'Nouveaux chapitres' }).getByRole('switch')).toHaveCount(2);
  const digest = section.getByRole('group', { name: "Résumé d'activité hebdomadaire" });
  const only = digest.getByRole('switch', { name: "Résumé d'activité hebdomadaire, e-mail" });
  await expect(digest.getByRole('switch')).toHaveCount(1);
  await expect(only).toHaveAttribute('aria-checked', 'true'); // on by default

  await only.click();
  await expect(page.getByText('Préférences enregistrées.').first()).toBeVisible({ timeout: 8_000 });
  await page.reload();
  await expect(
    page.locator('details#notifications').getByRole('switch', { name: "Résumé d'activité hebdomadaire, e-mail" }),
  ).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
  expect((await preferences(page.request)).find((r) => r.type === 'digest')?.email).toBe(false);
});

test('F16-E2E-2: one-click unsubscribe (RFC 8058) turns that category off by e-mail, the app channel untouched', async ({ request, playwright }) => {
  const { accountId, email } = await signUpVerifyAndLogin(request, 'F16 Un clic');
  const token = await unsubscribeToken(request, email, 'releases');
  // Opaque: the link never carries the account id, in clear or encoded.
  expect(token).not.toContain(accountId);
  expect(token).not.toContain(Buffer.from(accountId).toString('base64url'));

  // A mail client: no session, no JSON, the token in the query string.
  const anonymous = await playwright.request.newContext();
  const res = await anonymous.post(`${API}/unsubscribe/one-click?token=${encodeURIComponent(token)}`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    data: 'List-Unsubscribe=One-Click',
  });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ unsubscribed: true, group: 'Nouveaux chapitres' });
  await anonymous.dispose();

  const releases = (await preferences(request)).find((r) => r.type === 'releases');
  expect(releases).toMatchObject({ email: false, inApp: true });
});

test('F16-E2E-3: the one-click URL refuses a tampered token and never acts on GET', async ({ request, playwright }) => {
  const { email } = await signUpVerifyAndLogin(request, 'F16 Refus');
  const token = await unsubscribeToken(request, email, 'applications');
  const anonymous = await playwright.request.newContext();

  const tampered = await anonymous.post(`${API}/unsubscribe/one-click?token=${encodeURIComponent(`${token}x`)}`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    data: 'List-Unsubscribe=One-Click',
  });
  expect(tampered.status()).toBe(400);

  const viaGet = await anonymous.get(`${API}/unsubscribe/one-click?token=${encodeURIComponent(token)}`);
  expect(viaGet.status()).toBe(404);
  await anonymous.dispose();

  expect((await preferences(request)).find((r) => r.type === 'applications')?.email).toBe(true);
});

for (const width of [375, 768, 1280]) {
  test(`F16-E2E-4: the settings rows hold at ${width}px (no horizontal overflow, the digest switch reachable)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signUpVerifyAndLogin(page.request, 'F16 Largeur');
    await page.goto('/parametres');
    const digest = page.locator('details#notifications').getByRole('switch', { name: "Résumé d'activité hebdomadaire, e-mail" });
    await expect(digest).toBeVisible({ timeout: 10_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await digest.boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(width);
  });
}
