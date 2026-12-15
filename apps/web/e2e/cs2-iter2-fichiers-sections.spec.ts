/**
 * CS-2 (post-CS-3) ITER 2 — per-type FICHIERS sections gap closures + UX asks.
 *
 * Covers what cs2-card-modal.spec.ts / cs3-fichiers.spec.ts did not (round-1 e2e was never updated
 * for iter 2): fillability of PAGE/RÉFÉRENCES via the import type selector and section re-typing,
 * "＋ Lier" label, "Retirer" (unlink), Fichiers « ⋯ › Supprimer » (delete asset, Studio 5A), the removed
 * `GET /pages/:id/versions` 404, and a breakpoint pass.
 *
 * Studio rework (2026-12-13): the kanban card modal and its per-type FICHIERS sections (« ＋ Lier »,
 * « Retirer », reclassification) are gone — files are typed at import on the 5A Fichiers table, and the
 * link / unlink / re-type rules are covered at the API level by cs3-multilink.spec.ts. What stays here is the
 * Fichiers table: typed import, « ⋯ › Supprimer », the row buttons, the retired route and the breakpoints.
 *
 * Split-test convention: this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const STRANGER_EMAIL = 'qa_e2e_cs13_stranger@test.com';

const IMAGE_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');
const TXT_FIXTURE = path.join(__dirname, 'fixtures/cs3-notes.txt');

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

async function createProject(page: Page, title: string, opts?: { public?: boolean }): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  if (opts?.public) {
    await page.getByRole('radio', { name: 'Public' }).click();
  }
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1];
}

const API = 'http://localhost:3001';

/** A chapter and one planche (« Page 1 ») through the API the Planches tab uses. */
async function seedPlanche(page: Page, slug: string) {
  const ch = await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} });
  expect(ch.ok()).toBe(true);
  const created = await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: (await ch.json()).id, title: 'Page 1' } });
  expect(created.ok()).toBe(true);
}

function assetCard(page: Page, filename: string) {
  return page.locator('[data-asset-card]').filter({ hasText: filename });
}

/** Studio 5A import: « ＋ Importer » → pick the type radio → « Importer N fichier(s) ». */
async function importFiles(page: Page, files: string | string[], kind = 'Ressource') {
  await page.getByRole('button', { name: '＋ Importer' }).click();
  const modal = page.getByRole('dialog', { name: 'Importer des fichiers' });
  await modal.getByRole('radio', { name: kind, exact: true }).check({ force: true });
  await modal.getByLabel('Fichiers à importer').setInputFiles(files);
  await modal.getByRole('button', { name: /^Importer \d+ fichiers?$/ }).click();
  await expect(modal).toHaveCount(0, { timeout: 30_000 });
}

test.describe('CS-2 iter2 — Fichiers typed import, delete, row buttons (owner, fresh project)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS2 Iter2 ${Date.now()}`);
    await seedPlanche(page, slug);
    await page.close();
  });

  test('IT2-E1: the import modal\'s « Type de fichier » declares the type; the row shows it and « Filtrer » finds it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await expect(page.getByRole('button', { name: '＋ Importer' })).toBeVisible({ timeout: 10_000 });
    await importFiles(page, IMAGE_FIXTURE, 'Ressource');

    const card = assetCard(page, 'avatar-50x50.jpg');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText('Ressource', { exact: true })).toBeVisible();

    await page.getByRole('combobox', { name: 'Filtrer les fichiers' }).click();
    await page.getByRole('option', { name: 'Filtrer : ressource' }).click();
    await expect(card).toBeVisible();
  });

  test('IT2-E5: Fichiers « ⋯ » › « Supprimer » opens a ConfirmDialog; cancel keeps the row, confirm deletes it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await importFiles(page, TXT_FIXTURE);
    const card = assetCard(page, 'cs3-notes.txt');
    await expect(card).toBeVisible({ timeout: 10_000 });

    await card.getByRole('button', { name: 'Actions pour cs3-notes.txt' }).click();
    await page.getByRole('menuitem', { name: 'Supprimer cs3-notes.txt' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('Supprimer le fichier ?')).toBeVisible();
    await expect(confirm.getByText(/cs3-notes\.txt.*seront supprimés/)).toBeVisible();

    // Cancel — nothing happens.
    await confirm.getByRole('button', { name: 'Annuler' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(card).toBeVisible();

    // Confirm — the row is gone.
    await card.getByRole('button', { name: 'Actions pour cs3-notes.txt' }).click();
    await page.getByRole('menuitem', { name: 'Supprimer cs3-notes.txt' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer' }).click();
    await expect(assetCard(page, 'cs3-notes.txt')).toHaveCount(0, { timeout: 10_000 });
  });

  test('IT2-E6: each Fichiers row ends on real buttons — « Ouvrir » + « ⋯ » (Historique des versions / Supprimer)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    const card = assetCard(page, 'avatar-50x50.jpg');
    await expect(card).toBeVisible({ timeout: 10_000 });

    const ouvrir = card.getByRole('button', { name: 'Ouvrir avatar-50x50.jpg' });
    const more = card.getByRole('button', { name: 'Actions pour avatar-50x50.jpg' });
    for (const btn of [ouvrir, more]) {
      await expect(btn).toBeVisible();
      const box = await btn.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(30); // real button, not a bare link
    }
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Historique des versions de avatar-50x50.jpg' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Supprimer avatar-50x50.jpg' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('IT2-E7: the removed interim per-card versioning route 404s (GET /pages/:id/versions)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const workspace = await page.request.get(`http://localhost:3001/projects/${slug}`);
    expect(workspace.ok()).toBe(true);
    const body = await workspace.json();
    const p1 = body.pages.find((p: { title: string }) => p.title === 'Page 1');
    expect(p1).toBeTruthy();
    expect(Array.isArray(p1.linkedFiles)).toBe(true);
    expect(p1.version).toBeUndefined();

    const res = await page.request.get(`http://localhost:3001/pages/${p1.id}/versions`);
    expect(res.status()).toBe(404);
  });
});

test.describe('CS-2 iter2 — non-member (public project) sees none of the new write affordances', () => {
  let publicSlug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    publicSlug = await createProject(page, `E2E CS2 Iter2 Public ${Date.now()}`, { public: true });
    await seedPlanche(page, publicSlug);
    await page.close();
  });

  test('RO-IT2-1: a non-member sees no « Importer » and no Supprimer on Fichiers', async ({ page }) => {
    await login(page, STRANGER_EMAIL);
    await page.goto(`/projet/${publicSlug}?tab=fichiers`);
    await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: '＋ Importer' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: /Supprimer/ })).toHaveCount(0);
  });
});

test.describe('CS-2 iter2 — responsive sweep (375/768/1280): the Fichiers table', () => {
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS2 Iter2 Responsive ${Date.now()}`);
    await seedPlanche(page, slug);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await importFiles(page, IMAGE_FIXTURE);
    await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 30_000 });
    await page.close();
  });

  for (const { width, label } of [
    { width: 375, label: '375px' },
    { width: 768, label: '768px' },
    { width: 1280, label: '1280px' },
  ]) {
    test(`${label} — Fichiers table: no horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await login(page, OWNER_EMAIL);
      await page.goto(`/projet/${slug}?tab=fichiers`);
      await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      if (width === 375) {
        await page.screenshot({ path: `test-results/cs2-iter2-fichiers-table-${width}.png`, fullPage: true });
      }
    });
  }
});
