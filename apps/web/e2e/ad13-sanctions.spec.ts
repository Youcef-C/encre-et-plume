/**
 * AD-13 · Graduated sanctions and appeals. The API is mocked (page.route), like the other admin specs.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const account = (role: string) => ({
  id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
  createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
  needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
});
const as = (page: Page, role: string, extra: Record<string, unknown> = {}) => page.route('**/auth/me', (route) => route.fulfill({ json: { ...account(role), ...extra } }));

const suspension = {
  id: 's1', level: 'suspension', reason: 'Liens promotionnels', startsAt: '2026-12-14T10:00:00.000Z', endsAt: '2026-12-21T10:00:00.000Z',
  active: true, liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null,
};

test('a suspended person sees the notice, the banner and files one appeal', async ({ page }) => {
  await as(page, 'utilisateur', { sanctionNotice: { id: 's1', level: 'suspension', endsAt: '2026-12-21T10:00:00.000Z', appealed: false } });
  let appealed: unknown = null;
  await page.route(`${API}/me/sanctions`, (route) => route.fulfill({ json: { nextCursor: null, items: [appealed ? { ...suspension, appeal: { id: 'a1', status: 'pending', message: 'Erreur', decisionNote: null, decidedAt: null, createdAt: '2026-12-14T11:00:00.000Z' } } : suspension] } }));
  await page.route(`${API}/me/sanctions/s1/appeal`, async (route) => {
    appealed = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { id: 'a1', status: 'pending', message: 'Erreur', decisionNote: null, decidedAt: null, createdAt: '2026-12-14T11:00:00.000Z' } });
  });
  await page.goto('/sanctions');
  await expect(page.getByRole('heading', { name: /Votre compte est suspendu jusqu'au/ })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Sanction sur votre compte' })).toBeVisible();
  await page.getByRole('button', { name: 'Faire appel' }).click();
  await page.getByLabel('Votre message').fill('Erreur');
  await page.getByRole('button', { name: "Envoyer l'appel" }).click();
  await expect.poll(() => appealed).toEqual({ message: 'Erreur' });
  await expect(page.getByText("Appel envoyé, en cours d'examen.")).toBeVisible();
});

test('a banned person appeals from the signed link without a session', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { statusCode: 401, message: 'Unauthorized' } }));
  await page.route(`${API}/appeals/lookup`, (route) => route.fulfill({ json: { sanction: { ...suspension, level: 'ban', endsAt: null } } }));
  let body: unknown = null;
  await page.route(`${API}/appeals`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { id: 'a1', status: 'pending', message: 'Je conteste', decisionNote: null, decidedAt: null, createdAt: '2026-12-14T11:00:00.000Z' } });
  });
  await page.goto('/sanctions/appel?token=abc');
  await expect(page.getByRole('heading', { name: 'Votre compte est banni.' })).toBeVisible();
  await page.getByRole('button', { name: 'Faire appel' }).click();
  await page.getByLabel('Votre message').fill('Je conteste');
  await page.getByRole('button', { name: "Envoyer l'appel" }).click();
  await expect.poll(() => body).toEqual({ token: 'abc', message: 'Je conteste' });
});

test('a maintainer reviews the appeals queue: the response note is required, then Lever', async ({ page }) => {
  await as(page, 'maintainer');
  const item = {
    id: 'a1', status: 'pending', message: 'Je ne savais pas.', createdAt: '2026-12-14T11:00:00.000Z', decisionNote: null, decidedAt: null, decidedByName: null,
    userId: 'u9', userName: 'Hugo Meyer', sanction: { id: 's1', level: 'suspension', reason: 'Liens promotionnels', startsAt: '2026-12-14T10:00:00.000Z', endsAt: '2026-12-21T10:00:00.000Z', active: true },
  };
  await page.route(`${API}/admin/appeals?**`, (route) => route.fulfill({ json: { items: [item], page: 1, pageSize: 20, total: 1 } }));
  let body: unknown = null;
  await page.route(`${API}/admin/appeals/a1`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await page.goto('/admin/appels');
  await expect(page.getByRole('heading', { name: 'Hugo Meyer' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Décision pour Hugo Meyer' }).click();
  await page.getByRole('option', { name: 'Lever' }).click();
  await page.getByRole('button', { name: 'Enregistrer la décision pour Hugo Meyer' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Écrivez la réponse');
  await page.getByLabel('Réponse envoyée à la personne').fill('Première infraction');
  await page.getByRole('button', { name: 'Enregistrer la décision pour Hugo Meyer' }).click();
  await expect.poll(() => body).toEqual({ status: 'lifted', decisionNote: 'Première infraction' });
});

test('the console issues a suspension through the sanction dialog', async ({ page }) => {
  await as(page, 'admin');
  await page.route(`${API}/admin/users**`, (route) =>
    route.fulfill({
      json: {
        items: [{ id: 'u1', displayName: 'Yuki Moreau', email: 'y@x.fr', role: 'utilisateur', slug: 'yuki', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null }],
        page: 1,
        size: 25,
        total: 1,
      },
    }),
  );
  let body: unknown = null;
  await page.route(`${API}/admin/users/bulk`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ json: { done: 1, failed: [] } });
  });
  await page.goto('/admin/utilisateurs');
  await page.getByRole('button', { name: 'Actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Suspendre Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Suspendre' });
  await dialog.getByLabel('Motif de la sanction').fill('Spam');
  await dialog.getByRole('button', { name: 'Suspendre' }).click();
  await expect.poll(() => body).toEqual({ ids: ['u1'], action: 'suspend', reason: 'Spam', durationHours: 168 });
});
