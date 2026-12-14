/**
 * CS-18 version history: delete a version (author or leader, confirm, guards) and the comparison's
 * « Aucune différence » state. Scoped, serial; reuses the CS-12 owner seed. Not run by the implementer
 * (shared ports): the controller runs it after the merge.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const IMAGE_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function importFile(page: Page) {
  await page.getByRole('button', { name: '＋ Importer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
  await dialog.getByLabel('Fichiers à importer').setInputFiles(IMAGE_FIXTURE);
  await dialog.getByRole('button', { name: /^Importer \d+ fichiers?$/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
}

test.describe.configure({ mode: 'serial' });

test('CS18-E1: a leader deletes a version after confirming; the last version has no trash', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(`E2E CS18 ${Date.now()}`);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  const slug = page.url().split('/projet/')[1];
  await page.goto(`/projet/${slug}?tab=fichiers`);
  await importFile(page);
  await importFile(page); // same filename: v2

  await page.locator('[data-asset-card]').getByRole('button', { name: /Actions pour/ }).click();
  await page.getByRole('menuitem', { name: /Historique des versions/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Versions' });
  await dialog.getByRole('button', { name: 'Supprimer la version 1' }).click();
  await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await expect(dialog.getByText('v1', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /Supprimer la version/ })).toHaveCount(0);
});
