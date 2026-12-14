/** PUB-5 Share — hermetic: mocks the work page feeds and GET /share (signed-out visitor). */
import { test, expect } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const work = {
  id: '0193e6a0-0000-7000-8000-000000000001', slug: 'lames-de-brume', title: 'Lames de Brume', cover: null, genre: 'Seinen',
  themes: [], format: 'Manga', complete: false, audienceRating: 'Tous publics', meta: '', publishedAt: '2024-03-14T00:00:00.000Z',
  synopsis: 'Un duo.', hashtags: [], proseExcerpt: null, likeCount: 0, readCount: 0, favoriteCount: 0, ratingAvg: 0,
  ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, chapterCount: 0, team: [], fundingGoals: [], reviews: [],
};

test('a visitor copies the public link of a work', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route(`${API}/works/lames-de-brume/**`, (r) => r.fulfill({ json: [] }));
  // the chapters feed is paginated ({ items, ... }), not an array: a bare [] crashes the page
  await page.route(`${API}/works/lames-de-brume/chapters**`, (r) =>
    r.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0 } }),
  );
  await page.route(`${API}/works/lames-de-brume`, (r) => r.fulfill({ json: work }));
  await page.route(`${API}/works/${work.id}/reviews`, (r) =>
    r.fulfill({ json: { reviews: [], nextCursor: null, mine: null, global: 0, story: 0, art: 0, count: 0 } }),
  );
  await page.route(`${API}/auth/me`, (r) => r.fulfill({ status: 401, json: { statusCode: 401, message: 'Non authentifié' } }));
  await page.route(`${API}/share/work/${work.id}`, (r) =>
    r.fulfill({ json: { url: 'http://localhost:3000/oeuvre/lames-de-brume', title: work.title, description: work.synopsis, imageUrl: null } }),
  );
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('button', { name: 'Partager', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Partager' });
  await expect(dialog.getByLabel('Lien public')).toHaveValue('http://localhost:3000/oeuvre/lames-de-brume');
  await dialog.getByRole('button', { name: 'Copier' }).click();
  await expect(dialog.getByText('Lien copié')).toBeVisible();
  await expect(dialog.getByRole('link', { name: /Se connecter/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
