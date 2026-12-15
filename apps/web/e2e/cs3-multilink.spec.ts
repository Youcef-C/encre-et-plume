/**
 * CS-3 delta — "Multi-card linking" (story, Backend, 2026-07-14) — scoped e2e acceptance suite.
 *
 * A `scenario`/`texte`/`ref` asset may be linked to MULTIPLE page cards (add, idempotent); a
 * `dessin`/`page` asset stays single-card (re-link replaces). Covers: multi-link add (A1/A4),
 * per-card unlink (A5), delete removes ALL links (A7), the Studio 5A PLANCHE cell « 01 +1 » (A8),
 * add-vs-replace picker UI copy incl. the disabled "déjà liée à cette carte" row (F2/F3), and a
 * single-type replace re-verification (A2, non-regression).
 *
 * Studio rework (2026-12-13): the kanban card modal and its « Lier · ajouter / remplacer » picker are
 * retired (the Atelier replaces the card modal; the 5A Fichiers table names the destination at import),
 * so the links are written through the CS-3 link API and read back from the server (workspace
 * `linkedFiles`) and the Fichiers PLANCHE cell. The picker-copy checks (F2/F3) went with the picker.
 *
 * Reuses the CS-12 seeded owner account (see cs3-fichiers.spec.ts's header note / e2e-seed.js).
 * Split-test convention: this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';

const IMAGE_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');
const SCENARIO_TXT_FIXTURE = path.join(__dirname, 'fixtures/cs3-scenario-brief.txt');

const API = 'http://localhost:3001';

/** Studio 5A import: « ＋ Importer » → type « Ressource » (project-wide, no destination to pick) → import. */
async function importFiles(page: Page, files: string | string[]) {
  await page.getByRole('button', { name: '＋ Importer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
  await dialog.getByRole('radio', { name: 'Ressource', exact: true }).check({ force: true });
  await dialog.getByLabel('Fichiers à importer').setInputFiles(files);
  await dialog.getByRole('button', { name: /^Importer \d+ fichiers?$/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
}

/** The 5A table has no « Lier à une planche » action and the card modal is gone, so links go straight
 *  through the CS-3 link API. */
async function assetId(page: Page, slug: string, filename: string): Promise<string> {
  const assets = await (await page.request.get(`${API}/projects/${slug}/assets?q=${encodeURIComponent(filename)}`)).json();
  return assets.items[0].id as string;
}
async function link(page: Page, slug: string, filename: string, pageId: string, type?: 'dessin') {
  expect((await page.request.post(`${API}/assets/${await assetId(page, slug, filename)}/link`, { data: { pageId, type } })).ok()).toBe(true);
}
/** The server-derived truth: the filenames linked to a planche. */
async function linkedTo(page: Page, slug: string, pageId: string): Promise<string[]> {
  const ws = await (await page.request.get(`${API}/projects/${slug}`)).json();
  return (ws.pages.find((p: { id: string }) => p.id === pageId).linkedFiles as { filename: string }[]).map((f) => f.filename);
}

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
  return page.url().split('/projet/')[1];
}

/** One planche (the kanban is gone): a chapter first if needed, then POST /pages. Returns its id. */
async function addPlanche(page: Page, slug: string): Promise<string> {
  let ws = await (await page.request.get(`${API}/projects/${slug}`)).json();
  if (ws.chapters.length === 0) {
    expect((await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} })).status()).toBe(201);
    ws = await (await page.request.get(`${API}/projects/${slug}`)).json();
  }
  const created = await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: ws.chapters[0].id } });
  expect(created.status()).toBe(201);
  return (await created.json()).id as string;
}

function assetCard(page: Page, filename: string) {
  return page.locator('[data-asset-card]').filter({ hasText: filename });
}

test.describe('CS-3 multi-link — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  let p1 = '';
  let p2 = '';
  const title = `E2E CS3 Multilink ${Date.now()}`;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, title);
    p1 = await addPlanche(page, slug);
    p2 = await addPlanche(page, slug);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await importFiles(page, [SCENARIO_TXT_FIXTURE, IMAGE_FIXTURE]);
    await expect(assetCard(page, 'cs3-scenario-brief.txt')).toBeVisible({ timeout: 30_000 });
    await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 30_000 });
    await page.close();
  });

  test('ML-1: linking a scénario to Planche 01 attaches it there only (N1)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await link(page, slug, 'cs3-scenario-brief.txt', p1);
    expect(await linkedTo(page, slug, p1)).toContain('cs3-scenario-brief.txt');
    expect(await linkedTo(page, slug, p2)).not.toContain('cs3-scenario-brief.txt');
  });

  test('ML-2: linking the SAME scénario to Planche 02 ADDS a link — Planche 01 keeps it (A1/A4/A6/N3)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await link(page, slug, 'cs3-scenario-brief.txt', p2);
    expect(await linkedTo(page, slug, p1)).toContain('cs3-scenario-brief.txt');
    expect(await linkedTo(page, slug, p2)).toContain('cs3-scenario-brief.txt');
  });

  test('ML-3: re-linking to a planche that already has it is a no-op (no duplicate link)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await link(page, slug, 'cs3-scenario-brief.txt', p2);
    expect((await linkedTo(page, slug, p2)).filter((f) => f === 'cs3-scenario-brief.txt')).toHaveLength(1);
  });

  test('ML-4: the Fichiers PLANCHE cell shows both planches — « 01 +1 » (A8)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await expect(assetCard(page, 'cs3-scenario-brief.txt').getByText('01 +1', { exact: true })).toBeVisible({ timeout: 10_000 });
  });

  test('ML-6: single-type (dessin) re-link still REPLACES — byte-identical to pre-multilink behavior (A2, non-regression)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // The 5A import files the image as a « Ressource » (ref, multi-link): the first link declares it a dessin (B8 re-type).
    await link(page, slug, 'avatar-50x50.jpg', p1, 'dessin');
    expect(await linkedTo(page, slug, p1)).toContain('avatar-50x50.jpg');
    await link(page, slug, 'avatar-50x50.jpg', p2);
    // Replaced, not added: Planche 01 loses it, Planche 02 gains it.
    expect(await linkedTo(page, slug, p1)).not.toContain('avatar-50x50.jpg');
    expect(await linkedTo(page, slug, p2)).toContain('avatar-50x50.jpg');
  });

  test('ML-7: deleting the shared asset (linked to both planches) removes it + ALL its links (A7)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await assetCard(page, 'cs3-scenario-brief.txt').getByRole('button', { name: 'Actions pour cs3-scenario-brief.txt' }).click();
    await page.getByRole('menuitem', { name: 'Supprimer cs3-scenario-brief.txt' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(assetCard(page, 'cs3-scenario-brief.txt')).toHaveCount(0, { timeout: 10_000 });

    expect(await linkedTo(page, slug, p1)).not.toContain('cs3-scenario-brief.txt');
    expect(await linkedTo(page, slug, p2)).not.toContain('cs3-scenario-brief.txt');
  });
});

// ML-5 — per-card unlink (A5), isolated (own project).
test.describe('CS-3 multi-link — ML-5 per-planche unlink (isolated)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';
  let p1 = '';
  let p2 = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS3 ML5 Unlink ${Date.now()}`);
    p1 = await addPlanche(page, slug);
    p2 = await addPlanche(page, slug);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await importFiles(page, SCENARIO_TXT_FIXTURE);
    await expect(assetCard(page, 'cs3-scenario-brief.txt')).toBeVisible({ timeout: 30_000 });
    await link(page, slug, 'cs3-scenario-brief.txt', p1);
    await link(page, slug, 'cs3-scenario-brief.txt', p2);
    await page.close();
  });

  test('ML-5: unlinking Planche 01 unlinks ONLY Planche 01 — Planche 02 keeps the file (A5); the PLANCHE cell drops to one planche', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const id = await assetId(page, slug, 'cs3-scenario-brief.txt');
    expect((await page.request.delete(`${API}/assets/${id}/link?pageId=${p1}`)).ok()).toBe(true);
    expect(await linkedTo(page, slug, p1)).not.toContain('cs3-scenario-brief.txt');
    expect(await linkedTo(page, slug, p2)).toContain('cs3-scenario-brief.txt');

    await page.goto(`/projet/${slug}?tab=fichiers`);
    const card = assetCard(page, 'cs3-scenario-brief.txt');
    await expect(card.getByText('02', { exact: true })).toBeVisible({ timeout: 10_000 }); // Planche 02 only now
    await expect(card.getByText(/\+\d/)).toHaveCount(0);
  });
});

test.describe('CS-3 multi-link — responsive sweep (375/768/1280)', () => {
  for (const { width, label } of [
    { width: 375, label: '375px' },
    { width: 768, label: '768px' },
    { width: 1280, label: '1280px' },
  ]) {
    test(`${label} — Fichiers PLANCHE cell « 01 +1 »: no horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await login(page, OWNER_EMAIL);
      const slug = await createProject(page, `E2E CS3 Multilink Responsive ${label} ${Date.now()}`);
      const p1 = await addPlanche(page, slug);
      const p2 = await addPlanche(page, slug);
      await page.goto(`/projet/${slug}?tab=fichiers`);
      await importFiles(page, SCENARIO_TXT_FIXTURE);
      await expect(assetCard(page, 'cs3-scenario-brief.txt')).toBeVisible({ timeout: 30_000 });
      await link(page, slug, 'cs3-scenario-brief.txt', p1);
      await link(page, slug, 'cs3-scenario-brief.txt', p2);

      await page.reload();
      await expect(assetCard(page, 'cs3-scenario-brief.txt').getByText('01 +1', { exact: true })).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      if (width === 375) {
        await page.screenshot({ path: `test-results/cs3-multilink-grid-${width}.png`, fullPage: true });
      }
    });
  }
});
