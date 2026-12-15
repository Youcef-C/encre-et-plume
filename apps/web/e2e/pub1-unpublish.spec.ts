/**
 * PUB-1 / CS-16 / CS-7 « Dépublier » and the deletes it unblocks (/projet/[slug]/publier, /arrangement, Infos).
 *
 * Real backend + seeded e2e DB, same fixture as studio-publier.spec.ts: the CS-12 owner creates a FRESH project,
 * then the chapter, its planche, the encrage file and the cover go through the API. Needs the worker (media → ready).
 * Split-test convention: run this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';
import { png } from './fixtures/png';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const OTHER_EMAIL = 'qa_e2e_cs12_collab@test.com';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const RESUME = 'Un résumé assez long pour passer la barre des cent vingt caractères : la rencontre au port, la tempête, et la lame de fond qui emporte tout.';
const BODY = { premium: false, allowComments: true, allowOffline: false, readingVersion: true, notifyFollowers: false };

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function api<T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: unknown): Promise<T> {
  const res = await page.context().request[method](`${API}${path}`, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${path} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json().catch(() => ({}))) as T;
}

async function uploadMedia(page: Page, kind: 'asset' | 'cover', bytes: Buffer): Promise<string> {
  const { mediaId, uploadUrl } = await api<{ mediaId: string; uploadUrl: string }>(page, 'post', '/media/uploads', { kind, contentType: 'image/png', size: bytes.length });
  const put = await page.context().request.fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, data: bytes });
  expect(put.status()).toBe(200);
  await api(page, 'post', `/media/${mediaId}/finalize`);
  await expect.poll(async () => (await api<{ status: string }>(page, 'get', `/media/${mediaId}`)).status, { timeout: 30_000 }).toBe('ready');
  return mediaId;
}

test.describe('PUB-1 Dépublier — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';
  let title = '';
  let chapterId = '';

  test('PUB1-U1: a scheduled release is cancelled from Publier, in two steps; the project can then be deleted', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    title = `E2E Dépublier ${Date.now()}`;
    await page.goto('/creer');
    await page.getByRole('button', { name: /Continuer/ }).click();
    await page.getByLabel('Titre du projet').fill(title);
    await page.getByRole('button', { name: /Configurer plus tard/ }).click();
    await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
    slug = page.url().split('/projet/')[1]!.split(/[?#/]/)[0]!;

    chapterId = (await api<{ id: string }>(page, 'post', `/projects/${slug}/chapters`, { title: 'La rencontre', number: 1 })).id;
    const card = await api<{ id: string }>(page, 'post', `/projects/${slug}/pages`, { chapterId, title: 'Planche 1' });
    const art = await uploadMedia(page, 'asset', png(1400, 1900));
    await api(page, 'post', `/projects/${slug}/assets`, { mediaId: art, filename: 'planche-01.png', kind: 'encrage', pageId: card.id });
    const cover = await uploadMedia(page, 'cover', png(600, 800));
    await api(page, 'patch', `/chapters/${chapterId}`, { coverImage: { mediaId: cover }, resume: RESUME });
    await api(page, 'post', `/chapters/${chapterId}/publish`, { ...BODY, publishAt: new Date(Date.now() + 7 * 86_400_000).toISOString() });

    await page.goto(`/projet/${slug}?tab=infos`);
    await expect(page.getByText(/Dépubliez d’abord les chapitres publiés/)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('link', { name: 'Ouvrir Publier' }).click();
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/publier\\?ch=1`));

    await page.getByRole('button', { name: 'Annuler la sortie' }).click();
    await page.getByRole('button', { name: 'Confirmer : annuler la sortie' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'La sortie est annulée : le chapitre repasse en brouillon.' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Publier le chapitre' })).toBeEnabled();

    await page.goto(`/projet/${slug}?tab=infos`);
    await expect(page.getByRole('button', { name: 'Supprimer le projet' })).toBeEnabled({ timeout: 15_000 });
  });

  test('PUB1-U2: a chapter just put online is locked for 24 hours (button disabled, API 409)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await api(page, 'post', `/chapters/${chapterId}/publish`, BODY);
    await page.goto(`/projet/${slug}/publier?ch=1`);
    await expect(page.getByRole('button', { name: 'Dépublier le chapitre' })).toBeDisabled({ timeout: 15_000 });
    const res = await page.context().request.post(`${API}/chapters/${chapterId}/unpublish`);
    expect(res.status()).toBe(409);
    expect(await res.text()).toContain('24 heures');
  });

  test('PUB1-U3: someone outside the project cannot unpublish (404)', async ({ browser }) => {
    const ctx = await browser.newContext();
    const other = await ctx.newPage();
    await login(other, OTHER_EMAIL);
    const res = await other.context().request.post(`${API}/chapters/${chapterId}/unpublish`);
    expect(res.status()).toBe(404);
    await ctx.close();
  });

  test('CS7-D1: an empty manga chapter is deleted from the Tout le tome ⋯ menu', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await api(page, 'post', `/projects/${slug}/chapters`, { title: 'Le large', number: 2 });
    await page.goto(`/projet/${slug}/arrangement`);
    await page.getByRole('button', { name: 'Options du chapitre 2' }).click({ timeout: 15_000 });
    await page.getByRole('menuitem', { name: 'Supprimer le chapitre' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' });
    await dialog.getByRole('button', { name: 'Supprimer le chapitre' }).click();
    await expect(page.getByRole('button', { name: 'Options du chapitre 2' })).toHaveCount(0, { timeout: 15_000 });

    // The online chapter 1 says why instead of offering the delete.
    await page.getByRole('button', { name: 'Options du chapitre 1' }).click();
    await page.getByRole('menuitem', { name: 'Supprimer le chapitre' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' })).toContainText('dépubliez-le d’abord depuis Publier');
  });
});
