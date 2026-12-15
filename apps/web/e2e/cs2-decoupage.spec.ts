/**
 * Studio 1B « Découper depuis le scénario du chapitre » (owner 2026-12-15): the « ＋ » card's menu reads the
 * chapter's continuous scenario and proposes one planche per block; « Créer N planches » appends them.
 * The proposal dialog is an induced deviation (the redesign draws only the menu row and its note).
 *
 * Real backend + the CS-12 owner (qa_e2e_cs12_owner@test.com), a FRESH project per run. Written but not
 * run by the stream (ports are shared).
 */
import { test, expect, type Page } from '@playwright/test';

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

const caseBlock = (page: Page, no: number) => page.locator(`[data-case-block][data-case-no="${no}"]`);
const strip = (page: Page) => page.getByRole('region', { name: 'Chemin de fer' });

/** Type at the end of a block's description (a click at the paragraph's right edge, cross-platform). */
async function typeIntoBlock(page: Page, no: number, text: string) {
  const para = caseBlock(page, no).locator('[data-case-description] p').first();
  const box = await para.boundingBox();
  if (box) await para.click({ position: { x: box.width - 2, y: box.height - 2 } });
  else await para.click();
  await page.keyboard.type(text, { delay: 20 });
}

test.describe.serial('Studio 1B · Découper depuis le scénario du chapitre', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E Découpage ${Date.now()}`);
    expect((await page.context().request.post(`${API}/projects/${slug}/chapters`, { data: { title: 'La rencontre', number: 1 } })).ok()).toBe(true);
    await page.close();
  });

  test('DEC-1: an empty scenario proposes nothing and points to it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await strip(page).getByRole('button', { name: '＋', exact: true }).click();
    await expect(page.getByText('« Découper » lit la prose du chapitre et propose une planche par bloc.')).toBeVisible();
    await page.getByRole('menuitem', { name: 'Découper depuis le scénario du chapitre' }).click();
    const dialog = page.getByRole('dialog', { name: 'Découper le scénario' });
    await expect(dialog.getByText(/Le scénario du chapitre est vide/)).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByRole('link', { name: 'Ouvrir le scénario' })).toHaveAttribute('href', `/projet/${slug}?tab=scenario&ch=1`);
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('DEC-2: two written blocks become planches 01 and 02, titled with their opening words', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // Write two blocks in « Scénario du chapitre », then let the background compaction persist them.
    await page.goto(`/projet/${slug}?tab=scenario&ch=1`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 15_000 });
    await typeIntoBlock(page, 1, 'Le quai, au matin. La pluie a cessé.');
    await page.getByRole('button', { name: '＋ Ajouter une case' }).click();
    await expect(caseBlock(page, 2)).toBeVisible();
    await typeIntoBlock(page, 2, 'Kenji arrive avec trois heures de retard.');
    await page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/chapters\/[^/]+\/scenario$/.test(r.url()) && r.ok(), { timeout: 20_000 });
    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 10_000 });

    await page.goto(`/projet/${slug}`);
    await strip(page).getByRole('button', { name: '＋', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Découper depuis le scénario du chapitre' }).click();
    const dialog = page.getByRole('dialog', { name: 'Découper le scénario' });
    const rows = dialog.getByRole('listitem');
    await expect(rows).toHaveCount(2, { timeout: 10_000 });
    await expect(rows.nth(0)).toHaveText('01 Le quai, au matin. La pluie a cessé.');
    await expect(rows.nth(1)).toHaveText('02 Kenji arrive avec trois heures de retard.');
    await dialog.getByRole('button', { name: 'Créer 2 planches' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });

    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(2, { timeout: 10_000 });
    await expect(strip(page).getByRole('link', { name: /^Planche 02 : Scénario/ })).toBeVisible();
    const ws = (await (await page.context().request.get(`${API}/projects/${slug}`)).json()) as { pages: { title: string }[] };
    expect(ws.pages.map((p) => p.title)).toEqual(['Le quai, au matin. La pluie a cessé.', 'Kenji arrive avec trois heures de retard.']);
  });
});
