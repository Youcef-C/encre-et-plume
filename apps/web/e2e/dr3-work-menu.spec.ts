/**
 * DR-3 · the work page ⋯ menu: « Copier vers Ma liste », « Marquer comme lu », « Masquer cette série ».
 * Real backend, the seeded « lames-de-brume » and the MC10_FRESH fixture (no other spec hides a series or marks
 * one read with it). Each test puts back what it changed. Written but not run by the stream.
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'),
);

async function login(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(ACCOUNTS['MC10_FRESH'].email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
  await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
}

const menu = (page: Page) => page.getByRole('button', { name: "Plus d'actions sur l'œuvre" });
const catalogSlugs = async (page: Page) =>
  ((await (await page.request.get(`${API}/catalog?q=${encodeURIComponent('Lames de Brume')}`)).json()).items as { slug: string }[]).map((w) => w.slug);

test.describe.configure({ mode: 'serial' });

test('DR3-M1: « Masquer cette série » drops it from the person’s catalog, and « Ne plus masquer » brings it back', async ({ page }) => {
  await login(page);
  expect(await catalogSlugs(page)).toContain('lames-de-brume');
  await page.goto('/oeuvre/lames-de-brume');
  await menu(page).click();
  await page.getByRole('menuitem', { name: 'Masquer cette série' }).click();
  await expect(page.getByText('Série masquée de vos listes de découverte')).toBeVisible();
  expect(await catalogSlugs(page)).not.toContain('lames-de-brume');

  // The work page itself still opens (that is where it is shown again).
  await page.reload();
  await menu(page).click();
  await page.getByRole('menuitem', { name: 'Ne plus masquer cette série' }).click();
  await expect(page.getByText('Série de nouveau visible dans vos listes')).toBeVisible();
  expect(await catalogSlugs(page)).toContain('lames-de-brume');
});

test('DR3-M2: the hide state is the person’s own (a visitor still sees the series)', async ({ request }) => {
  const res = await request.get(`${API}/catalog?q=${encodeURIComponent('Lames de Brume')}`);
  expect(((await res.json()).items as { slug: string }[]).map((w) => w.slug)).toContain('lames-de-brume');
  expect((await request.put(`${API}/me/hidden-works/lames-de-brume`)).status()).toBe(401);
});

test('DR3-M3: « Marquer comme lu » lands in the reading history as the latest chapter, last page', async ({ page }) => {
  await login(page);
  await page.goto('/oeuvre/lames-de-brume');
  await menu(page).click();
  await page.getByRole('menuitem', { name: 'Marquer comme lu' }).click();
  await expect(page.getByText('Série marquée comme lue')).toBeVisible();
  const entry = await (await page.request.get(`${API}/me/reading-history/lames-de-brume`)).json();
  expect(entry.page).toBe(entry.totalPages);
});

test('DR3-M4: « Copier vers Ma liste » saves the work, a second time only says it is already there', async ({ page }) => {
  await login(page);
  await page.goto('/oeuvre/lames-de-brume');
  const save = page.getByRole('button', { name: /ma liste/i }).first();
  if ((await save.getAttribute('aria-pressed')) === 'true') await save.click(); // start unsaved
  await expect(page.getByRole('button', { name: 'Ajouter à ma liste' })).toBeVisible();
  await menu(page).click();
  await page.getByRole('menuitem', { name: 'Copier vers Ma liste' }).click();
  await expect(page.getByRole('button', { name: 'Retirer de ma liste' })).toBeVisible();
  await menu(page).click();
  await page.getByRole('menuitem', { name: 'Copier vers Ma liste' }).click();
  await expect(page.getByText('Déjà dans Ma liste')).toBeVisible();
  await page.getByRole('button', { name: 'Retirer de ma liste' }).click(); // put it back
});
