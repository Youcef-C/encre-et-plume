/**
 * Studio 1D « Répondre » (owner 2026-12-15): a thread under a correction in the Atelier. The redesign draws
 * it (« Maya il y a 2 h · Je redécoupe la bulle en deux », « Répondre » beside « Résoudre », « Résolu par
 * Maya · 1 réponse »); the CS-5 story does not, so the replies table is new (CorrectionReply).
 *
 * Real backend + the CS-12 owner (qa_e2e_cs12_owner@test.com), a FRESH project: one chapter, one planche,
 * an Encrage file imported through Fichiers, a correction filed through the API. Needs the worker
 * (media → ready). Written but not run by the stream (ports are shared).
 */
import { test, expect, type Page } from '@playwright/test';
import { plancheFile } from './fixtures/png';

const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function createProject(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1]!.split(/[?#/]/)[0]!;
}

test.describe.serial('Studio 1D · replies under a correction', () => {
  let slug = '';
  let pageId = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E Réponses ${Date.now()}`);
    const req = page.context().request;
    const chapter = (await (await req.post(`${API}/projects/${slug}/chapters`, { data: { title: 'La rencontre', number: 1 } })).json()) as { id: string };
    pageId = ((await (await req.post(`${API}/projects/${slug}/pages`, { data: { chapterId: chapter.id } })).json()) as { id: string }).id;

    // An « Encrage » file on Planche 01 (Studio 5A import), so a dessin correction has a file to pin onto.
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByRole('radio', { name: 'Encrage', exact: true }).check({ force: true });
    await dialog.getByLabel('Fichiers à importer').setInputFiles(plancheFile('planche-01.png'));
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });

    const ws = (await (await req.get(`${API}/projects/${slug}`)).json()) as { pages: { id: string; linkedFiles: { assetId: string }[] }[] };
    const assetId = ws.pages.find((p) => p.id === pageId)!.linkedFiles[0]!.assetId;
    const filed = await req.post(`${API}/pages/${pageId}/corrections`, {
      data: { type: 'dessin', assetId, anchor: { region: { x: 0.2, y: 0.3, w: 0.2, h: 0.15 } }, description: 'La bulle déborde sur le décor.' },
    });
    expect(filed.status()).toBe(201);
    await page.close();
  });

  test('REP-1: « Répondre » adds a reply to the thread; it survives a reload; Résoudre then counts it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/revision/${pageId}`);
    const card = page.locator('[data-correction-id]').filter({ hasText: 'La bulle déborde sur le décor.' });
    await expect(card).toBeVisible({ timeout: 15_000 });

    await card.getByRole('button', { name: 'Répondre' }).click();
    const field = card.getByRole('textbox', { name: 'Répondre à la correction' });
    await expect(field).toBeFocused();
    await field.fill('Je redécoupe la bulle en deux, ça tient.');
    await page.keyboard.press('Enter');
    await expect(card.getByRole('list', { name: 'Réponses' })).toContainText('Je redécoupe la bulle en deux, ça tient.', { timeout: 10_000 });
    await expect(field).toHaveCount(0);

    await page.reload();
    await expect(card.getByRole('list', { name: 'Réponses' })).toContainText('Je redécoupe la bulle en deux, ça tient.', { timeout: 15_000 });

    // The filer resolves it: the closed card reads « Résolu par … 1 réponse ».
    await card.getByRole('button', { name: 'Résoudre' }).click();
    await expect(card.locator('.ep-atelier-resolved')).toContainText('1 réponse', { timeout: 10_000 });
  });
});
