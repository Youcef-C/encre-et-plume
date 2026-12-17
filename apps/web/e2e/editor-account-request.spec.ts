/**
 * Task 26 · Getting a publisher account (owner, 2026-12-17: "how does someone do a request or add a Compte Editeur?",
 * answer: both). Real API, real logins:
 *   - EAR_MEMBER and EAR_ADDED: dedicated e2e-seed.js members (reset to members without any request on every seed);
 *   - an admin: the global-setup ADMIN account, promoted with e2e-set-role.js like roles.spec.ts.
 * A member asks from « Paramètres » and the request form on /espace-editeur, an admin approves it in « Comptes éditeurs »
 * and the member reaches the space; an admin adds a publisher account for an existing member directly.
 * Not run by the builder (shared ports): the controller runs it after the merge.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const PASSWORD = 'password123';
const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'));
const SET_ROLE_SCRIPT = path.join(__dirname, '../../api/prisma/e2e-set-role.js');
const INTRO = "Vous représentez une maison d'édition ? Demandez l'accès à l'espace édition. L'équipe vérifie chaque demande.";

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

/** A signed-in admin in a browser context of its own (the member stays signed in on `page`). */
async function adminPage(browser: Browser): Promise<Page> {
  execFileSync('node', [SET_ROLE_SCRIPT, ACCOUNTS.ADMIN.id, 'admin'], { env: { ...process.env }, stdio: 'ignore' });
  const admin = await (await browser.newContext()).newPage();
  await login(admin, ACCOUNTS.ADMIN.email);
  return admin;
}

async function expectInSpace(page: Page) {
  await page.goto('/espace-editeur');
  await expect(page.getByRole('heading', { level: 1, name: 'Édition' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /repérer, suivre, contacter/i })).toBeVisible();
}

test('a visitor following « Maisons d\'édition » in the footer is sent to the login page, back to the space after', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: "Maisons d'édition" }).click();
  await expect(page).toHaveURL('/connexion?redirect=%2Fespace-editeur');
});

test('a member asks for the publisher space, an admin approves it, the member reaches the space', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const house = `Éditions Lotus ${Date.now()}`;
  await login(page, ACCOUNTS.EAR_MEMBER.email);

  await page.goto('/parametres');
  await page.getByRole('link', { name: "Demander l'accès à l'espace édition" }).click();
  await expect(page).toHaveURL('/espace-editeur');
  await expect(page.getByText(INTRO)).toBeVisible();
  await page.getByLabel(/Nom de la maison/).fill(house);
  await page.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect(page.getByText('Demande envoyée')).toBeVisible();
  await page.goto('/parametres');
  await expect(page.getByText("Votre demande d'accès à l'espace édition est en cours d'examen.")).toBeVisible();

  const admin = await adminPage(browser);
  await admin.goto(`/admin/comptes-editeurs?q=${encodeURIComponent(house)}`);
  await admin.getByRole('button', { name: /Actions/ }).first().click();
  await admin.getByRole('menuitem', { name: `Vérifier, E2E EAR_MEMBER, ${house}` }).click();
  await admin.getByRole('button', { name: 'Confirmer la vérification' }).click();
  await expect(admin.getByRole('row').filter({ hasText: house })).toContainText('Compte vérifié');
  await admin.context().close();

  // The guard reads the DB status, refreshes the session and opens the space.
  await expectInSpace(page);
});

test('an admin adds a publisher account for an existing member, who then reaches the space', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const house = `Atelier Hoshi ${Date.now()}`;
  const admin = await adminPage(browser);
  await admin.goto('/admin/comptes-editeurs');
  await admin.getByRole('button', { name: 'Ajouter un compte' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Ajouter un compte éditeur' });
  await expect(dialog.getByText("La personne doit d'abord avoir un compte sur la plateforme.")).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Compte' }).fill(ACCOUNTS.EAR_ADDED.email);
  await dialog.getByRole('option', { name: /E2E EAR_ADDED/ }).click();
  await dialog.getByLabel(/Maison d'édition/).fill(house);
  await dialog.getByLabel(/Note/).fill('Rencontrée au salon');
  await dialog.getByRole('button', { name: 'Ajouter le compte' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(admin.getByRole('row').filter({ hasText: house })).toContainText('Compte vérifié');
  await admin.context().close();

  await login(page, ACCOUNTS.EAR_ADDED.email);
  await expectInSpace(page);
});
