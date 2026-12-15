/**
 * CS-12 Studio 3A « Ce que tu produis » — the tools the first pass left out: the title search and the
 * « Type » / « Statut » filters (induced, kept in the URL), « Importer » (planche images → a new manga
 * project), and the ⋯ menu's « Dupliquer » (a copy built by the project-jobs worker) and « Exporter le
 * projet » (the sources archive, downloaded once built).
 *
 * Real backend + seeded e2e DB: qa_e2e_cs12_owner@test.com / password123 owns the « E2E CS12 · … »
 * projects and the « E2E CS12 · Carnet » collection (see cs12-projets.spec.ts). Projects made here carry a
 * timestamp so reruns never collide. The worker runs from playwright.config's webServer.
 * Split-test convention: run this spec + the auth/nav smoke only.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { plancheFile } from './fixtures/png';

async function login(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill('qa_e2e_cs12_owner@test.com');
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

const activeList = (page: Page) => page.getByRole('list', { name: 'Projets actifs' });
const row = (page: Page, title: string) => activeList(page).locator('li.ep-projets-row', { hasText: title });

test.describe.serial('CS-12 Projets: search, filters, Importer, Dupliquer, Exporter le projet', () => {
  const stamp = Date.now();
  const imported = `Import ${stamp}`;

  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('the title search narrows the list and lands in the URL', async ({ page }) => {
    await page.goto('/projets');
    await expect(row(page, 'E2E CS12 · En pause')).toBeVisible();
    await page.getByRole('searchbox', { name: 'Rechercher un projet' }).fill('révision');
    await expect(page).toHaveURL(/\/projets\?q=r%C3%A9vision/);
    await expect(row(page, 'E2E CS12 · En révision')).toBeVisible();
    await expect(row(page, 'E2E CS12 · En pause')).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Rechercher un projet' }).fill('zzz introuvable');
    await expect(page.getByText('Aucun résultat')).toBeVisible();
  });

  test('« Type : Collections » keeps the collections; « Statut » reads back from the URL', async ({ page }) => {
    await page.goto('/projets');
    await page.getByRole('combobox', { name: 'Filtrer par type' }).click();
    await page.getByRole('option', { name: 'Collections' }).click();
    await expect(page).toHaveURL(/type=collections/);
    await expect(row(page, 'E2E CS12 · Carnet')).toBeVisible();
    await expect(row(page, 'E2E CS12 · En cours')).toHaveCount(0);

    await page.goto('/projets?statut=en-pause');
    await expect(page.getByRole('combobox', { name: 'Filtrer par statut' })).toHaveText(/En pause/);
    await expect(row(page, 'E2E CS12 · En pause')).toBeVisible();
    await expect(row(page, 'E2E CS12 · Publié')).toHaveCount(0);
  });

  test('« Importer » makes a manga project from planche images and opens it', async ({ page }) => {
    await page.goto('/projets');
    await page.getByRole('button', { name: 'Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer un projet' });
    await dialog.getByRole('textbox', { name: 'Titre du projet' }).fill(imported);
    await dialog.getByLabel('Planches à importer').setInputFiles([plancheFile('P2.png'), plancheFile('P1.png')]);
    await expect(dialog.getByRole('listitem').first()).toContainText('P1.png'); // file-name order
    await dialog.getByRole('button', { name: 'Importer 2 planches' }).click();
    await expect(page).toHaveURL(/\/projet\/import-/, { timeout: 60_000 });
  });

  test('« Exporter le projet » downloads a sound sources archive of the UPLOADED (re-encoded) images', async ({ page }) => {
    await page.goto(`/projets?q=${encodeURIComponent(imported)}`);
    await page.getByRole('button', { name: `Actions pour ${imported}` }).click();
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('menuitem', { name: 'Exporter le projet' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^import-.*-sources\.zip$/);
    // The uploads were EXIF-stripped on finalize (their stored size differs from the upload's): the archive must
    // still be whole. End-of-central-directory: projet.json + the two planches, and the directory where it says.
    const zip = readFileSync((await file.path())!);
    const end = zip.subarray(zip.length - 22);
    expect(end.readUInt32LE(0)).toBe(0x06054b50);
    expect(end.readUInt16LE(10)).toBe(3);
    expect(zip.readUInt32LE(end.readUInt32LE(16))).toBe(0x02014b50);
  });

  test('« Dupliquer » builds a copy of the project and lists it', async ({ page }) => {
    await page.goto(`/projets?q=${encodeURIComponent(imported)}`);
    await page.getByRole('button', { name: `Actions pour ${imported}` }).click();
    await page.getByRole('menuitem', { name: 'Dupliquer' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'La copie est prête.' })).toBeVisible({ timeout: 60_000 });
    await expect(row(page, `${imported} (copie)`)).toBeVisible();
    await page.getByRole('link', { name: 'Ouvrir la copie' }).click();
    await expect(page).toHaveURL(/\/projet\/import-.*-copie/);
  });

  test('the tools wrap without horizontal overflow on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/projets');
    await expect(page.getByRole('searchbox', { name: 'Rechercher un projet' })).toBeVisible();
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});
