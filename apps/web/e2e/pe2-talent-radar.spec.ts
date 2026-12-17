/**
 * PE-2 · Radar de talents. API mocked (page.route), like ad3-editor-accounts.spec.ts.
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

test('an editor sees the ranked talents, filters and flips the sort', async ({ page }) => {
  await asEditor(page);
  const queries: URLSearchParams[] = [];
  await page.route(`${API}/editeur/talents?**`, (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { items: [TALENT], total: 1, page: 1, pageSize: 20 } });
  });
  await page.goto('/espace-editeur/talents');
  await expect(page.getByRole('heading', { name: 'Radar de talents' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Yuki Moreau' })).toBeVisible();
  await expect(page.getByLabel('Croissance sur 30 jours : plus 38 pour cent')).toBeVisible();
  expect(queries[0]?.get('sort')).toBe('growth');

  await page.getByRole('combobox', { name: 'Genre' }).click();
  await page.getByRole('option', { name: 'Seinen' }).click();
  await expect.poll(() => queries.at(-1)?.get('genre')).toBe('seinen');

  await page.getByRole('button', { name: /Ordre décroissant/ }).click();
  await expect.poll(() => queries.at(-1)?.get('order')).toBe('asc');
});

test('no match shows the empty state; a failure offers a retry', async ({ page }) => {
  await asEditor(page);
  let fail = true;
  await page.route(`${API}/editeur/talents?**`, (route) =>
    fail
      ? route.fulfill({ status: 403, json: { statusCode: 403, message: 'Interdit' } })
      : route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }),
  );
  await page.goto('/espace-editeur/talents');
  await expect(page.getByText('Impossible de charger le radar.')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.getByText('Aucun talent ne correspond à ces filtres.')).toBeVisible();
});

test('Task 33: the editor sets the editorial line the compatibility reads, then the radar refetches', async ({ page }) => {
  await asEditor(page);
  let talentFetches = 0;
  let saved: unknown = null;
  await page.route(`${API}/editeur/talents?**`, (route) => {
    talentFetches += 1;
    const editorialCompatibility = saved ? 100 : null;
    return route.fulfill({ json: { items: [{ ...TALENT, editorialCompatibility }], total: 1, page: 1, pageSize: 20 } });
  });
  await page.route(`${API}/editeur/editorial-line`, (route) => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { tags: ['Josei'], profileTags: [] } });
    }
    return route.fulfill({ json: { tags: [], profileTags: [] } });
  });
  await page.goto('/espace-editeur/talents');
  const band = page.getByRole('region', { name: 'Votre ligne éditoriale' });
  await expect(band.getByText('Définissez votre ligne éditoriale pour voir la compatibilité des talents.')).toBeVisible();

  await page.getByRole('button', { name: 'À définir' }).click();
  const input = band.getByRole('combobox', { name: 'Ajouter un genre ou une étiquette' });
  await expect(input).toBeFocused();
  await input.fill('Josei');
  await page.getByRole('option', { name: 'Josei' }).click();
  const before = talentFetches;
  await band.getByRole('button', { name: 'Enregistrer' }).click();
  await expect.poll(() => saved).toEqual({ tags: ['Josei'] });
  await expect.poll(() => talentFetches).toBeGreaterThan(before);
  await expect(page.getByLabel('Compatibilité avec votre ligne éditoriale : 100 pour cent')).toBeVisible();
  await expect(band.getByText('Josei')).toBeVisible();
});
