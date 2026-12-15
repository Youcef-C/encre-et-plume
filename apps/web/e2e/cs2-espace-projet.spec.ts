/**
 * CS-2 "Espace projet" — scoped e2e acceptance suite.
 *
 * Real backend + seeded e2e DB. The CS-12 owner fixture (qa_e2e_cs12_owner@test.com /
 * password123, scénariste) creates FRESH projects via the /creer wizard for this spec: CS-2's
 * `GET /projects/:slug` requires a linked Work (the CS-1 create transaction), and the CS-12 seed
 * fixtures (e2e-cs12-*) are plain Project rows with no Work — they 404 the workspace endpoint by
 * design, so they can't be reused here. Non-member gating uses qa_e2e_cs13_stranger@test.com
 * (signed-in, owns/collaborates on nothing here).
 *
 * No project-delete endpoint exists yet — titles are timestamp-uniquified and left in place.
 * Split-test convention: run this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const STRANGER_EMAIL = 'qa_e2e_cs13_stranger@test.com';
const COVER_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');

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

/** Creates a project via the /creer wizard's fast "Configurer plus tard" path (Manga, step 2 —
 *  title only), optionally toggling visibility to Public first. Returns the slug parsed from the
 *  resulting /projet/{slug} redirect (F6: wizard success now routes to the workspace, not /projets). */
async function createProject(page: Page, title: string, opts?: { public?: boolean }): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click(); // step 1 → 2
  await page.getByLabel('Titre du projet').fill(title);
  if (opts?.public) {
    await page.getByRole('radio', { name: 'Public' }).click();
  }
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1];
}

test('CS2-E0: logged out /projet/{slug} redirects to sign-in', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: undefined });
  const page = await ctx.newPage();
  await page.goto('/projet/whatever-slug');
  await expect(page).toHaveURL(/\/connexion\?next=\/projet\/whatever-slug/, { timeout: 10_000 });
  await ctx.close();
});

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
/** Studio rework: the kanban is gone. Planches live on the Planches tab's chemin de fer. */
const strip = (page: Page) => page.getByRole('region', { name: 'Chemin de fer' });
/** The strip's « Chapitre N » eyebrow (the h1 under it is the chapter's title, « Chapitre N » too when auto-named). */
const chapterEyebrow = (page: Page, n: number) => strip(page).locator('.ep-eyebrow', { hasText: new RegExp(`^Chapitre ${n}$`) });
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Sections du projet' });
const plancheLink = (page: Page, num: string) => strip(page).getByRole('link', { name: new RegExp(`^Planche ${num} : `) });

/** A chapter and one planche through the API the Planches tab uses. */
async function seedPlanche(page: Page, slug: string) {
  const ch = await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} });
  expect(ch.ok()).toBe(true);
  const created = await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: (await ch.json()).id } });
  expect(created.ok()).toBe(true);
}

test.describe('CS-2 Espace projet — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  const baseTitle = `E2E CS2 Workspace ${Date.now()}`;
  let currentTitle = baseTitle;

  test('CS2-E1: creating a project lands on /projet/{slug} — Studio bar + the six section links', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, baseTitle);

    // Studio bar (redesign « Studio - Directions »).
    const bar = page.getByRole('banner');
    await expect(bar.getByRole('link', { name: '‹ Projets' })).toHaveAttribute('href', '/projets');
    await expect(bar.getByRole('link', { name: baseTitle, exact: true })).toHaveAttribute('href', `/projet/${slug}`);
    await expect(bar.getByRole('link', { name: 'Tout le tome' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Publier', exact: true })).toBeVisible();

    // Section links, Planches current by default.
    await expect(tabs(page).getByRole('link')).toHaveCount(6);
    for (const label of ['Planches', 'Scénario du chapitre', 'Relais', 'Fichiers', 'Groupe', 'Infos']) {
      await expect(tabs(page).getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    await expect(tabs(page).getByRole('link', { name: 'Planches', exact: true })).toHaveAttribute('aria-current', 'page');

    // Fresh project: no chapter yet, so no chemin de fer to add a planche to.
    await expect(strip(page).getByText("Ce projet n'a pas encore de chapitre.")).toBeVisible();
    await expect(strip(page).getByRole('button', { name: '＋', exact: true })).toHaveCount(0);
  });

  test('CS2-E2: PLANCHES — a chapter, then « ＋ » adds a planche; « Changer d’étape › Nemu » persists', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);

    await page.getByRole('complementary', { name: 'Chapitres' }).getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(chapterEyebrow(page, 1)).toBeVisible({ timeout: 8_000 });
    await strip(page).getByRole('button', { name: '＋', exact: true }).click();
    await page.getByRole('menuitem', { name: 'À la fin du chapitre' }).click();
    await expect(plancheLink(page, '01')).toHaveAccessibleName(/^Planche 01 : Scénario/, { timeout: 8_000 });

    await plancheLink(page, '01').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Changer d'étape/ }).click();
    await page.getByRole('menuitem', { name: /Nemu/ }).click();
    await expect(plancheLink(page, '01')).toHaveAccessibleName(/^Planche 01 : Nemu/, { timeout: 8_000 });

    // Reload — the stage change persisted server-side, not just optimistic local state.
    await page.reload();
    await expect(plancheLink(page, '01')).toHaveAccessibleName(/^Planche 01 : Nemu/, { timeout: 10_000 });
  });

  test('CS2-E3: keyboard move — Shift+F10 opens the planche menu; « Changer d’étape › Corrections » by keyboard', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);

    await plancheLink(page, '01').focus();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Planche 01' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: /Changer d'étape/ }).press('Enter');
    await page.getByRole('menu').getByRole('menuitem', { name: /Corrections/ }).press('Enter');
    await expect(plancheLink(page, '01')).toHaveAccessibleName(/^Planche 01 : Corrections/, { timeout: 8_000 });

    await page.reload();
    await expect(plancheLink(page, '01')).toHaveAccessibleName(/^Planche 01 : Corrections/, { timeout: 10_000 });
  });

  // Studio 5C « La fiche publique ». Labels are exact: « Titre » would also match « Titre alternatif ».
  test('CS2-E4: INFOS — edit Titre / Résumé / Étiquettes, "Enregistré" appears, values persist on reload; header title updates', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=infos`);

    const newTitle = `${baseTitle} — modifié`;
    await page.getByLabel('Titre', { exact: true }).fill(newTitle);
    await page.getByLabel('Résumé', { exact: true }).fill('Un synopsis e2e CS-2.');
    // Étiquettes come from the F-20 vocabulary (never free text).
    await page.getByRole('button', { name: '＋ ajouter' }).click();
    await page.getByRole('combobox', { name: 'Ajouter une étiquette' }).fill('drame');
    await page.getByRole('combobox', { name: 'Ajouter une étiquette' }).press('Enter');
    await page.getByRole('button', { name: 'Enregistrer' }).click();

    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Retirer drame' })).toBeVisible();
    // The Studio bar's title updates live from the save response.
    await expect(page.getByText(newTitle, { exact: true }).first()).toBeVisible();

    await page.reload();
    await page.goto(`/projet/${slug}?tab=infos`);
    await expect(page.getByLabel('Titre', { exact: true })).toHaveValue(newTitle);
    await expect(page.getByLabel('Résumé', { exact: true })).toHaveValue('Un synopsis e2e CS-2.');
    await expect(page.getByRole('button', { name: 'Retirer drame' })).toBeVisible();

    currentTitle = newTitle;
  });

  test('CS2-E5: COVER — « Changer » uploads the cover, shows "Enregistré" and it persists on reload (Work.coverImage write)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=infos`);

    await expect(page.getByRole('button', { name: 'Changer' })).toBeVisible();
    await expect(page.getByText('Couverture de l’œuvre manquante')).toBeVisible(); // « À compléter » list
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(COVER_FIXTURE);

    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByAltText("Couverture de l'œuvre")).toBeVisible();
    await expect(page.getByText('Couverture de l’œuvre manquante')).toHaveCount(0);

    // Reload: `GET /projects/:slug` returns `cover: work.coverImage` (projects.service.ts getWorkspace) —
    // so a persisted cover after reload proves the write landed on Work.coverImage, the same field
    // DR-3's Œuvre hero reads. The hero itself is unobservable end-to-end here because the project's
    // linked Work is unpublished (`publishedAt: null` at creation — CS-9 publish is a separate,
    // unbuilt story) and `WorksService.getWork` 404s any unpublished slug regardless of viewer.
    await page.reload();
    await page.goto(`/projet/${slug}?tab=infos`);
    await expect(page.getByAltText("Couverture de l'œuvre")).toBeVisible({ timeout: 10_000 });
  });

  test('CS2-E6: deep-link ?tab=infos opens on INFOS; tab click updates the URL', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=infos`);
    await expect(tabs(page).getByRole('link', { name: 'Infos', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel('Titre', { exact: true })).toBeVisible();
    // ?view=chapitre opens 5E « La fiche du chapitre » (this project has a chapter since CS2-E2);
    // « ‹ Fiche de l’œuvre » comes back to 5C.
    await page.goto(`/projet/${slug}?tab=infos&view=chapitre`);
    await expect(page.getByRole('heading', { name: 'La fiche du chapitre' })).toBeVisible();
    await page.getByRole('link', { name: '‹ Fiche de l’œuvre' }).click();
    await expect(page.getByRole('heading', { name: 'La fiche publique' })).toBeVisible();

    // Discussion and Soutien are gone (Studio rework D1): the project thread lives in the Messages widget.
    await tabs(page).getByRole('link', { name: 'Fichiers', exact: true }).click();
    await expect(page).toHaveURL(/\?tab=fichiers/);
    await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible();

    await tabs(page).getByRole('link', { name: 'Groupe', exact: true }).click();
    await expect(page).toHaveURL(/\?tab=groupe/);
    await expect(page.getByRole('heading', { name: 'Qui fait quoi' })).toBeVisible();

    await tabs(page).getByRole('link', { name: 'Relais', exact: true }).click();
    await expect(page).toHaveURL(/\?tab=relais/);
    await expect(tabs(page).getByRole('link', { name: 'Relais', exact: true })).toHaveAttribute('aria-current', 'page');

    await tabs(page).getByRole('link', { name: 'Scénario du chapitre', exact: true }).click();
    await expect(page).toHaveURL(/\?tab=scenario/);
    await expect(page.getByRole('group', { name: 'Document' })).toBeVisible({ timeout: 10_000 });

    await tabs(page).getByRole('link', { name: 'Planches', exact: true }).click();
    await expect(page).not.toHaveURL(/\?tab=/);
    await expect(strip(page)).toBeVisible();
  });
});

test.describe('CS-2 Espace projet — authorization (non-member)', () => {
  test.describe.configure({ mode: 'serial' });

  let privateSlug = '';
  let publicSlug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    privateSlug = await createProject(page, `E2E CS2 Privé ${Date.now()}`);
    publicSlug = await createProject(page, `E2E CS2 Public ${Date.now()}`, { public: true });
    await page.close();
  });

  test('CS2-E7a: non-member on a private (default) project → "Projet introuvable" error card, no leak', async ({ page }) => {
    await login(page, STRANGER_EMAIL);
    await page.goto(`/projet/${privateSlug}`);
    await expect(page.getByText('Projet introuvable')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('link', { name: '‹ Projets' })).toBeVisible();
  });

  test('CS2-E7b: non-member on a public project → read-only Studio (no chapter or planche creation, INFOS read-only)', async ({ page }) => {
    await login(page, STRANGER_EMAIL);
    await page.goto(`/projet/${publicSlug}`);

    await expect(tabs(page)).toBeVisible({ timeout: 10_000 });
    await expect(strip(page)).toBeVisible();
    await expect(page.getByRole('button', { name: '＋ Nouveau chapitre' })).toHaveCount(0);
    await expect(strip(page).getByRole('button', { name: '＋', exact: true })).toHaveCount(0);

    await tabs(page).getByRole('link', { name: 'Infos', exact: true }).click();
    await expect(page.getByLabel('Titre', { exact: true })).toHaveAttribute('readonly', '');
    // 5C read-only: the hatched cover frame stays, but « Changer » (and its hidden file input),
    // « Enregistrer » and « ＋ ajouter » are absent for a non-member.
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Changer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '＋ ajouter' })).toHaveCount(0);
  });
});

test.describe('CS-2 Espace projet — responsive sweep (375/768/1280)', () => {
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS2 Responsive ${Date.now()}`);
    await seedPlanche(page, slug); // content for the chemin de fer to lay out
    await page.close();
  });

  for (const { width, label } of [
    { width: 375, label: '375px' },
    { width: 768, label: '768px' },
    { width: 1280, label: '1280px' },
  ]) {
    test(`${label} — PLANCHES + INFOS: no page-level horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await login(page, OWNER_EMAIL);

      await page.goto(`/projet/${slug}`);
      await expect(plancheLink(page, '01')).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.screenshot({ path: `test-results/cs2-tableau-${width}.png`, fullPage: true });

      await tabs(page).getByRole('link', { name: 'Infos', exact: true }).click();
      await expect(page.getByLabel('Titre', { exact: true })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.screenshot({ path: `test-results/cs2-infos-${width}.png`, fullPage: true });
    });
  }
});
