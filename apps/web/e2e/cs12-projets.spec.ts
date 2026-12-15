/**
 * Studio 3A « Ce que tu produis » (/projets) — the CS-12 dashboard reworked to the redesign
 * (`Studio - Directions.dc.html` #3a): one table (Projet · À faire · Avancement · Publication · Action)
 * of the active projects + collections, the « ⋯ » row menu, « ＋ Nouveau projet », « Archivés · N ».
 *
 * Real backend + seeded e2e DB (apps/api/prisma/e2e-seed.js). Signed-in creator:
 * qa_e2e_cs12_owner@test.com / password123 (e2e-cs12-owner, scénariste), who owns 4 projects
 * (en cours, en révision, en pause, publié) and one illustration collection ("E2E CS12 · Carnet",
 * slug e2e-cs12-carnet, 3 members). Other specs' seeds may add more projects to this account, so no
 * assertion counts rows. The archive and rename tests put the data back as they found it.
 *
 * Split-test convention: run only this spec + the auth/nav smoke, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';

async function loginAsOwner(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(OWNER_EMAIL);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

const activeList = (page: Page) => page.getByRole('list', { name: 'Projets actifs' });
const archivedList = (page: Page) => page.getByRole('list', { name: 'Projets archivés' });
const row = (page: Page, title: string) => activeList(page).locator('li.ep-projets-row', { hasText: title });

test('CS12-E0: logged out /projets shows the Se connecter panel (auth gate)', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: undefined });
  const page = await ctx.newPage();
  await page.goto('/projets');
  await expect(page.getByRole('heading', { name: 'Mes projets' })).toBeVisible({ timeout: 10_000 });
  // Scope to <main> — the header also renders its own always-visible "Se connecter" link.
  await expect(page.getByRole('main').getByRole('link', { name: 'Se connecter' })).toHaveAttribute(
    'href',
    '/connexion?redirect=/projets',
  );
  await ctx.close();
});

test.describe('Studio 3A — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  test('CS12-E1: eyebrow, title, Importer, Trier, the column heads, project + collection rows', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    await expect(page.getByText('Studio mes projets')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Ce que tu produis' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Importer' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Trier les projets' })).toHaveText(/Trier : activité/);

    for (const title of ['E2E CS12 · En cours', 'E2E CS12 · En révision', 'E2E CS12 · En pause', 'E2E CS12 · Publié', 'E2E CS12 · Carnet']) {
      await expect(row(page, title)).toBeVisible();
    }
    // Project meta « … · N membres »; progress « validées / total »; a publication state.
    const enCours = row(page, 'E2E CS12 · En cours');
    await expect(enCours.getByText(/membres?$/)).toBeVisible();
    await expect(enCours.getByText(/^\d+ \/ \d+$/)).toBeVisible();
    await expect(enCours.getByText(/en ligne$|^Jamais publié$|^Prêt à publier$/)).toBeVisible();
    // No standalone illustration rows — the Studio table lists projects and collections only.
    await expect(activeList(page).getByText('E2E CS12 e2e-cs12-illu-1')).toHaveCount(0);
  });

  test('CS12-E2: the collection row — « Collection · 3 illustrations », En ligne, Ouvrir → its manage view', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    const carnet = row(page, 'E2E CS12 · Carnet');
    await expect(carnet.getByText('Collection 3 illustrations')).toBeVisible();
    await expect(carnet.getByText('3 / 3')).toBeVisible();
    await expect(carnet.getByText('En ligne', { exact: true })).toBeVisible();
    await expect(carnet.getByRole('link', { name: 'Ouvrir E2E CS12 · Carnet' })).toHaveAttribute('href', /\/collection\/.+\/gerer/);
  });

  // Regression guard (bug 2026-07-31): the SEEDED projects had no Work half of the CS-1 bridge, so
  // `GET /projects/:slug` 404'd « Projet introuvable ». Nothing else opens a *seeded* workspace.
  test('CS12-E3: « Ouvrir » on a seeded project opens its Studio, not « Projet introuvable »', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    const open = row(page, 'E2E CS12 · En cours').getByRole('link', { name: 'Ouvrir E2E CS12 · En cours' });
    await expect(open).toHaveAttribute('href', '/projet/e2e-cs12-en-cours');
    await open.click();
    await expect(page).toHaveURL(/\/projet\/e2e-cs12-en-cours/);
    await expect(page.getByRole('navigation', { name: 'Sections du projet' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Projet introuvable')).toHaveCount(0);
  });

  test('CS12-E4: the « ⋯ » menu — drawn entries wired to the project routes', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    await page.getByRole('button', { name: 'Actions pour E2E CS12 · En cours' }).click();
    const menu = page.getByRole('menu', { name: 'Actions pour E2E CS12 · En cours' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Ouvrir le projet' })).toHaveAttribute('href', '/projet/e2e-cs12-en-cours');
    await expect(menu.getByRole('menuitem', { name: /Tout le tome/ })).toHaveAttribute('href', '/projet/e2e-cs12-en-cours/arrangement');
    await expect(menu.getByRole('menuitem', { name: /Membres & rôles/ })).toHaveAttribute('href', '/projet/e2e-cs12-en-cours?tab=groupe');
    await expect(menu.getByRole('menuitem', { name: 'Renommer' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Publier un chapitre' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Archiver' })).toBeVisible();
    // The menu is a floating layer: fully inside the viewport, never clipped by the table.
    const box = await menu.boundingBox();
    const vw = page.viewportSize()!.width;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(vw);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  test('CS12-E5: Archiver moves the project to « Archivés · N » (persists); Restaurer brings it back', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    await page.getByRole('button', { name: 'Actions pour E2E CS12 · Publié' }).click();
    await page.getByRole('menuitem', { name: 'Archiver' }).click();

    await expect(page.getByText(/^Archivés \d+$/)).toBeVisible();
    await expect(page.getByText('Hors ligne, modifiables')).toBeVisible();
    await expect(archivedList(page).getByText('E2E CS12 · Publié')).toBeVisible();
    await expect(row(page, 'E2E CS12 · Publié')).toHaveCount(0);

    await page.reload();
    await expect(archivedList(page).getByText('E2E CS12 · Publié')).toBeVisible({ timeout: 10_000 });

    await archivedList(page).getByRole('button', { name: 'Restaurer E2E CS12 · Publié' }).click();
    await expect(row(page, 'E2E CS12 · Publié')).toBeVisible();
    await page.reload();
    await expect(row(page, 'E2E CS12 · Publié')).toBeVisible({ timeout: 10_000 });
  });

  test('CS12-E6: Renommer edits the title inline (Enter saves, persists), then back', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    const rename = async (from: string, to: string) => {
      await page.getByRole('button', { name: `Actions pour ${from}` }).click();
      await page.getByRole('menuitem', { name: 'Renommer' }).click();
      const input = page.getByRole('textbox', { name: 'Nouveau titre' });
      await input.fill(to);
      await input.press('Enter');
      await expect(row(page, to)).toBeVisible();
    };
    await rename('E2E CS12 · En pause', 'E2E CS12 · En pause (renommé)');
    await page.reload();
    await expect(row(page, 'E2E CS12 · En pause (renommé)')).toBeVisible({ timeout: 10_000 });
    await rename('E2E CS12 · En pause (renommé)', 'E2E CS12 · En pause');
  });

  test('CS12-E7: « Trier : titre » reorders the rows alphabetically', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    await page.getByRole('combobox', { name: 'Trier les projets' }).click();
    await page.getByRole('option', { name: 'Trier : titre' }).click();
    await expect(page.getByRole('combobox', { name: 'Trier les projets' })).toHaveText(/Trier : titre/);
    // The label flips at once; the rows follow when the re-sorted list arrives, so read them until they do.
    const order = async () => {
      const titles = await activeList(page).locator('li.ep-projets-row b').allTextContents();
      return ['E2E CS12 · Carnet', 'E2E CS12 · En cours', 'E2E CS12 · En révision', 'E2E CS12 · Publié'].map((t) => titles.indexOf(t));
    };
    await expect.poll(async () => (await order()).every((i, k, all) => i >= 0 && (k === 0 || all[k - 1]! < i)), { timeout: 10_000 }).toBe(true);
  });

  test('CS12-E8: « ＋ Nouveau projet » opens the /creer wizard (CS-1)', async ({ page }) => {
    await loginAsOwner(page);
    await page.goto('/projets');
    await page.getByRole('link', { name: '＋ Nouveau projet' }).click();
    await expect(page).toHaveURL(/\/creer$/);
    await expect(page.getByRole('heading', { name: /Créer un projet/i })).toBeVisible();
  });
});

test.describe('Studio 3A — responsive sweep (375/768/1280)', () => {
  for (const width of [375, 768, 1280]) {
    test(`${width}px: no horizontal overflow, rows + actions visible, the ⋯ menu stays on screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await loginAsOwner(page);
      await page.goto('/projets');
      await expect(page.getByRole('heading', { name: 'Ce que tu produis' })).toBeVisible();
      await expect(row(page, 'E2E CS12 · En cours')).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);

      // Tap targets ≥ 44px below the desktop table.
      const open = row(page, 'E2E CS12 · En cours').getByRole('link', { name: 'Ouvrir E2E CS12 · En cours' });
      if (width < 1024) expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      await page.getByRole('button', { name: 'Actions pour E2E CS12 · En cours' }).click();
      const box = await page.getByRole('menu', { name: 'Actions pour E2E CS12 · En cours' }).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `test-results/studio-3a-${width}.png`, fullPage: true });
    });
  }
});
