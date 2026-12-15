/**
 * Studio 5F « Publier » (/projet/[slug]/publier) — scoped e2e acceptance suite.
 *
 * Real backend + seeded e2e DB. Same fixture as cs7-chapter-management.spec.ts: the CS-12 owner
 * (qa_e2e_cs12_owner@test.com / password123) creates a FRESH project through the /creer wizard, then
 * the chapter, the planche, its encrage file and the chapter cover go through the API (the same routes
 * the Studio screens call). Needs the worker running (media → ready).
 *
 * Split-test convention: run this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import { png } from './fixtures/png';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const RESUME = 'Un résumé assez long pour passer la barre des cent vingt caractères : la rencontre au port, la tempête, et la lame de fond qui emporte tout.';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function createProject(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1]!.split(/[?#/]/)[0]!;
}

async function api<T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: unknown): Promise<T> {
  const res = await page.context().request[method](`${API}${path}`, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${path} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json().catch(() => ({}))) as T;
}

/** Presign → PUT bytes → finalize → wait for `ready` (F-10). */
async function uploadMedia(page: Page, kind: 'asset' | 'cover', bytes: Buffer): Promise<string> {
  const { mediaId, uploadUrl } = await api<{ mediaId: string; uploadUrl: string }>(page, 'post', '/media/uploads', {
    kind,
    contentType: 'image/png',
    size: bytes.length,
  });
  const put = await page.context().request.fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, data: bytes });
  expect(put.status()).toBe(200);
  await api(page, 'post', `/media/${mediaId}/finalize`);
  await expect
    .poll(async () => (await api<{ status: string }>(page, 'get', `/media/${mediaId}`)).status, { timeout: 30_000 })
    .toBe('ready');
  return mediaId;
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

const check = (page: Page, key: string) => page.locator(`[data-testid="publier-checklist"] [data-check="${key}"]`);

test.describe('Studio 5F Publier — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  let chapterId = '';
  let pageId = '';
  let workSlug = '';

  test('5F-1: the screen — eyebrow, title, checklist with its blockers, publish disabled', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E 5F Publier ${Date.now()}`);
    const chapter = await api<{ id: string }>(page, 'post', `/projects/${slug}/chapters`, { title: 'La rencontre', number: 1 });
    chapterId = chapter.id;
    const card = await api<{ id: string }>(page, 'post', `/projects/${slug}/pages`, { chapterId, title: 'Planche 1' });
    pageId = card.id;

    await page.goto(`/projet/${slug}/publier?ch=1`);
    await expect(page.getByText('Publier Chapitre 1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Mettre en ligne' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Avant de publier' })).toBeVisible();

    // A fresh chapter: one planche at « scénario », no file, no cover, no résumé.
    for (const key of ['planches', 'couverture', 'resume', 'fichiers']) {
      await expect(check(page, key)).toHaveAttribute('data-blocking', 'true');
    }
    for (const key of ['corrections', 'avertissements', 'credits']) {
      await expect(check(page, key)).toHaveAttribute('data-blocking', 'false');
    }
    await expect(page.getByText('4 points bloquants')).toBeVisible();
    await expect(check(page, 'planches')).toContainText('1 planche validée');
    await expect(check(page, 'planches')).toContainText('0 sur 1 P.01');
    await expect(check(page, 'couverture')).toContainText('Manquante');
    await expect(check(page, 'resume')).toContainText('0 caractères sur 120 minimum');
    await expect(page.getByText("Une planche non validée peut être publiée si le groupe l'accepte", { exact: false })).toBeVisible();

    await expect(page.getByRole('button', { name: 'Publier le chapitre' })).toBeDisabled();
    // The reader serves online chapters only.
    await expect(page.getByRole('button', { name: 'Aperçu lecteur' })).toBeDisabled();

    // Row actions navigate to the screen that fixes them.
    await expect(check(page, 'planches').getByRole('link', { name: 'Voir le relais' })).toHaveAttribute('href', `/projet/${slug}?tab=relais&ch=1`);
    await expect(check(page, 'couverture').getByRole('link', { name: 'Importer' })).toHaveAttribute('href', `/projet/${slug}?tab=infos&view=chapitre&ch=1`);
  });

  test('5F-2: « Exporter ▾ » opens the anchored menu; every export is listed and live (CS-9)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/publier?ch=1`);
    // The Studio bar has its own « Exporter »; the Publier header's comes after it.
    await page.getByRole('button', { name: 'Exporter' }).last().click();
    const menu = page.getByRole('menu', { name: 'Exporter' });
    await expect(menu).toBeVisible();
    for (const label of ['PDF planches', 'Images PNG', 'Scénario', 'Scénario découpé en cases', 'PDF prêt-presse', 'Dossier éditeur', 'Sources complètes']) {
      await expect(menu.getByRole('menuitem', { name: new RegExp(`^${label}`) }).first()).not.toHaveAttribute('aria-disabled', 'true');
    }
    await expect(menu).not.toContainText('bientôt');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  test('5F-2b: the access hint states the live MR-1 rule for a supporters-only chapter (no « coming soon »)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/publier?ch=1`);
    await expect(page.getByText('Gratuit pour tout le lectorat.')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('combobox', { name: 'Accès' }).click();
    await page.getByRole('option', { name: 'Soutiens seulement' }).click();
    await expect(page.getByText('Réservé aux personnes qui soutiennent l’œuvre : pour le reste du lectorat, le chapitre reste verrouillé.')).toBeVisible();
    await expect(page.getByText(/arrive avec les abonnements/)).toHaveCount(0);
  });

  test('5F-3: the server re-runs the checklist — a direct POST is refused with the blockers', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const res = await page.context().request.post(`${API}/chapters/${chapterId}/publish`, {
      data: { premium: false, allowComments: true, allowOffline: false, readingVersion: true, notifyFollowers: false },
    });
    expect(res.status()).toBe(409);
    const body = (await res.json()) as { blockers: string[] };
    expect(body.blockers).toEqual(expect.arrayContaining(['couverture', 'resume', 'fichiers']));
  });

  test('5F-4: « Enregistrer le brouillon » keeps the release options', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/publier?ch=1`);
    await page.getByText('Autoriser le téléchargement hors-ligne').click();
    await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Brouillon enregistré.' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('checkbox', { name: 'Autoriser le téléchargement hors-ligne' })).toBeChecked({ timeout: 15_000 });
  });

  test('5F-5: once cover, résumé and file are there, « version de lecture » lifts the last blocker and publishes', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // The planche's encrage (planche format, 1400 × 1900) and the chapter cover.
    const art = await uploadMedia(page, 'asset', png(1400, 1900));
    await api(page, 'post', `/projects/${slug}/assets`, { mediaId: art, filename: 'planche-01.png', kind: 'encrage', pageId });
    const cover = await uploadMedia(page, 'cover', png(600, 800));
    await api(page, 'patch', `/chapters/${chapterId}`, { coverImage: { mediaId: cover }, resume: RESUME });

    await page.goto(`/projet/${slug}/publier?ch=1`);
    await expect(page.getByText('1 point bloquant')).toBeVisible({ timeout: 15_000 });
    await expect(check(page, 'planches')).toHaveAttribute('data-blocking', 'true');
    await expect(check(page, 'fichiers')).toContainText('1 planche en B5');
    const publish = page.getByRole('button', { name: 'Publier le chapitre' });
    await expect(publish).toBeDisabled();

    await page.getByText('Marquer comme version de lecture').click();
    await expect(publish).toBeEnabled();
    await publish.click();
    await expect(page.getByRole('status').filter({ hasText: 'Le chapitre est en ligne.' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/En ligne depuis le/)).toBeVisible();
    await expect(publish).toBeDisabled();

    // DR-4 reads the chapter's reader pages: one planche, its image signed for the reader.
    const ws = await api<{ workSlug: string }>(page, 'get', `/projects/${slug}`);
    workSlug = ws.workSlug;
    const pages = await api<{ pages: { image: string | null }[] }>(page, 'get', `/works/${workSlug}/chapters/1/pages`);
    expect(pages.pages).toHaveLength(1);
    expect(pages.pages[0]!.image).toMatch(/^https?:\/\//);
    await expect(page.getByRole('link', { name: 'Aperçu lecteur' })).toHaveAttribute('href', `/lecteur/${workSlug}?chapitre=1`);
  });

  test('5F-6: an online chapter cannot be published twice', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const res = await page.context().request.post(`${API}/chapters/${chapterId}/publish`, {
      data: { premium: false, allowComments: true, allowOffline: false, readingVersion: true, notifyFollowers: false },
    });
    expect(res.status()).toBe(409);
  });

  test('5F-7: no horizontal overflow at 375 and 768', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/projet/${slug}/publier?ch=1`);
      await expect(page.getByRole('heading', { name: 'Mettre en ligne' })).toBeVisible({ timeout: 15_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
  });
});
