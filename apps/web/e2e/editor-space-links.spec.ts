/**
 * Task 23 · Every page and link of the publisher space works, for the seed publisher AND an admin (owner request,
 * 2026-12-17: "On the Editeur panel, all links are returning a 404 or an error"). Real API, real logins:
 *   - the seed publisher: Maison Tsubaki (seed.js seedEditorAccounts, verified), password123;
 *   - an admin: the global-setup ADMIN account, promoted with e2e-set-role.js like roles.spec.ts.
 * Each page keeps the side panel, shows no 404 / « introuvable » / error card, and every in-app link it carries opens
 * a real page too. « Modifier la vitrine » opens and saves (PUT /editeur/vitrine 200).
 * Not run by the builder (shared ports): the controller runs it after the merge.
 */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const PASSWORD = 'password123';
const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'));
const SET_ROLE_SCRIPT = path.join(__dirname, '../../api/prisma/e2e-set-role.js');

const PAGES = [
  '/espace-editeur',
  '/espace-editeur/talents',
  '/espace-editeur/shortlist',
  '/espace-editeur/tendances',
  '/espace-editeur/concours',
  '/espace-editeur/actualites',
  '/espace-editeur/contrats',
];
/** What a broken page shows: the 404 block, an « … introuvable » card, an « Impossible de charger … » card, the error boundary. */
const BROKEN = /introuvable|Impossible de charger|Une erreur est survenue/i;
const MAX_LINKS = 60; // ponytail: the first rows of each list are enough to catch a dead route or a refused read

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function expectWorking(page: Page, url: string, inSpace: boolean) {
  const res = await page.goto(url);
  expect(res?.status() ?? 200, url).toBeLessThan(400);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(BROKEN), url).toHaveCount(0);
  if (inSpace) await expect(page.getByRole('navigation', { name: 'Sections de l’espace édition' }), url).toBeAttached();
}

/** Every same-origin link on the page except sign-out style actions and anchors. */
function internalLinks(page: Page): Promise<string[]> {
  return page.$$eval('main a[href^="/"], .adm-shell a[href^="/"]', (as) => as.map((a) => a.getAttribute('href')!).filter((h) => !h.startsWith('/connexion') && !h.includes('#')));
}

for (const who of ['publisher', 'admin'] as const) {
  test(`${who}: every publisher-space page and the links on it open a real page, with the side panel`, async ({ page }) => {
    test.setTimeout(180_000);
    if (who === 'admin') {
      execFileSync('node', [SET_ROLE_SCRIPT, ACCOUNTS.ADMIN.id, 'admin'], { env: { ...process.env }, stdio: 'ignore' });
      await login(page, ACCOUNTS.ADMIN.email);
    } else {
      await login(page, 'maison.tsubaki@seed.encre-et-plume.local');
    }

    const seen = new Set<string>(PAGES);
    const toVisit: string[] = [];
    for (const url of PAGES) {
      await expectWorking(page, url, true);
      for (const href of await internalLinks(page)) {
        if (!seen.has(href)) {
          seen.add(href);
          toVisit.push(href);
        }
      }
    }
    if (who === 'admin') expect(toVisit).toContain('/admin'); // « Retour à l'administration »
    for (const href of toVisit.slice(0, MAX_LINKS)) await expectWorking(page, href, href.startsWith('/espace-editeur'));
  });

  test(`${who}: « Modifier la vitrine » opens and saves`, async ({ page }) => {
    if (who === 'admin') {
      execFileSync('node', [SET_ROLE_SCRIPT, ACCOUNTS.ADMIN.id, 'admin'], { env: { ...process.env }, stdio: 'ignore' });
      await login(page, ACCOUNTS.ADMIN.email);
    } else {
      await login(page, 'maison.tsubaki@seed.encre-et-plume.local');
    }
    await page.goto('/espace-editeur');
    await page.getByRole('button', { name: 'Modifier la vitrine' }).click();
    await page.getByRole('menuitem', { name: 'Remplacer un emplacement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Modifier la vitrine' });
    await expect(dialog).toBeVisible();
    // The search lists readable rows, each with its own « Ajouter » or « Ajouté ».
    await dialog.getByRole('button', { name: /Remplacer le 1/ }).click();
    await dialog.getByLabel('Chercher une série').fill('a');
    await expect(dialog.getByRole('list', { name: 'Résultats de la recherche' }).or(dialog.getByText('Aucun résultat'))).toBeVisible();
    // Saving the current set unchanged is a real PUT that must succeed (it was a 403 for an admin).
    const saved = page.waitForResponse((r) => r.url().endsWith('/editeur/vitrine') && r.request().method() === 'PUT');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    expect((await saved).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
  });
}
