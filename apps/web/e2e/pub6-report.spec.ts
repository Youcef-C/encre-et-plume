/**
 * PUB-6 — « Signaler ». Real backend, seeded work /oeuvre/lames-de-brume and the MC10 fixture
 * account (no other spec shares it). Written but not run by the stream (ports are shared).
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'),
);

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

test('PUB6-E0: POST /reports is mounted and needs a session', async ({ request }) => {
  const res = await request.post('http://localhost:3001/reports', { data: {} });
  expect(res.status()).toBe(401);
});

test('PUB6-E1: a member reports a work with a reason', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_A'].email);
  await page.goto('/oeuvre/lames-de-brume');
  // Until the session resolves the page treats the viewer as a visitor (« Signaler » → /connexion).
  await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: "Plus d'actions sur l'œuvre" }).click();
  await page.getByRole('menuitem', { name: "Signaler l'œuvre" }).click();

  const dialog = page.getByRole('dialog', { name: 'Signaler' });
  await dialog.getByRole('button', { name: 'Envoyer le signalement' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Choisissez un motif');

  await dialog.getByRole('radio', { name: 'Spam' }).click();
  await dialog.getByLabel(/détails/i).fill('Publicité répétée.');
  await dialog.getByRole('button', { name: 'Envoyer le signalement' }).click();
  await expect(page.getByText('Signalement envoyé')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('PUB6-E2: an anonymous visitor is sent to sign-in', async ({ page }) => {
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('button', { name: "Plus d'actions sur l'œuvre" }).click();
  await page.getByRole('menuitem', { name: "Signaler l'œuvre" }).click();
  await expect(page).toHaveURL(/\/connexion/);
});
