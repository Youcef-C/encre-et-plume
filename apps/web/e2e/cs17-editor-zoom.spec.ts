/**
 * CS-17 Zoom in the editor. Real backend + seeded e2e DB; a fresh Manga project with one planche per run
 * (same path as cs4-editeur). Split-test convention: this spec + smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function openFreshEditor(page: Page) {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(`Zoom ${Date.now()}`);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  const slug = page.url().split('/projet/')[1]!.split(/[/?#]/)[0]!;
  const ch = await (await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} })).json();
  const pg = await (await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: ch.id, title: 'Page 1' } })).json();
  await page.goto(`/projet/${slug}/editeur/${pg.id}`);
  await expect(page.getByRole('group', { name: 'Zoom' })).toBeVisible({ timeout: 10_000 });
}

const level = (page: Page) => page.getByRole('status', { name: /^Zoom \d+ %$/ });
const noBodyOverflow = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);

test('CS17-E1: buttons and shortcuts zoom the sheet within 50-200%, bounds disable, level persists, reset clears', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  await openFreshEditor(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(level(page)).toHaveText('100 %');
  const sheet = page.locator('.ep-ed-sheet[data-zoom]');
  const width = async () => (await sheet.boundingBox())!.width;
  const w100 = await width();

  await page.getByRole('button', { name: 'Zoom avant' }).click();
  await expect(level(page)).toHaveText('125 %');
  expect(await width()).toBeGreaterThan(w100);
  await expect(page.getByRole('group', { name: 'Document' })).toBeVisible(); // chrome stays put
  expect(await noBodyOverflow(page)).toBe(true);

  await page.keyboard.press('ControlOrMeta+-');
  await page.keyboard.press('ControlOrMeta+-');
  await expect(level(page)).toHaveText('75 %');

  await page.getByRole('button', { name: 'Zoom arrière' }).click();
  await expect(level(page)).toHaveText('50 %');
  await expect(page.getByRole('button', { name: 'Zoom arrière' })).toBeDisabled();

  for (let i = 0; i < 6; i++) await page.keyboard.press('ControlOrMeta+=');
  await expect(level(page)).toHaveText('200 %');
  await expect(page.getByRole('button', { name: 'Zoom avant' })).toBeDisabled();
  expect(await noBodyOverflow(page)).toBe(true);

  await page.reload();
  await expect(level(page)).toHaveText('200 %');

  await page.getByRole('button', { name: '100 %' }).click();
  await expect(level(page)).toHaveText('100 %');
  await page.reload();
  await expect(level(page)).toHaveText('100 %');
});

test('CS17-E2: on a phone the sheet defaults to fit-to-width, and Ajuster refits', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  await page.setViewportSize({ width: 375, height: 800 });
  await openFreshEditor(page);
  expect(await noBodyOverflow(page)).toBe(true);
  await expect(level(page)).not.toHaveText('100 %');
  await page.getByRole('button', { name: 'Zoom avant' }).click();
  await page.getByRole('button', { name: 'Ajuster' }).click();
  expect(await noBodyOverflow(page)).toBe(true);
});
