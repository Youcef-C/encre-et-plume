/**
 * 4A Accueil (redesign) + P26 /reprendre — e2e acceptance suite.
 *
 * Hermetic: mocks every public feed the home reads via page.route (same pattern as
 * header.spec.ts / roles.spec.ts) so the suite doesn't depend on the shared dev
 * DB's seed data or ordering. Runs as a visitor: the signed-in feeds (reading history,
 * calls) are never requested.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const featured = [
  { id: '1', slug: 'neon-sutra', title: 'Néon Sutra', cover: null, meta: 'Léa B. × Hugo D. · 20 ch.', genre: 'Shōnen', is18plus: false },
  { id: '2', slug: 'lames-de-brume', title: 'Lames de Brume', cover: null, meta: 'Camille R. · 12 ch.', genre: 'Seinen', is18plus: false },
];
const work = (slug: string, title: string) => ({
  id: slug, slug, title, cover: null, genre: 'Seinen', themes: ['Thriller'], format: 'Manga', complete: false, audienceRating: 'Tous publics',
  meta: '', publishedAt: null, synopsis: 'Aya attend sur le quai depuis trois heures.', hashtags: [], proseExcerpt: null,
  likeCount: 0, readCount: 0, favoriteCount: 0, ratingAvg: 0, ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, chapterCount: 1,
  team: [
    { id: 'u1', name: 'Maya Chen', slug: 'maya-chen', role: 'dessinateur', city: null, avatar: null },
    { id: 'u2', name: 'Théo Lambert', slug: 'theo-lambert', role: 'scenariste', city: null, avatar: null },
  ],
  fundingGoals: [], reviews: [], collectionItems: null,
});
const chapters = {
  items: [{ id: 'c1', number: 1, title: null, plancheCount: 20, publishedAt: '2026-01-02T10:00:00.000Z', likeCount: 0, locked: false, lockReason: null }],
  total: 1, page: 1, pageSize: 10, totalPages: 1,
};
const trending = [
  { id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, genre: 'Shōnen', likeCount: 8100, growthPct: 24, is18plus: false },
  { id: '2', slug: 'le-dernier-ronin', rank: 2, title: 'Le Dernier Ronin', cover: null, genre: 'Seinen', likeCount: 5700, growthPct: 0, is18plus: false },
];
const topCreators = {
  artist: { id: 'a1', name: 'Yuki Moreau', slug: 'dr1-yuki-moreau', avatar: null, role: 'dessinateur' },
  scenarist: { id: 's1', name: 'Camille Roux', slug: 'dr1-camille-roux', avatar: null, role: 'scenariste' },
};
const scheduled = [
  { id: 'c1', workId: 'w1', workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', chapterNumber: 2, genre: 'Seinen', releaseAt: new Date(Date.now() + 86_400_000).toISOString() },
];
const catalog = {
  items: [{ id: 'w9', slug: 'vertige', title: 'Vertige', genre: 'Seinen', chapterCount: 12, likeCount: 3400, complete: false, format: 'Manga', cover: null, is18plus: false }],
  total: 1, page: 1, pageSize: 12, totalPages: 1,
};
const gallery = {
  items: [{ id: 'i1', title: 'Pluie de Néons', artistName: 'Yuki Moreau', artistSlug: null, category: 'couvertures', categoryLabel: 'Couvertures', likeCount: 1, thumbnail: null, is18plus: false }],
  total: 1, page: 1, pageSize: 12, totalPages: 1, summary: { illustrationCount: 1, artistCount: 1 },
};

async function mockHomeFeeds(page: Page) {
  await page.route(`${API}/home/featured`, (route) => route.fulfill({ json: featured }));
  await page.route(`${API}/home/trending-this-week`, (route) => route.fulfill({ json: trending }));
  await page.route(`${API}/home/top-creators`, (route) => route.fulfill({ json: topCreators }));
  await page.route(`${API}/home/scheduled-releases`, (route) => route.fulfill({ json: scheduled }));
  // No créateurs ranking yet → « Artistes populaires » falls back to the home top creators.
  await page.route(`${API}/ranking**`, (route) => route.fulfill({ json: [] }));
  await page.route(`${API}/catalog**`, (route) => route.fulfill({ json: catalog }));
  await page.route(`${API}/illustrations**`, (route) => route.fulfill({ json: gallery }));
  await page.route(`${API}/works/*`, (route) => {
    const slug = new URL(route.request().url()).pathname.split('/').pop()!;
    return route.fulfill({ json: work(slug, slug) });
  });
  await page.route(`${API}/works/*/chapters**`, (route) => route.fulfill({ json: chapters }));
  await page.route(`${API}/auth/me`, (route) => route.fulfill({ status: 401, json: { statusCode: 401, message: 'Non authentifié', error: 'UNAUTHORIZED' } }));
}

test.describe('Accueil (redesign 4A)', () => {
  test.beforeEach(async ({ page }) => {
    await mockHomeFeeds(page);
  });

  test('renders every public section', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Néon Sutra');
    for (const name of ['Sorties de la semaine', 'Œuvres populaires', 'Artistes populaires', 'Classement', 'Galerie du jour']) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    }
    // Visitors have no reading history: the « Reprendre la lecture » strip stays hidden.
    await expect(page.getByRole('heading', { name: 'Reprendre la lecture' })).toHaveCount(0);
  });

  test('hero credits bar names the team along the cover and links each profile', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.acc-hero-eyebrow')).toHaveText(/^Chapitre 1 · publié/);
    const credits = page.locator('.acc-hero-credits');
    await expect(credits.getByRole('link', { name: /Maya Chen dessin/ })).toHaveAttribute('href', '/maya-chen');
    await expect(credits.getByRole('link', { name: /Théo Lambert scénario/ })).toHaveAttribute('href', '/theo-lambert');
  });

  test('« Côté création » band: visitor headline, links to the calls board', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Côté création')).toBeVisible();
    await expect(page.getByText('Une histoire à raconter,')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Voir les annonces' })).toHaveAttribute('href', '/appels');
    await expect(page.getByRole('link', { name: 'Publier une annonce' })).toHaveAttribute('href', '/appels');
  });

  test('ranking rail renders weekly rows and links to /classement', async ({ page }) => {
    await page.goto('/');
    const rail = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Classement', exact: true }) });
    await expect(rail.getByRole('link', { name: /néon sutra/i })).toHaveAttribute('href', '/oeuvre/neon-sutra');
    await expect(rail.getByText('＋24 %')).toBeVisible();
    await expect(rail.getByRole('link', { name: /voir le classement complet/i })).toHaveAttribute('href', '/classement');
  });

  test('carousel: dots are the only control (no arrows), click or ←/→ change the slide', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Néon Sutra');
    await expect(page.getByRole('button', { name: /diapositive (suivante|précédente)/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Diapositive 2 sur 2' }).click();
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Lames de Brume');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Néon Sutra');
    await expect(page.getByRole('button', { name: 'Diapositive 1 sur 2' })).toBeFocused();
  });

  test('the hero keeps its height when the slide changes, and lines up with the body column', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1000 });
    await page.goto('/');
    const hero = page.getByRole('region', { name: 'À la une' });
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Néon Sutra');
    const before = await hero.boundingBox();
    await page.getByRole('button', { name: 'Diapositive 2 sur 2' }).click();
    await expect(page.getByTestId('hero-slide-title')).toHaveText('Lames de Brume');
    const after = await hero.boundingBox();
    expect(after!.height).toBe(before!.height);
    // One column: the hero spans exactly the main column + rail.
    const main = await page.locator('.acc-main').boundingBox();
    const rail = await page.locator('.acc-rail').boundingBox();
    expect(Math.round(main!.x)).toBe(Math.round(before!.x));
    expect(Math.round(rail!.x + rail!.width)).toBe(Math.round(before!.x + before!.width));
  });

  test('anonymous "＋ Ma liste" click navigates to /connexion', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /ma liste/i }).click();
    await expect(page).toHaveURL(/\/connexion/);
  });

  test('375px viewport has no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('hero-slide-title')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.scrollingElement!.scrollWidth <= window.innerWidth + 1,
    );
    expect(overflow).toBe(true);
  });
});

test.describe('Reprendre la lecture (P26)', () => {
  test('a visitor is sent to sign-in and back to /reprendre', async ({ page }) => {
    await page.route(`${API}/auth/me`, (route) => route.fulfill({ status: 401, json: { statusCode: 401, message: 'Non authentifié', error: 'UNAUTHORIZED' } }));
    await page.goto('/reprendre');
    await expect(page).toHaveURL(/\/connexion\?next=(\/|%2F)reprendre/);
  });
});
