/**
 * AD-8 · Article and news management. API mocked (page.route), like ad9-contest-administration.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ID = '55555555-5555-4555-8555-555555555555';

const ARTICLE = {
  id: ID, rejected: false, title: "L'atelier trames est ouvert", category: 'evenement', status: 'draft', author: { id: 's1', displayName: 'Rédaction' }, contest: null,
  publishedAt: null, scheduledAt: null, updatedAt: '2026-12-10T10:00:00.000Z', body: '<p>Un atelier de deux heures.</p>', coverImage: null, readMinutes: 1, rejectionReason: null,
  events: [{ id: 'ev1', action: 'create', actor: { id: 's1', displayName: 'Rédaction' }, createdAt: '2026-12-10T10:00:00.000Z' }],
};

async function asStaff(page: Page, role: 'admin' | 'maintainer' = 'maintainer') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 's1', email: 'staff@example.com', displayName: 'Staff', role, verified: false, createdAt: new Date().toISOString(), slug: 'staff', avatar: null,
        emailVerified: true, needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('staff list the articles with their state', async ({ page }) => {
  await asStaff(page);
  await page.route(`${API}/admin/articles?**`, (route) =>
    route.fulfill({ json: { items: [{ ...ARTICLE, status: 'scheduled', scheduledAt: '2027-01-05T09:00:00.000Z' }, { ...ARTICLE, id: 'a2', title: 'Retirée', status: 'unpublished' }], total: 2, page: 1, size: 25 } }),
  );
  await page.goto('/admin/articles');
  await expect(page.getByRole('link', { name: /L'atelier trames est ouvert/ })).toBeVisible();
  await expect(page.getByText('Dépublié')).toBeVisible();
  await expect(page.getByRole('link', { name: '＋ Nouvel article' })).toBeVisible();
});

test('staff write through the toolbar (bold, a video link), preview, publish, and readers get the click-to-load placeholder', async ({ page }) => {
  await asStaff(page);
  const calls: string[] = [];
  let saved = '';
  // The mocked server echoes the body back as its sanitized HTML (the editor writes only allowlisted markup).
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: JSON.parse(route.request().postData() ?? '{}').body ?? '', readMinutes: 1 } }));
  await page.route(`${API}/admin/contests?**`, (route) => route.fulfill({ json: { items: [], total: 0, page: 1, size: 100 } }));
  await page.route(`${API}/admin/articles/${ID}/publish`, (route) => {
    calls.push('publish');
    return route.fulfill({ json: { ...ARTICLE, body: saved, status: 'published', publishedAt: '2026-12-14T10:00:00.000Z' } });
  });
  await page.route(`${API}/admin/articles/${ID}`, (route) => {
    if (route.request().method() === 'PATCH') {
      calls.push('patch');
      saved = JSON.parse(route.request().postData() ?? '{}').body;
    }
    return route.fulfill({ json: { ...ARTICLE, body: saved || ARTICLE.body } });
  });
  await page.goto(`/admin/articles/${ID}`);
  await expect(page.getByRole('heading', { name: "Modifier l'article" })).toBeVisible();

  const body = page.getByRole('textbox', { name: "Corps de l'article" });
  await body.click();
  await body.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Gras', exact: true }).click();
  // Put the caret after the text with the mouse, like a person would. A key pressed by the script right after the
  // editor takes focus back loses to ProseMirror's own focus handling (it restores the select-all within 20 ms), and
  // End does not move the caret on macOS.
  const line = (await body.locator('p').first().boundingBox())!;
  await page.mouse.click(line.x + line.width - 2, line.y + line.height / 2);
  await page.getByRole('button', { name: 'Vidéo', exact: true }).click();
  await page.getByLabel('Lien de la vidéo').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
  await page.getByRole('button', { name: 'Insérer' }).click();
  await expect(body.locator('strong')).toHaveText('Un atelier de deux heures.');
  await expect(body.locator('div[data-video-provider="youtube"]')).toBeVisible();
  // The « Aperçu » reads like the public page: bold text and the placeholder, no player.
  await expect(page.locator('.ep-news-body strong').last()).toHaveText('Un atelier de deux heures.');
  await expect(page.getByRole('button', { name: 'Lire la vidéo sur YouTube' })).toBeVisible();

  await page.getByRole('button', { name: 'Publier' }).click();
  await expect.poll(() => calls).toEqual(['patch', 'publish']);
  expect(saved).toContain('<strong>Un atelier de deux heures.</strong>');
  expect(saved).toContain('<div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>');

  // The published page: a neutral placeholder, and nothing requested from the provider before the click.
  const provider: string[] = [];
  page.on('request', (r) => {
    if (/youtube/.test(new URL(r.url()).hostname)) provider.push(r.url());
  });
  await page.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>player</title>' }));
  await page.route(`${API}/news/${ID}`, (route) =>
    route.fulfill({
      json: {
        id: ID, title: ARTICLE.title, category: 'evenement', excerpt: 'Un atelier de deux heures.', coverImage: null, publishedAt: '2026-12-14T10:00:00.000Z',
        body: saved, bodyHtml: saved, readMinutes: 1, author: { id: 's1', displayName: 'Rédaction', avatar: null, profileSlug: 'redaction' }, contest: null,
      },
    }),
  );
  await page.goto(`/actualites/${ID}`);
  await expect(page.locator('article strong')).toHaveText('Un atelier de deux heures.');
  const play = page.getByRole('button', { name: 'Lire la vidéo sur YouTube' });
  await expect(play).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(provider).toEqual([]);
  await play.click();
  await expect(page.locator('iframe[title="Vidéo YouTube"]')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1');
});

test("an admin refuses an editor's pending article only with a reason", async ({ page }) => {
  await asStaff(page, 'admin');
  await page.route(`${API}/admin/contests?**`, (route) => route.fulfill({ json: { items: [], total: 0, page: 1, size: 100 } }));
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: '', readMinutes: 1 } }));
  await page.route(`${API}/admin/articles/${ID}/reject`, (route) => route.fulfill({ json: { ...ARTICLE, rejectionReason: 'Hors sujet' } }));
  await page.route(`${API}/admin/articles/${ID}`, (route) => route.fulfill({ json: { ...ARTICLE, status: 'pending_review' } }));
  await page.goto(`/admin/articles/${ID}`);
  await page.getByRole('button', { name: 'Refuser' }).click();
  await expect(page.getByText('Indiquez le motif du refus.')).toBeVisible();
  await page.getByLabel('Motif du refus').fill('Hors sujet');
  await page.getByRole('button', { name: 'Refuser' }).click();
  await expect(page.getByText('Refusé : Hors sujet')).toBeVisible();
});

test('a verified editor sees the refusal reason on their own article and can only resend it', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'maison@example.com', displayName: 'Maison Kodama', role: 'editor', verified: true, createdAt: new Date().toISOString(), slug: 'kodama', avatar: null,
        emailVerified: true, needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/editeur/contests**`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: '', readMinutes: 1 } }));
  await page.route(`${API}/admin/articles/${ID}`, (route) => route.fulfill({ json: { ...ARTICLE, rejected: true, rejectionReason: 'Hors sujet', contest: { id: 'c1', title: 'Prix Kodama' } } }));
  await page.goto(`/espace-editeur/actualites/${ID}`);
  await expect(page.getByText('Refusé : Hors sujet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Envoyer pour approbation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publier' })).toHaveCount(0);
});
