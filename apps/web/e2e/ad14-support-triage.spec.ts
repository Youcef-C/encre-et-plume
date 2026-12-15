/**
 * AD-14 · Assistance (support ticket triage). API mocked (page.route), like ad2-reports.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const ITEM = { id: 't1', category: 'bug', subject: 'Le lecteur plante', name: 'Yuki', status: 'new', assigneeName: null, createdAt: '2026-12-01T10:00:00.000Z' };
const DETAIL = { ...ITEM, email: 'yuki@example.com', message: 'Le lecteur plante\nSur la page 3', context: { url: '/oeuvre/x', userAgent: 'Firefox', requestId: 'req-9' }, accountSlug: 'yuki', assigneeId: null, events: [] };

async function asStaff(page: Page, role: 'admin' | 'maintainer') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/admin/reports/counts`, (route) => route.fulfill({ json: { a_traiter: 0, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/support/tickets?**`, (route) => route.fulfill({ json: { items: [ITEM], total: 1, page: 1, pageSize: 20 } }));
  await page.route(`${API}/admin/support/tickets/t1`, (route) => route.fulfill({ json: DETAIL }));
}

test('a maintainer reads the inbox, opens a bug ticket and replies', async ({ page }) => {
  await asStaff(page, 'maintainer');
  let reply: unknown = null;
  await page.route(`${API}/admin/support/tickets/t1/reply`, (route) => {
    reply = route.request().postDataJSON();
    return route.fulfill({ json: { ...DETAIL, status: 'open', events: [{ id: 'e1', kind: 'reply', body: 'Corrigé.', detail: null, actorName: 'Sam Roche', createdAt: '2026-12-02T10:00:00.000Z' }] } });
  });
  await page.goto('/admin/assistance');
  await expect(page.getByRole('link', { name: 'Assistance' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('cell', { name: /Le lecteur plante/ })).toBeVisible();
  await page.getByRole('button', { name: /Ouvrir le ticket de Yuki/ }).click();
  const dialog = page.getByRole('dialog', { name: "Ticket d'assistance" });
  await expect(dialog.getByText('req-9')).toBeVisible();
  await dialog.getByRole('button', { name: 'Répondre par e-mail' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Réponse ou note interne').fill('Corrigé.');
  await dialog.getByRole('button', { name: 'Répondre par e-mail' }).click();
  await expect.poll(() => reply).toEqual({ body: 'Corrigé.' });
  await expect(dialog.getByText(/réponse envoyée par Sam Roche/)).toBeVisible();
});

test('a regular member cannot reach the section', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({ json: { id: 'u9', email: 'a@example.com', displayName: 'Aya', role: 'utilisateur', verified: false, createdAt: new Date().toISOString(), slug: 'aya', avatar: null, emailVerified: true, needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' } } }),
  );
  await page.goto('/admin/assistance');
  await expect(page.getByRole('heading', { name: /page introuvable/i })).toBeVisible();
});
