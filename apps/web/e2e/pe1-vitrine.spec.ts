/**
 * PE-1 / P22 « Modifier la vitrine »: the editor's own three slots, replaced from a catalogue search and saved
 * as a complete set (PUT /editeur/vitrine). API mocked (page.route), like pe5-trends.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const card = (id: string, title: string) => ({ id, slug: id, title, genre: 'Seinen', chapterCount: 3, likeCount: 10, complete: false, format: 'Manga', cover: null, is18plus: false });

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
  await page.route(`${API}/editeur/access`, (r) => r.fulfill({ json: { verified: true, request: null } }));
  await page.route(`${API}/catalog?**`, (r) => r.fulfill({ json: { items: [card('quai-nord', 'Quai nord'), card('fil-de-sel', 'Le Fil de sel')], total: 2, page: 1, pageSize: 12, totalPages: 1 } }));
  await page.route(`${API}/catalog/trending`, (r) => r.fulfill({ json: [] }));
  await page.route(`${API}/me/list`, (r) => r.fulfill({ json: [] }));
  await page.route(`${API}/works/**`, (r) => r.fulfill({ status: 404, json: { statusCode: 404, message: 'Introuvable' } }));
  await page.route(`${API}/editeur/reperees**`, (r) => r.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 12, totalPages: 0 } })); // Task 24
}

test('the editor replaces a slot from a search and the vitrine shows the saved set', async ({ page }) => {
  await asEditor(page);
  const puts: unknown[] = [];
  await page.route(`${API}/editeur/vitrine`, (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { workIds: string[] };
      puts.push(body);
      return route.fulfill({ json: { slots: body.workIds.map((id) => ({ workId: id, slug: id, title: id === 'quai-nord' ? 'Quai nord' : 'Le Fil de sel', cover: null })) } });
    }
    return route.fulfill({ json: { slots: [{ workId: 'quai-nord', slug: 'quai-nord', title: 'Quai nord', cover: null }] } });
  });
  await page.goto('/espace-editeur');
  await page.getByRole('button', { name: 'Modifier la vitrine' }).click();
  const menu = page.getByRole('menu', { name: 'Vitrine' });
  await expect(menu.getByRole('menuitem', { name: /Quai nord/ })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Remplacer un emplacement' }).click();

  const dialog = page.getByRole('dialog', { name: 'Modifier la vitrine' });
  await dialog.getByRole('button', { name: 'Remplacer le 2ᵉ emplacement' }).click();
  await dialog.getByLabel('Chercher une série').fill('fil');
  await dialog.getByRole('button', { name: 'Ajouter Le Fil de sel' }).click();
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toHaveCount(0);
  expect(puts).toEqual([{ workIds: ['quai-nord', 'fil-de-sel'] }]);
  // The title also shows in « À repérer » (its title and « Lire » links): the saved set is read in the vitrine card.
  const vitrine = page.getByRole('complementary').filter({ hasText: 'Votre vitrine' });
  await expect(vitrine.getByRole('link', { name: 'Le Fil de sel' })).toBeVisible();
  await expect(vitrine.getByRole('link', { name: 'Quai nord' })).toBeVisible();
});

test('the vitrine dialog fits a phone screen', async ({ page }) => {
  await asEditor(page);
  await page.route(`${API}/editeur/vitrine`, (r) => r.fulfill({ json: { slots: [] } }));
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/espace-editeur');
  await page.getByRole('button', { name: 'Modifier la vitrine' }).click();
  await page.getByRole('menuitem', { name: 'Remplacer un emplacement' }).click();
  await expect(page.getByRole('dialog', { name: 'Modifier la vitrine' })).toBeVisible();
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
