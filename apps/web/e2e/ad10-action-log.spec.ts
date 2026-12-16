/**
 * AD-10 · User action log: « Mon activité » (own log) and the console « Journal d'activité » (admin + maintainer).
 * The API is mocked (page.route), like the other admin specs.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const account = (role: string) => ({
  id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
  createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
  needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
});
const as = (page: Page, role: string) => page.route('**/auth/me', (route) => route.fulfill({ json: account(role) }));

const row = (over: Record<string, unknown> = {}) => ({
  id: 'l1', action: 'login', targetType: null, targetId: null, targetHref: null, metadata: null,
  ip: '203.0.113.24', userAgent: 'Mozilla/5.0 Firefox/133.0', createdAt: '2026-12-14T10:00:00.000Z', ...over,
});

test('a member reads their own activity, filters it and pages through it', async ({ page }) => {
  await as(page, 'utilisateur');
  const seen: URL[] = [];
  await page.route(`${API}/me/action-log**`, (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    const action = url.searchParams.get('action');
    const items = action === 'login' ? [row()] : [row({ id: 'l2', action: 'group_change', targetType: 'work', targetId: 'w1', targetHref: '/oeuvre/lames-de-brume', metadata: { kind: 'left' }, ip: null, userAgent: null }), row()];
    return route.fulfill({ json: { items, page: Number(url.searchParams.get('page') ?? 1), pageSize: 20, total: action ? 1 : 45 } });
  });
  await page.goto('/mon-activite');
  const table = page.getByRole('table', { name: 'Mon activité' });
  await expect(table.getByRole('cell', { name: 'Changement dans un groupe' })).toBeVisible();
  await expect(table.getByRole('link', { name: 'Œuvre' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
  await table.getByText('Détails', { exact: true }).nth(2).click(); // the header, then one summary per row: the login row is second
  await expect(table.getByText('Adresse IP : 203.0.113.24')).toBeVisible();

  const pages = page.getByRole('navigation', { name: 'Pages du journal' });
  await expect(pages).toContainText('Page 1 sur 3');
  await pages.getByRole('button', { name: 'Suivant' }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.get('page')).toBe('2');

  await page.getByRole('combobox', { name: "Type d'action" }).click();
  await page.getByRole('option', { name: 'Connexion', exact: true }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.get('action')).toBe('login');
  expect(seen.at(-1)?.searchParams.get('page')).toBe('1');
  await page.getByLabel('Du', { exact: true }).fill('2026-12-01');
  await expect.poll(() => seen.at(-1)?.searchParams.get('from')).toBeTruthy();
});

test('the settings Sécurité section opens « Mon activité »', async ({ page }) => {
  await as(page, 'utilisateur');
  await page.route(`${API}/me/action-log**`, (route) => route.fulfill({ json: { items: [], page: 1, pageSize: 20, total: 0 } }));
  await page.goto('/parametres');
  await page.locator('.ep-set-row', { has: page.getByRole('heading', { name: 'Mon activité' }) }).getByRole('link', { name: 'Voir' }).click();
  await expect(page).toHaveURL(/\/mon-activite$/);
  await expect(page.getByText('Aucune activité enregistrée.')).toBeVisible();
});

test("a maintainer finds a person and reads their log in the console's « Journal d'activité »", async ({ page }) => {
  await as(page, 'maintainer');
  await page.route(`${API}/admin/action-log/people**`, (route) => route.fulfill({ json: { items: [{ id: 'u9', displayName: 'Hugo Meyer', slug: 'hugo', role: 'utilisateur' }] } }));
  await page.route(`${API}/admin/users/u9/action-log**`, (route) =>
    route.fulfill({
      json: {
        items: [row({ action: 'appeal_filed', targetType: 'sanction', targetId: 's1' }), row({ id: 'l3', action: 'login' })],
        page: 1, size: 25, total: 2, person: { id: 'u9', displayName: 'Hugo Meyer' },
      },
    }),
  );
  await page.goto('/admin');
  await page.getByRole('link', { name: "Journal d'activité" }).click();
  await expect(page).toHaveURL(/\/admin\/journal$/);
  await page.getByLabel('Rechercher une personne').fill('Hugo');
  await page.getByRole('link', { name: /Hugo Meyer/ }).click();
  await expect(page).toHaveURL(/\/admin\/journal\/u9$/);
  const table = page.getByRole('region', { name: "Journal d'activité de Hugo Meyer", exact: true });
  await expect(table.getByRole('cell', { name: 'Appel déposé' })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Connexion' })).toBeVisible();
});

for (const width of [375, 768]) {
  test(`the log table reflows without horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await as(page, 'utilisateur');
    await page.route(`${API}/me/action-log**`, (route) => route.fulfill({ json: { items: [row({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1' })], page: 1, pageSize: 20, total: 1 } }));
    await page.goto('/mon-activite');
    await expect(page.getByRole('table', { name: 'Mon activité' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
