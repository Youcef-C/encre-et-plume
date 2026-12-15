/**
 * MR-2 « Objectifs de financement » — scoped e2e acceptance suite (written, run by the controller).
 *
 * Fixtures: seed.js gives « Lames de Brume » three goals (Impression papier 60 € / mois, Traduction
 * anglaise 40 €, Un chapitre bonus par mois 25 €) against its 30 € / mois of active subscriptions (MR-1 seed:
 * 12 + 6 + 12), so the bars read 50 %, 75 % and a reached goal. e2e-seed.js gives MR1_OWNER, a creator with
 * no goal, who writes goals on their own profile.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
// A creator with no goal: the profile scope, since the seeded works have no project owner.
const OWNER = 'qa_e2e_mr1_owner@test.com';
const OWNER_SLUG = 'e2e-mr1-owner';
const WORK = 'lames-de-brume';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

test.describe('MR-2 « Objectifs de financement »', () => {
  test('MR2-E1 a visitor reads the goals with live progress on the work page and the support page', async ({ page }) => {
    await page.goto(`/oeuvre/${WORK}`);
    await expect(page.getByText('Objectifs de financement')).toBeVisible();
    await page.goto(`/soutenir/oeuvre/${WORK}`);
    const section = page.getByRole('region', { name: 'Objectifs de financement' });
    await expect(section.getByRole('article')).toHaveCount(3);
    const papier = section.getByRole('article').filter({ hasText: 'Impression papier' });
    await expect(papier.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '100');
    await expect(papier.getByText('par mois', { exact: false })).toBeVisible();
    await expect(section.getByRole('article').filter({ hasText: 'Un chapitre bonus par mois' }).getByText('Objectif atteint')).toBeVisible();
    await expect(section.getByRole('button', { name: /Modifier/ })).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Ajouter un objectif' })).toHaveCount(0);
  });

  test('MR2-E2 the owner adds, edits and deletes a goal; validation shows inline', async ({ page }) => {
    await login(page, OWNER);
    await page.goto(`/soutenir/profil/${OWNER_SLUG}`);
    const section = page.getByRole('region', { name: 'Objectifs de financement' });
    await section.getByRole('button', { name: 'Ajouter un objectif' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nouvel objectif' });
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog.getByRole('alert')).toContainText('titre');
    await dialog.getByLabel('Titre').fill('Un atelier ouvert');
    await dialog.getByLabel(/Montant mensuel/).fill('0');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog.getByRole('alert')).toContainText('supérieur à 0');
    await dialog.getByLabel(/Montant mensuel/).fill('90');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    const card = section.getByRole('article').filter({ hasText: 'Un atelier ouvert' });
    await expect(card).toContainText('90 € par mois');

    await card.getByRole('button', { name: /Modifier l'objectif/ }).click();
    await page.getByRole('dialog').getByLabel('Titre').fill('Un atelier partagé');
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer' }).click();
    const renamed = section.getByRole('article').filter({ hasText: 'Un atelier partagé' });
    await expect(renamed).toBeVisible();

    await renamed.getByRole('button', { name: /Supprimer l'objectif/ }).click();
    await renamed.getByRole('button', { name: "Supprimer l'objectif" }).click();
    await expect(section.getByText('Un atelier partagé')).toHaveCount(0);
  });

  test('MR2-E3 mobile: no horizontal overflow on the support page', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/soutenir/oeuvre/${WORK}`);
    await expect(page.getByRole('region', { name: 'Objectifs de financement' })).toBeVisible();
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});
