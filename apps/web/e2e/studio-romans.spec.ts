/**
 * Studio 6B « Chemin de fer · romans » + 6A « Éditeur · romans » — scoped e2e acceptance suite.
 *
 * Real backend + seeded e2e DB. The CS-12 owner (qa_e2e_cs12_owner@test.com / password123) creates a
 * FRESH novel (« Histoire (illustrée) », POST /projects type 'story') through the API — the seed has
 * Roman works in the catalogue but no Studio project for one — then its chapters, and drives the two
 * screens. A novel's unit of work is the chapter: stage, la main and the objective live on it
 * (PATCH /chapters/:id/manuscript), its text is the chapter-scoped document.
 *
 * Split-test convention: run this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function api<T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = await page.context().request[method](`${API}${path}`, data === undefined ? undefined : { data });
  return { status: res.status(), body: (await res.json().catch(() => ({}))) as T };
}

async function ok<T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: unknown): Promise<T> {
  const r = await api<T>(page, method, path, data);
  expect(r.status, `${method.toUpperCase()} ${path} → ${r.status}`).toBeLessThan(300);
  return r.body;
}

type Ws = { chapters: { id: string; number: number; title: string | null; manuscript: { stage: string; holderId: string | null; signes: number; openComments: number; targetChars: number } }[]; novel: boolean };

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

const card = (page: Page, n: string) => page.getByRole('listitem', { name: new RegExp(`^Chapitre ${n} : `) });

test.describe('Studio romans — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  let meId = '';
  const ids: string[] = [];

  test('6B-1: a novel opens on the chemin de fer — Chapitres tab, one card per chapter, signes', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    meId = (await ok<{ id: string }>(page, 'get', '/auth/me')).id;
    slug = (await ok<{ slug: string }>(page, 'post', '/projects', { type: 'story', title: `E2E Romans ${Date.now()}`, format: 'serie' })).slug;
    for (const title of ['Le quai', 'La chambre 12', 'Onze heures']) ids.push((await ok<{ id: string }>(page, 'post', `/projects/${slug}/chapters`, { title })).id);

    const ws = await ok<Ws>(page, 'get', `/projects/${slug}`);
    expect(ws.novel).toBe(true);
    expect(ws.chapters[0]!.manuscript).toMatchObject({ stage: 'plan', holderId: null, signes: 0, targetChars: 5000 });

    await page.goto(`/projet/${slug}`);
    const tabs = page.getByRole('navigation', { name: 'Sections du projet' });
    await expect(tabs.getByRole('link', { name: 'Chapitres' })).toHaveAttribute('aria-current', 'page');
    await expect(tabs.getByRole('link', { name: 'Illustrations' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Chemin de fer' })).toBeVisible();
    await expect(page.getByText(/0 signes · 0 chapitre validé sur 3/)).toBeVisible();
    await expect(card(page, '01')).toContainText('Le quai');
    await expect(card(page, '01')).toContainText('signes sur 5');
    await expect(card(page, '01').getByRole('link', { name: 'Commencer le chapitre 01' })).toBeVisible();

    await page.getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(card(page, '04')).toBeVisible();
    ids.push((await ok<Ws>(page, 'get', `/projects/${slug}`)).chapters[3]!.id);
  });

  test('6B-2: right-click → « Passer la main » and « Changer d’étape » write the chapter and feed « À toi »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await card(page, '02').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Chapitre 02' });
    await menu.getByRole('menuitem', { name: /Passer la main/ }).click();
    await page.getByRole('menu').getByRole('menuitem').nth(1).click(); // the first member (the owner)
    await expect(page.getByText('1 chapitre à écrire')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ouvrir le chapitre 02' })).toBeVisible();

    await card(page, '02').click({ button: 'right' });
    await page.getByRole('menu', { name: 'Chapitre 02' }).getByRole('menuitem', { name: /Changer d'étape/ }).click();
    await page.getByRole('menuitem', { name: /Corrections/ }).click();
    await expect(card(page, '02')).toContainText('Corrections à traiter');
    await expect(card(page, '02').getByRole('link', { name: 'Reprendre le chapitre 02' })).toBeVisible();

    const c2 = (await ok<Ws>(page, 'get', `/projects/${slug}`)).chapters.find((c) => c.number === 2)!;
    expect(c2.manuscript).toMatchObject({ stage: 'corrections', holderId: meId });
  });

  test('6B-3: « Objectif de signes » sets the chapter target', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await card(page, '01').click({ button: 'right' });
    await page.getByRole('menu', { name: 'Chapitre 01' }).getByRole('menuitem', { name: /Objectif de signes/ }).click();
    await page.getByLabel('Signes visés').fill('6000');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(card(page, '01')).toContainText(/signes sur 6\s000/);
  });

  test('6B-4: dragging a card reorders the manuscript (chapter numbers follow)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await card(page, '03').dragTo(card(page, '01'));
    await expect.poll(async () => (await ok<Ws>(page, 'get', `/projects/${slug}`)).chapters.find((c) => c.number === 1)?.title).toBe('Onze heures');
    await expect(card(page, '01')).toContainText('Onze heures');
  });

  test('6A-1: the manuscript editor — chapters rail, page header, live signes, a version', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await page.getByRole('group', { name: 'Vue' }).getByRole('link', { name: 'Éditeur' }).click();
    await expect(page).toHaveURL(/view=editeur/);
    await expect(page.getByText(/^Manuscrit · ch\. \d+$/)).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Chapitres du manuscrit' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Insérer une illustration' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Petites capitales' })).toBeVisible();

    // « La chambre 12 » is ch. 3 since 6B-4's move; open it from the rail and write in it.
    await page.getByRole('navigation', { name: 'Chapitres du manuscrit' }).getByRole('button', { name: /La chambre 12/ }).click();
    await expect(page.getByText('Manuscrit · ch. 3')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'La chambre 12' })).toBeVisible();
    const editor = page.getByRole('textbox', { name: 'Manuscrit' });
    await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 });
    await editor.click();
    await page.keyboard.type('Aya descendit l’échelle rouillée.');
    await expect(page.getByText(/^33 signes · 1 min de lecture$/)).toBeVisible();

    await page.getByRole('button', { name: 'Enregistrer une version' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Enregistrer/ }).last().click();
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible();

    // The dark chapter bar: statut, la main, « Passer la main ».
    await expect(page.getByText('Statut · Corrections à traiter')).toBeVisible();
    await expect(page.getByText(/La main est à/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Passer la main/ })).toBeEnabled();
  });

  test('6A-2: an open comment blocks « Validé »; a new version answers it; validating fills the reader prose', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?view=editeur&ch=3`); // « La chambre 12 »
    const editor = page.getByRole('textbox', { name: 'Manuscrit' });
    await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 });
    await page.getByRole('button', { name: '＋ Commenter' }).click();
    await page.getByRole('textbox', { name: /Ajouter un commentaire|Commenter la sélection/ }).fill('On peut couper.');
    await page.keyboard.press('Enter');
    await expect(page.getByText('On peut couper.')).toBeVisible();
    await expect(page.getByText('1 commentaire ouvert')).toBeVisible();

    const c2 = (await ok<Ws>(page, 'get', `/projects/${slug}`)).chapters.find((c) => c.number === 3)!;
    expect((await api(page, 'patch', `/chapters/${c2.id}/manuscript`, { stage: 'valide' })).status).toBe(409);

    // Answer it in the text, then « Résoudre » = cut a version: the comment reads resolved, Validé passes.
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Elle compta les marches.');
    await page.getByRole('button', { name: 'Résoudre' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Enregistrer/ }).last().click();
    await expect(page.getByText(/Résolu/)).toBeVisible();
    expect((await api(page, 'patch', `/chapters/${c2.id}/manuscript`, { stage: 'valide' })).status).toBe(200);
    const after = (await ok<Ws>(page, 'get', `/projects/${slug}`)).chapters.find((c) => c.number === 3)!;
    expect(after.manuscript).toMatchObject({ stage: 'valide', openComments: 0 });
    expect(after.manuscript.signes).toBeGreaterThan(0);
  });

  test('6B-5: no horizontal overflow at 375 and 768', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/projet/${slug}`);
      await expect(page.getByRole('heading', { name: 'Chemin de fer' })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.goto(`/projet/${slug}?view=editeur&ch=1`);
      await expect(page.getByRole('textbox', { name: 'Manuscrit' })).toBeVisible({ timeout: 15_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
  });
});
