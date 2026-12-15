/**
 * MR-5 — « Revenus » › « Aperçu » and « Ma page de soutien » — scoped e2e acceptance suite.
 *
 * Real backend, read-only: seed.js gives « Lames de Brume » (owner Camille Roux, split version 1 at 100 %)
 * with its supporters and every paid month in the earnings ledger (a monthly series), Théo's upgrade to
 * « Mécène », MR-3's donations, and Yuki Moreau's own page (three tiers, one supporter). The figures
 * themselves are the API's (revenue.integration.spec.ts proves the split-version arithmetic on a real
 * Postgres); this suite checks the screen, the authorization boundary and the three widths.
 *
 * Fixtures: MR3_FAN (e2e-seed.js) is a reader with no project: the stranger for the authz checks.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const CAMILLE = 'camille.roux@seed.encre-et-plume.local';
const YUKI = 'yuki.moreau@seed.encre-et-plume.local';
const STRANGER = 'qa_e2e_mr3_fan@test.com';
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

test.describe('MR-5 « Revenus »', () => {
  test('MR5-E1 signed out: the section asks to sign in and comes back; the API answers 401', async ({ page }) => {
    await page.goto('/revenus');
    await expect(page.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/revenus');
    for (const path of ['overview', 'projects', 'trend', 'by-tier', 'activity']) {
      expect((await page.request.get(`${API}/revenue/${path}`)).status()).toBe(401);
    }
  });

  test('MR5-E2 the owner: header, summary, tabs, stat cards, projects table, chart, tiers and activity', async ({ page }) => {
    await login(page, CAMILLE);
    await page.getByRole('button', { name: /Menu de Camille Roux/ }).click();
    await page.getByRole('menuitem', { name: 'Revenus' }).click();
    await expect(page).toHaveURL('/revenus');

    await expect(page.getByRole('heading', { level: 1, name: 'Revenus' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Ma page publique/ })).toHaveAttribute('href', '/soutenir/profil/dr1-camille-roux');
    await expect(page.getByRole('link', { name: /Gérer un projet/ })).toHaveAttribute('href', '/projets');
    const summary = page.getByTestId('ep-rev-summary');
    await expect(summary).toContainText('projets');
    await expect(summary).toContainText('prochain versement le 1');
    await expect(summary).not.toContainText('·');
    const tabs = page.getByRole('navigation', { name: 'Revenus' });
    await expect(tabs.getByRole('link', { name: 'Aperçu' })).toHaveAttribute('aria-current', 'page');

    const stats = page.getByRole('list', { name: 'Chiffres clés' });
    for (const label of ['Ma part mensuelle', 'Ce mois-ci', 'Abonnements', 'Brut des projets']) {
      await expect(stats.getByRole('listitem', { name: label })).toBeVisible();
    }

    const table = page.getByRole('table', { name: /Mes projets/ });
    await expect(table.getByRole('columnheader')).toHaveText(['Projet', 'Rôle', 'Abonnements', 'Brut /mois', 'Ma part', '= /mois']);
    const lames = table.getByRole('row').filter({ has: page.getByRole('link', { name: 'Lames de Brume' }) });
    await expect(lames.getByRole('cell').nth(4)).toHaveText('100 %'); // the version recorded on its earnings

    const chart = page.getByRole('figure', { name: /Ma part mensuelle/ });
    await expect(chart.getByRole('table', { name: 'Ma part mensuelle par mois' }).getByRole('row')).toHaveCount(8);

    await expect(page.getByRole('region', { name: 'Par palier' })).toContainText('Lames de Brume');
    const activity = page.getByRole('list', { name: 'Activité récente' });
    await expect(activity).toContainText('passe au palier Mécène');
    await expect(activity).toContainText('a laissé un don de');
  });

  test('MR5-E3 a co-author sees its own share, a stranger nobody\'s (never another project\'s tiers)', async ({ page }) => {
    await login(page, YUKI);
    await page.goto('/revenus');
    // Yuki holds a credit on « Lames de Brume » without a share in the recorded version: 0 %, nothing earned there.
    const lames = page.getByRole('table', { name: /Mes projets/ }).getByRole('row').filter({ has: page.getByRole('link', { name: 'Lames de Brume' }) });
    await expect(lames.getByRole('cell').nth(4)).toHaveText('0 %');
    await expect(lames.getByRole('cell').nth(5)).toHaveText('0 €');

    await page.context().clearCookies();
    await login(page, STRANGER);
    const overview = await (await page.request.get(`${API}/revenue/overview`)).json();
    expect(overview).toMatchObject({ myMonthlyCents: 0, grossCents: 0, projectCount: 0 });
    // No query names another scope: the stranger's breakdown is its own (empty) page.
    const tiers = await (await page.request.get(`${API}/revenue/by-tier`)).json();
    expect(tiers).toMatchObject({ scope: 'profile', title: null, total: 0, tiers: [] });
  });

  test('MR5-E4 « Ma page de soutien »: my tiers with the owner controls, the goals, the public preview', async ({ page }) => {
    await login(page, YUKI);
    await page.goto('/revenus');
    await page.getByRole('navigation', { name: 'Revenus' }).getByRole('link', { name: 'Ma page de soutien' }).click();
    await expect(page).toHaveURL('/revenus/ma-page');
    const tiers = page.getByRole('region', { name: /Mes paliers/ });
    for (const name of ['Soutien', 'Atelier', 'Mécène']) await expect(tiers.getByRole('article', { name })).toBeVisible();
    await expect(tiers.getByRole('button', { name: 'Modifier le palier Atelier' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ajouter un palier' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Aperçu page publique' })).toHaveAttribute('href', '/soutenir/profil/dr1-yuki-moreau');
  });

  for (const [width, height] of [
    [375, 812],
    [768, 1024],
    [1280, 900],
  ] as const) {
    test(`MR5-E5 no horizontal overflow at ${width}px, 44px tap targets on the actions`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await login(page, CAMILLE);
      for (const path of ['/revenus', '/revenus/ma-page', '/revenus/dons']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1, name: 'Revenus' })).toBeVisible();
        expect(await noHorizontalOverflow(page)).toBe(true);
      }
      await page.goto('/revenus');
      await expect(page.getByRole('table', { name: /Mes projets/ })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      const box = await page.getByRole('link', { name: /Gérer un projet/ }).boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    });
  }
});
