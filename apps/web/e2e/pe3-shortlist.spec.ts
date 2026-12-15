/**
 * PE-3 · Shortlist de talents. API mocked (page.route), like pe2-talent-radar.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const TALENT = {
  creatorId: 't1', slug: 'yuki-moreau', name: 'Yuki Moreau', avatar: null, role: 'dessinateur', city: 'Lyon',
  abonnes: 1240, growth30d: 38, completedWorks: 3, editorialCompatibility: 91, shortlisted: false,
};

async function asEditor(page: Page) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'kana@example.com', displayName: 'Kana', role: 'editor', verified: true,
        createdAt: new Date().toISOString(), slug: 'kana', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('the star toggles a talent in and out of the shortlist', async ({ page }) => {
  await asEditor(page);
  await page.route(`${API}/editeur/talents?**`, (route) => route.fulfill({ json: { items: [TALENT], total: 1, page: 1, pageSize: 20 } }));
  const calls: string[] = [];
  await page.route(`${API}/editeur/shortlist`, (route) => {
    calls.push(route.request().method());
    return route.fulfill({ status: 201, json: { shortlisted: true } });
  });
  await page.route(`${API}/editeur/shortlist/t1`, (route) => {
    calls.push(route.request().method());
    return route.fulfill({ status: 204 });
  });
  await page.goto('/espace-editeur/talents');
  await page.getByRole('button', { name: 'Ajouter à la shortlist' }).click();
  await expect(page.getByRole('button', { name: 'Retirer de la shortlist' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Retirer de la shortlist' }).click();
  await expect(page.getByRole('button', { name: 'Ajouter à la shortlist' })).toBeVisible();
  expect(calls).toEqual(['POST', 'DELETE']);
});

test('a failed save rolls the star back and shows the error', async ({ page }) => {
  await asEditor(page);
  await page.route(`${API}/editeur/talents?**`, (route) => route.fulfill({ json: { items: [TALENT], total: 1, page: 1, pageSize: 20 } }));
  await page.route(`${API}/editeur/shortlist`, (route) => route.fulfill({ status: 500, json: { message: 'boom' } }));
  await page.goto('/espace-editeur/talents');
  await page.getByRole('button', { name: 'Ajouter à la shortlist' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText("Impossible d'enregistrer dans la shortlist.");
  await expect(page.getByRole('button', { name: 'Ajouter à la shortlist' })).toBeEnabled();
});

test('the shortlist view lists saved talents, empty state otherwise', async ({ page }) => {
  await asEditor(page);
  let empty = true;
  await page.route(`${API}/editeur/shortlist?**`, (route) =>
    route.fulfill({ json: { items: empty ? [] : [{ ...TALENT, shortlisted: true }], total: empty ? 0 : 1, page: 1, pageSize: 20 } }),
  );
  await page.goto('/espace-editeur/shortlist');
  await expect(page.getByText('Votre shortlist est vide.')).toBeVisible();
  empty = false;
  await page.reload();
  await expect(page.getByRole('link', { name: 'Yuki Moreau' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retirer de la shortlist' })).toHaveAttribute('aria-pressed', 'true');
});
