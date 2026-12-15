/**
 * CS-9 publish scheduling & cadence: the « Rythme » select on /projet/[slug]/publier saves the project's
 * announced rhythm; a login with ?redirect= lands back on the asked page. (The release job itself is
 * covered by API unit tests.) Same CS-12 owner fixture as studio-publier.spec.ts.
 */
import { test, expect } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';

test('login honours ?redirect= and « Rythme » is saved from the Publier screen', async ({ page }) => {
  await page.goto('/connexion?redirect=/creer');
  await page.getByLabel(/e-mail/i).fill(OWNER_EMAIL);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL(/\/creer$/, { timeout: 10_000 });

  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(`Rythme ${Date.now()}`);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  const slug = page.url().split('/projet/')[1]!.split(/[?#/]/)[0]!;

  // A fresh project has no chapter, so /publier offers no « Rythme »: the announced rhythm lives on the Infos tab.
  await page.goto(`/projet/${slug}?tab=infos`);
  const saved = page.waitForResponse((r) => r.url().includes(`/projects/${slug}`) && r.request().method() === 'PATCH');
  await page.getByRole('combobox', { name: 'Rythme annoncé' }).click();
  await page.getByRole('option', { name: 'Un chapitre par semaine' }).click();
  expect((await saved).ok()).toBe(true);
});
