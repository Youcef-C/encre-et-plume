/**
 * CS-2 « Retours du lectorat » in the Studio's Infos tab (owner 2026-12-15; induced deviation: redesign 5C
 * draws no reviews, so the Œuvre page's « Avis du lectorat » is reused there, AD-5 moderation included).
 *
 * Real backend + the seeded « lames-de-brume »: a published work with reader reviews, doubling as a Studio
 * project owned by Camille (dr1-camille-roux, a creator of the work). Read-only checks: the fixture is
 * shared with PUB-3, so nothing is hidden or deleted here. Written but not run by the stream.
 */
import { test, expect, type Page } from '@playwright/test';

const CAMILLE = 'camille.roux@seed.encre-et-plume.local';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

test('CS2-AVIS-1: a creator reads the reader reviews in Infos, with the moderation actions and no review button', async ({ page }) => {
  await login(page, CAMILLE);
  await page.goto('/projet/lames-de-brume?tab=infos');
  await expect(page.getByRole('heading', { name: 'La fiche publique' })).toBeVisible({ timeout: 15_000 });

  await expect(page.getByRole('heading', { name: 'Avis du lectorat' })).toBeVisible();
  await expect(page.getByText(/Histoire .* \/ 5/).first()).toBeVisible({ timeout: 10_000 });
  // A creator of the work never reviews it.
  await expect(page.getByRole('button', { name: /Laisser un avis|Modifier mon avis/ })).toHaveCount(0);

  // AD-5: the work's creators hold « Masquer » / « Supprimer » on a review.
  await page.getByRole('button', { name: /^Actions sur l'avis de / }).first().click();
  await expect(page.getByRole('menuitem', { name: 'Masquer' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Supprimer' })).toBeVisible();
  await page.keyboard.press('Escape');
});
