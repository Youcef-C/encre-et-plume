/**
 * CS-7 chapter management — scoped e2e acceptance suite (Studio rework: Planches rail + chemin de fer,
 * « La fiche du chapitre » under Infos).
 *
 * Real backend + seeded e2e DB. Same fixture/pattern as cs2-espace-projet.spec.ts: the CS-12 owner
 * (qa_e2e_cs12_owner@test.com / password123) creates a FRESH project per describe block via the
 * /creer wizard, because CS-7's routes need a Project with a linked Work.
 *
 * Split-test convention: run this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import { plancheFile } from './fixtures/png';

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

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

async function createProject(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1];
}

/**
 * Studio rework: the Chapitres tab and the kanban are gone. Chapters live in the Planches tab's left rail
 * (« ＋ Nouveau chapitre », one row per chapter with its « done/planned » count) and planches on the chemin
 * de fer (the « ＋ » tile, a right-click / Shift+F10 menu for « Changer d'étape », « Type de page »,
 * « Supprimer la planche »).
 */
const rail = (page: Page) => page.getByRole('complementary', { name: 'Chapitres' });
const strip = (page: Page) => page.getByRole('region', { name: 'Chemin de fer' });
/** The strip's « Chapitre N » eyebrow (the h1 under it is the chapter's title, « Chapitre N » too when auto-named). */
const chapterEyebrow = (page: Page, n: number) => strip(page).locator('.ep-eyebrow', { hasText: new RegExp(`^Chapitre ${n}$`) });
/** A planche on the chemin de fer, by its number label (« 01 », « 02–03 »). */
const planche = (page: Page, num: string) => strip(page).getByRole('link', { name: new RegExp(`^Planche ${num} : `) });

async function openChapter(page: Page, slug: string, number: number) {
  await page.goto(`/projet/${slug}`);
  await rail(page).getByRole('button', { name: new RegExp(`^Ch\\. ${number} `) }).click();
  await expect(chapterEyebrow(page, number)).toBeVisible({ timeout: 10_000 });
}

/** « ＋ » tile → « À la fin du chapitre ». */
async function addPlanche(page: Page) {
  const before = await strip(page).getByRole('link', { name: /^Planche / }).count();
  await strip(page).getByRole('button', { name: '＋', exact: true }).click();
  await page.getByRole('menuitem', { name: 'À la fin du chapitre' }).click();
  await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(before + 1, { timeout: 8_000 });
}

/** The vignette's menu rows are reached with the arrow keys from its first item. */
async function arrowTo(page: Page, name: RegExp) {
  for (let i = 0; i < 15; i++) {
    if (name.test(await page.evaluate(() => document.activeElement?.textContent ?? ''))) return;
    await page.keyboard.press('ArrowDown');
  }
  throw new Error(`menu item ${name} not reached with the keyboard`);
}

/** The planche's context menu → a submenu row → an entry. */
async function plancheMenu(page: Page, num: string, submenu: RegExp, entry: RegExp) {
  await planche(page, num).click({ button: 'right' });
  await page.getByRole('menuitem', { name: submenu }).click();
  await page.getByRole('menuitem', { name: entry }).click();
}

/** Studio 5E — the chapter form is « La fiche du chapitre » under Infos (`?view=chapitre&ch=N`). */
async function openChapterSheet(page: Page, slug: string, number: number) {
  await page.goto(`/projet/${slug}?tab=infos&view=chapitre&ch=${number}`);
  await expect(page.getByRole('heading', { name: 'La fiche du chapitre' })).toBeVisible({ timeout: 10_000 });
}

/** The chapter list moved out of the old Chapitres tab: creation goes through the API (same route). */
async function createChapterViaApi(page: Page, slug: string, body: { title?: string; number?: number; targetPages?: number }) {
  const res = await page.context().request.post(`${API}/projects/${slug}/chapters`, { data: body });
  expect(res.ok()).toBe(true);
}

/** Fill the chapter sheet and save: fields autosave, « Enregistrer » flushes at once. */
async function fillChapterForm(page: Page, values: { title?: string; number?: string; resume?: string }) {
  if (values.title !== undefined) {
    await page.getByLabel('Titre du chapitre').fill(values.title);
  }
  if (values.number !== undefined) {
    await page.getByLabel('Numéro').fill(values.number);
  }
  if (values.resume !== undefined) {
    await page.getByLabel('Résumé du chapitre').fill(values.resume);
  }
  await page.getByRole('button', { name: 'Enregistrer' }).click();
}

test.describe.serial('CS-7 · chapter management', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    // A bare project: zero chapters, zero planches.
    slug = await createProject(page, `E2E CS7 Chapitres ${Date.now()}`);
    await page.close();
  });

  test('CS7-E1: a new chapter is named, numbered and summarised in « La fiche du chapitre »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // Planned at 20 planches: CS7-E4 reads the « prévues » count. The other chapters of this file have no
    // target (optional since 2026-12-17), so their rail count is the last planche number.
    await createChapterViaApi(page, slug, { title: 'Chapitre 1', number: 1, targetPages: 20 });
    await openChapterSheet(page, slug, 1);

    await fillChapterForm(page, { title: 'Prologue — L’orage', number: '0', resume: 'Sous l’orage.' });
    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 5_000 });

    // Persisted: the sheet re-read from the server at its new number.
    await openChapterSheet(page, slug, 0);
    await expect(page.getByLabel('Titre du chapitre')).toHaveValue('Prologue — L’orage');
    await expect(page.getByLabel('Résumé du chapitre')).toHaveValue('Sous l’orage.');
    await expect(page.getByText('13 / 400 caractères')).toBeVisible();
  });

  test('CS7-E2: editing title / numéro / résumé persists after reload', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapterSheet(page, slug, 0);

    await fillChapterForm(page, { title: 'Prologue — La foudre', number: '1', resume: 'Rin trouve le sanctuaire.' });
    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 5_000 });

    await openChapterSheet(page, slug, 1);
    await expect(page.getByLabel('Titre du chapitre')).toHaveValue('Prologue — La foudre');
    await expect(page.getByLabel('Numéro')).toHaveValue('1');
    await expect(page.getByLabel('Résumé du chapitre')).toHaveValue('Rin trouve le sanctuaire.');
  });

  test('CS7-E3: a duplicate number is refused with a collision warning and nothing is saved', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // A second chapter, then try to steal the first one's number from its sheet.
    await createChapterViaApi(page, slug, { title: 'Ch. 2 — La rencontre', number: 2 });
    await openChapterSheet(page, slug, 2);

    await fillChapterForm(page, { number: '1' });
    // Filtered: Next's route announcer is a role=alert too.
    await expect(page.getByRole('alert').filter({ hasText: 'déjà utilisé' })).toBeVisible({ timeout: 5_000 });
    await expect(page.getByLabel('Numéro')).toHaveAttribute('aria-invalid', 'true');

    await openChapterSheet(page, slug, 2);
    await expect(page.getByLabel('Titre du chapitre')).toHaveValue('Ch. 2 — La rencontre');
  });

  // R5-5 — the « ＋ » tile CREATES a planche in this chapter. Crossing a view boundary (round 4's lesson):
  // « Tout le tome » lists it under the same chapter.
  test('CS7-E4: the « ＋ » tile creates a planche in this chapter, listed in « Tout le tome » too', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 1);
    await addPlanche(page);
    await expect(planche(page, '01')).toBeVisible();
    // Planned at 20 (CS7-E1): done/planned.
    await expect(rail(page).getByRole('button', { name: /^Ch\. 1 / })).toContainText('00/20');

    await page.goto(`/projet/${slug}/arrangement`);
    // The chapter's group row (the Studio bar's chapter picker reads « Ch. 1 Prologue… » too).
    await expect(page.locator('.ep-tome-group-toggle', { hasText: /^Ch\. 1 Prologue/ })).toContainText('1 planche');
    await expect(page.getByRole('link', { name: /^Planche 01/ })).toBeVisible();
  });

  // R2-6: deleting a chapter that still holds planches is refused; moving the planche out (R2-5) unblocks it.
  // The manga Studio draws no chapter delete, so the server rule is driven directly (the move's own UI,
  // « Déplacer vers un chapitre », is CS7-E12 / E14).
  test('CS7-E5: a chapter holding planches refuses deletion; moving the planche out unblocks it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const ws = async () => (await (await page.request.get(`${API}/projects/${slug}`)).json()) as {
      chapters: { id: string; number: number }[];
      pages: { id: string; chapterId: string }[];
    };
    let w = await ws();
    const ch1 = w.chapters.find((c) => c.number === 1)!;
    const ch2 = w.chapters.find((c) => c.number === 2)!;
    const held = w.pages.find((p) => p.chapterId === ch1.id)!;

    expect((await page.request.delete(`${API}/chapters/${ch1.id}`)).status()).toBe(409);
    expect((await page.request.patch(`${API}/pages/${held.id}`, { data: { chapterId: ch2.id } })).ok()).toBe(true);
    expect((await page.request.delete(`${API}/chapters/${ch1.id}`)).status()).toBe(204);

    // The planche was never destroyed: it lives under the chapter it was moved to.
    w = await ws();
    expect(w.chapters.map((c) => c.id)).not.toContain(ch1.id);
    expect(w.pages.find((p) => p.id === held.id)?.chapterId).toBe(ch2.id);
    await openChapter(page, slug, 2);
    await expect(planche(page, '01')).toBeVisible();
  });

  test('CS7-E6: usable at 375 / 768 / 1280 with no horizontal overflow', async ({ page }) => {
    await login(page, OWNER_EMAIL);

    for (const size of [
      { width: 375, height: 800 },
      { width: 768, height: 900 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(size);
      // The chapter sheet (Studio 5E) and its fields are usable at every width.
      await openChapterSheet(page, slug, 2);
      await expect(page.getByLabel('Titre du chapitre')).toHaveValue('Ch. 2 — La rencontre');
      await expect(page.getByLabel('Numéro')).toBeVisible();
      await expect(page.getByLabel('Résumé du chapitre')).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
  });
});

/** R2 — a chapter is a prerequisite for a planche; the rail's « ＋ Nouveau chapitre » creates and selects one. */
test.describe.serial('CS-7 R2 · chapter prerequisite on the chemin de fer', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS7 R2 ${Date.now()}`);
    await page.close();
  });

  test('CS7-E7: zero chapters → no strip, a message; « ＋ Nouveau chapitre » creates « Chapitre 1 » in one click', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);

    await expect(strip(page).getByText("Ce projet n'a pas encore de chapitre.")).toBeVisible({ timeout: 10_000 });
    await expect(strip(page).getByRole('button', { name: '＋', exact: true })).toHaveCount(0);

    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();

    // The new chapter is the selected one and the strip is live — no form, no tab switch.
    await expect(chapterEyebrow(page, 1)).toBeVisible({ timeout: 8_000 });
    await expect(rail(page).getByRole('button', { name: /^Ch\. 1 / })).toHaveAttribute('aria-current', 'true');
    await addPlanche(page);
    await expect(planche(page, '01')).toBeVisible();
  });

  test('CS7-E8: « ＋ Nouveau chapitre » again creates « Chapitre 2 » and switches the strip to it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 1);
    await expect(planche(page, '01')).toBeVisible();

    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();

    await expect(rail(page).getByRole('button', { name: /^Ch\. 2 / })).toHaveAttribute('aria-current', 'true', { timeout: 8_000 });
    await expect(chapterEyebrow(page, 2)).toBeVisible();
    // Ch. 1's planche is out of scope now that Ch. 2 is selected.
    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0);
  });

  // R3-3: the chapter's progress is derived from its planches — it moves in the same page load.
  test('CS7-E10: moving a planche to Validé advances the chapter count in the same page load', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 1);
    const ch1 = rail(page).getByRole('button', { name: /^Ch\. 1 / });
    // No planned length (quick-create): the count runs to the last planche, here its one planche.
    await expect(ch1).toContainText('00/01');

    await plancheMenu(page, '01', /Changer d'étape/, /Validé/);

    await expect(ch1).toContainText('01/01', { timeout: 8_000 });

    // The 44px tap-target floor at ~375px is not negotiable for the planche either.
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(planche(page, '01')).toBeVisible();
    expect((await planche(page, '01').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Polled: the Studio's resize handles unmount a render after the viewport change (Resizable.tsx).
    await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
  });

  test('CS7-E9: the auto-named chapters are listed and renamable from « La fiche du chapitre »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapterSheet(page, slug, 2);

    // The sheet's « Chapitres » card lists every chapter and switches between them (scoped to the sheet: the
    // Studio's chapter rail lists them too).
    const sheetRow = (name: RegExp) => page.locator('button.ep-infos-row', { hasText: name });
    await expect(sheetRow(/^Ch\. 1 Chapitre 1/)).toBeVisible({ timeout: 10_000 });
    await fillChapterForm(page, { title: 'La rencontre' });
    await expect(sheetRow(/^Ch\. 2 La rencontre/)).toBeVisible({ timeout: 5_000 });

    await page.reload();
    await expect(page.getByLabel('Titre du chapitre')).toHaveValue('La rencontre');
  });
});

/**
 * Round 4 — R4-1: leaving a view unmounted the board and re-seeded it from the once-fetched workspace, so a
 * fresh mutation vanished on the way back. Every assertion here is made AFTER a Planches → Fichiers →
 * Planches round trip.
 */
test.describe.serial('CS-7 R4 · chemin de fer mutations survive a tab round trip', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS7 R4 ${Date.now()}`);
    await page.close();
  });

  async function tabRoundTrip(page: Page) {
    const tabs = page.getByRole('navigation', { name: 'Sections du projet' });
    await tabs.getByRole('link', { name: 'Fichiers' }).click();
    await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible({ timeout: 10_000 });
    await tabs.getByRole('link', { name: 'Planches', exact: true }).click();
    await expect(strip(page)).toBeVisible({ timeout: 10_000 });
  }

  test('CS7-E11: a created planche, and its stage change, are still there after a tab round trip', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(chapterEyebrow(page, 1)).toBeVisible({ timeout: 8_000 });
    await addPlanche(page);

    await tabRoundTrip(page);
    await expect(planche(page, '01')).toBeVisible({ timeout: 8_000 });

    await plancheMenu(page, '01', /Changer d'étape/, /Nemu/);
    await expect(planche(page, '01')).toHaveAccessibleName(/^Planche 01 : Nemu/, { timeout: 8_000 });

    await tabRoundTrip(page);
    await expect(planche(page, '01')).toHaveAccessibleName(/^Planche 01 : Nemu/, { timeout: 8_000 });
  });

  // Owner 2026-12-15 (induced deviation): the vignette menu's « Déplacer vers un chapitre › » is R2-5's move.
  test('CS7-E12: a planche moved to another chapter from its menu survives the round trip', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 1);
    // A second chapter to move into: « ＋ Nouveau chapitre » selects it, so come back to Ch. 1.
    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(chapterEyebrow(page, 2)).toBeVisible({ timeout: 8_000 });
    await openChapter(page, slug, 1);
    await expect(planche(page, '01')).toBeVisible();

    await planche(page, '01').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Déplacer vers un chapitre/ }).click();
    await page.getByRole('menuitem', { name: /^Ch\. 2/ }).click();
    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0, { timeout: 8_000 });

    await tabRoundTrip(page);
    await expect(chapterEyebrow(page, 1)).toBeVisible();
    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0);
    await openChapter(page, slug, 2);
    await expect(planche(page, '01')).toHaveAccessibleName(/^Planche 01 : Nemu/, { timeout: 8_000 });
  });

  test('CS7-E13: a deleted planche stays deleted after the round trip', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 2);
    await expect(planche(page, '01')).toBeVisible();

    await planche(page, '01').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Supprimer la planche' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: /^Supprimer/ }).click();
    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0, { timeout: 8_000 });

    await tabRoundTrip(page);
    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0);
  });

  // The move without a pointer: Shift+F10 opens the vignette menu, the arrows and Enter do the rest. The
  // planche's own chapter is never offered, and both rail counts follow in the same page load (R3-3).
  test('CS7-E14: the keyboard moves a validated planche to another chapter; both rail counts follow and it persists', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openChapter(page, slug, 1);
    await addPlanche(page);
    await plancheMenu(page, '01', /Changer d'étape/, /Validé/);
    const ch1 = rail(page).getByRole('button', { name: /^Ch\. 1 / });
    const ch2 = rail(page).getByRole('button', { name: /^Ch\. 2 / });
    // No planned length on either (quick-create): ch2 is empty since CS7-E13, so it reads 00/00.
    await expect(ch1).toContainText('01/01', { timeout: 8_000 });
    await expect(ch2).toContainText('00/00');

    await planche(page, '01').focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu', { name: 'Planche 01' })).toBeVisible();
    await arrowTo(page, /Déplacer vers un chapitre/);
    await page.keyboard.press('Enter');
    const sub = page.getByRole('menu', { name: 'Planche 01' });
    await expect(sub.getByRole('menuitem', { name: /^Ch\. 1/ })).toHaveCount(0);
    await arrowTo(page, /^Ch\. 2/);
    await page.keyboard.press('Enter');

    await expect(strip(page).getByRole('link', { name: /^Planche / })).toHaveCount(0, { timeout: 8_000 });
    await expect(ch1).toContainText('00/00', { timeout: 8_000 });
    await expect(ch2).toContainText('01/01');

    await tabRoundTrip(page);
    await openChapter(page, slug, 2);
    await expect(planche(page, '01')).toHaveAccessibleName(/^Planche 01 : Validé/, { timeout: 8_000 });
  });
});

/**
 * R6, back after the rework (owner 2026-12-15, induced deviation: the redesign's hatch stands in for art).
 * A vignette draws its planche's linked drawing from the F-10 derivatives, a plain lazy <img> srcset,
 * the number on top; a planche with no drawing keeps the hatch.
 */
test.describe.serial('CS-7 R6 · the chemin de fer draws the linked artwork', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS7 R6 ${Date.now()}`);
    await page.close();
  });

  test('CS7-E15: a linked Encrage file replaces the hatch; a bare planche keeps it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(chapterEyebrow(page, 1)).toBeVisible({ timeout: 8_000 });
    await addPlanche(page);
    await addPlanche(page);

    // Studio 5A import: an « Encrage » file for Planche 01, at the imposed single format (1400 × 1900).
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByRole('radio', { name: 'Encrage', exact: true }).check({ force: true });
    await dialog.getByRole('combobox', { name: 'Planche' }).click();
    await page.getByRole('option', { name: /^Planche 01/ }).click();
    await dialog.getByLabel('Fichiers à importer').setInputFiles(plancheFile('planche-01.png'));
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });

    // The thumbnail derivative is made off the request path (F-8): reload until the vignette has it.
    const art = planche(page, '01').locator('img.ep-planches-art');
    await expect(async () => {
      await page.goto(`/projet/${slug}`);
      await expect(art).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 45_000 });

    // F-10: the bytes come from storage (derivatives, signed for a private file), never from the API.
    const src = (await art.getAttribute('src'))!;
    expect(src).toContain('thumb.webp');
    expect(src).not.toContain('/projects/');
    const srcset = (await art.getAttribute('srcset'))!;
    expect(srcset).toMatch(/thumb\.webp\S* 320w/);
    expect(srcset).toMatch(/web\.webp\S* 1280w/);
    await expect(art).toHaveAttribute('loading', 'lazy');
    await expect.poll(() => art.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    // The number stays on top of the drawing; the bare planche keeps the hatch.
    await expect(planche(page, '01').locator('.ep-planches-num')).toHaveText('01');
    await expect(planche(page, '02').locator('img')).toHaveCount(0);
  });
});

/** R8 — a double takes two numbers and two columns; drag reorders. */
test.describe.serial('CS-7 R8 · page placement', () => {
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS7 R8 ${Date.now()}`);
    await page.close();
  });

  test('CS7-E16: a double is numbered as two pages and drawn twice as wide; dragging reorders', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await rail(page).getByRole('button', { name: '＋ Nouveau chapitre' }).click();
    await expect(chapterEyebrow(page, 1)).toBeVisible({ timeout: 8_000 });
    await addPlanche(page);
    await addPlanche(page);

    // « Type de page › Double page » on the first: it takes 01–02, the next one renumbers to 03.
    await plancheMenu(page, '01', /Type de page/, /Double page/);
    await expect(planche(page, '01–02')).toBeVisible({ timeout: 8_000 });
    await expect(planche(page, '03')).toBeVisible();
    const single = (await planche(page, '03').boundingBox())!;
    const double = (await planche(page, '01–02').boundingBox())!;
    expect(double.width).toBeGreaterThan(single.width * 1.8);

    // Drag the single in front of the double: it becomes 01 and the double 02–03, and it persists.
    await planche(page, '03').dragTo(planche(page, '01–02'));
    await expect(planche(page, '01')).toBeVisible({ timeout: 8_000 });
    await expect(planche(page, '02–03')).toBeVisible();
    await page.reload();
    await expect(planche(page, '02–03')).toBeVisible({ timeout: 10_000 });
  });
});
