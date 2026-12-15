/**
 * Studio 1E « Tout le tome » (table de montage) — replaces the CS-6 « Réorganiser les pages » grid at
 * /projet/[slug]/arrangement. Reordering now lives in the chemin de fer; what CS-6 still owns here is
 * the per-chapter « Couverture » toggle, now in each chapter row's ⋯ menu.
 *
 * Real backend + seeded e2e DB: the CS-12 owner creates a FRESH project per run, and the chapters /
 * planches are set up through the API (the same calls the Studio makes).
 *
 * Split-test convention: run this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

async function createProject(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1]!.split(/[?/]/)[0]!;
}

async function api<T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: unknown): Promise<T> {
  const res = await page.request[method](`${API}${path}`, data === undefined ? {} : { data });
  expect(res.ok(), `${method.toUpperCase()} ${path} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

/** 'YYYY-MM-DD', `days` from today. */
function dayIn(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const row = (page: Page, name: RegExp) => page.getByRole('link', { name });

test.describe.serial('Studio 1E · Tout le tome', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E 1E Tome ${Date.now()}`);

    // Ch. 1 — finished (two validated planches, so it opens collapsed); Ch. 2 — in production.
    const ch1 = await api<{ id: string }>(page, 'post', `/projects/${slug}/chapters`, { title: 'Le port', number: 1, targetPages: 2 });
    const ch2 = await api<{ id: string }>(page, 'post', `/projects/${slug}/chapters`, { title: 'La rencontre', number: 2, targetPages: 6 });
    for (const title of ['Le départ', 'Le retour']) {
      const p = await api<{ id: string }>(page, 'post', `/projects/${slug}/pages`, { chapterId: ch1.id, title });
      await api(page, 'patch', `/pages/${p.id}/stage`, { stage: 'valide' });
    }
    await api(page, 'post', `/projects/${slug}/pages`, { chapterId: ch2.id, title: 'Le quai, au matin' });
    const late = await api<{ id: string }>(page, 'post', `/projects/${slug}/pages`, { chapterId: ch2.id, title: 'Champ / contrechamp' });
    await api(page, 'patch', `/pages/${late.id}`, { dueDate: dayIn(-4) });
    const spread = await api<{ id: string }>(page, 'post', `/projects/${slug}/pages`, { chapterId: ch2.id, title: 'La marée monte' });
    await api(page, 'patch', `/pages/${spread.id}`, { fileTags: ['double'] });
    await page.close();
  });

  test('1E-E1: the Studio bar « Tout le tome » and the Planches « Table » toggle open the table de montage', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    // The workspace loads client-side; click once the Studio is drawn, not while it is still booting.
    await expect(page.getByRole('region', { name: 'Chemin de fer' })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('link', { name: 'Tout le tome' }).click();
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/arrangement`), { timeout: 20_000 }); // client navigation, slow under a loaded run
    await expect(page.getByRole('heading', { level: 1, name: 'Tout le tome' })).toBeVisible();

    await page.goto(`/projet/${slug}`);
    await expect(page.getByRole('region', { name: 'Chemin de fer' })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('group', { name: 'Vue' }).getByRole('link', { name: 'Table' }).click();
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/arrangement`), { timeout: 20_000 }); // client navigation, slow under a loaded run
  });

  test('1E-E2: one group row per chapter — a finished one collapsed — and rows that open the Atelier', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/arrangement`);
    await expect(page.getByText('Table de montage')).toBeVisible();

    const ch1 = page.getByRole('button', { name: /^Ch\. 1 Le port \d/ });
    await expect(ch1).toContainText('2 planches terminé');
    await expect(ch1).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, /Le départ/)).toHaveCount(0);
    await ch1.click();
    await expect(row(page, /Le départ/)).toBeVisible();

    // The double takes two numbers: 01 · 02 · 03–04.
    const ch2 = page.getByRole('button', { name: /^Ch\. 2 La rencontre \d/ });
    await expect(ch2).toHaveAttribute('aria-expanded', 'true');
    await expect(ch2).toContainText('4 planches 0 validée');
    await expect(row(page, /^Planche 03–04 : La marée monte/)).toContainText('Double');
    const champ = row(page, /^Planche 02 : Champ \/ contrechamp/);
    await expect(champ).toContainText('En retard');

    await champ.click();
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/revision/`), { timeout: 10_000 });
  });

  test('1E-E3: the filters auto-apply; « Bloqué » and « Avancement du tome » read the same planches', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/arrangement`);
    await page.getByRole('button', { name: 'En retard' }).click();
    await expect(page.getByRole('button', { name: 'En retard' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('link', { name: /^Planche \d/ })).toHaveCount(1);
    await expect(row(page, /Champ \/ contrechamp/)).toBeVisible();
    await page.getByRole('button', { name: 'Tout' }).click();

    const blocked = page.getByRole('region', { name: 'Bloqué' });
    await expect(blocked).toContainText('P.02 en retard de 4 j');
    // Planned = Ch. 1 (2) + Ch. 2 (6); two planches validated so far.
    await expect(page.getByRole('region', { name: 'Avancement du tome' })).toContainText('2 / 8');
    await expect(page.getByRole('region', { name: 'Densité du tome' }).locator('.ep-tome-dot')).toHaveCount(8);
  });

  test('1E-E4: « ＋ Ajouter une planche » adds a planche to the current chapter', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/arrangement?ch=2`);
    await expect(page.getByRole('link', { name: /^Planche \d/ })).toHaveCount(3);
    await page.getByRole('button', { name: /Ajouter une planche/ }).click();
    await expect(page.getByRole('link', { name: /^Planche \d/ })).toHaveCount(4, { timeout: 8_000 });
    await expect(page.getByRole('button', { name: /^Ch\. 2 La rencontre \d/ })).toContainText('5 planches');
  });

  // CS-6 (user 2026-08-01) — « Couverture » is a per-chapter toggle on the ordinary chapter PATCH.
  test('1E-E5: the chapter ⋯ menu toggles the cover, and it survives a reload', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/arrangement?ch=2`);
    const first = row(page, /^Planche 01 : Le quai, au matin/);
    await expect(first).toContainText('Couv.'); // a new chapter opens on a cover (DB default)

    await page.getByRole('button', { name: 'Options du chapitre 2' }).click();
    await page.getByRole('menuitem', { name: 'Retirer la couverture' }).click();
    await expect(page.getByRole('status')).toHaveText('Couverture retirée', { timeout: 8_000 });
    await expect(first).not.toContainText('Couv.');

    await page.reload();
    await expect(row(page, /^Planche 01 : Le quai, au matin/)).not.toContainText('Couv.', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Options du chapitre 2' }).click();
    await page.getByRole('menuitem', { name: 'Ouvrir sur une couverture' }).click();
    await expect(page.getByRole('status')).toHaveText('Couverture activée', { timeout: 8_000 });
    await expect(row(page, /^Planche 01 : Le quai, au matin/)).toContainText('Couv.');
  });

  test('1E-E6: 375 / 768 / 1280 — no overflow; the columns appear from tablet up', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/arrangement`);
    await expect(page.getByRole('link', { name: /^Planche \d/ }).first()).toBeVisible();
    const colhead = page.locator('.ep-tome-colhead');

    await page.setViewportSize({ width: 375, height: 800 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await expect(colhead).toBeHidden();
    const chip = (await page.getByRole('button', { name: 'En retard' }).boundingBox())!;
    expect(chip.height).toBeGreaterThanOrEqual(44);

    await page.setViewportSize({ width: 768, height: 900 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await expect(colhead).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    const cols = await colhead.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(cols).toBe(6); // PL. · TITRE · ÉTAPE · ASSIGNÉ·E · ÉCHÉANCE · FICHIERS
  });
});
