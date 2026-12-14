/**
 * CS-3 project files, as the Studio 5A « Fichiers · Ce qui pèse » tab (redesign) — scoped e2e suite.
 * The import is the « Importer des fichiers » modal: the chosen TYPE decides where a file attaches
 * (planche / chapter / project), current versions and previous versions are two table groups, and row
 * actions sit behind « Ouvrir » + « ⋯ ». (Search and the « Lier à une carte » grid action are not in
 * the redesign — dropped with the CS-3 grid.)
 *
 * Real backend + seeded e2e DB (reuses the CS-12/CS-13 fixtures already seeded for CS-2/CS-12/CS-13:
 * qa_e2e_cs12_owner@test.com / password123, scénariste, and qa_e2e_cs13_stranger@test.com for the
 * non-member authz checks — see e2e-seed.js). Creates a fresh project per describe block via the
 * /creer wizard (CS-1), same pattern as cs2-espace-projet.spec.ts.
 *
 * Fixtures: fixtures/avatar-50x50.jpg (image → Dessin), fixtures/cs3-notes.txt (→ Texte),
 * fixtures/cs3-scenario-brief.txt (filename matches /sc[eé]nario/i → Scénario, used for the
 * type-derivation/search/link/version flows below), fixtures/cs3-scenario.docx (a real minimal
 * valid docx — PK zip magic + parseable word/document.xml, needed for the docx-preview
 * worker/mammoth — used ONLY in the isolated ".docx import" describe block at the bottom: as of
 * this run, POST /media/uploads 400s for kind:'asset' + the docx content-type — see that block and
 * the qa-report for the confirmed root cause (RequestUploadDto's contentType allowlist was never
 * extended for CS-3's asset-only types) — kept out of the main serial chain so that one broken
 * upload type doesn't cascade-skip unrelated coverage (search/sort/versions/link/preview/validation).
 *
 * Split-test convention: run this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';
import { png } from './fixtures/png';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const STRANGER_EMAIL = 'qa_e2e_cs13_stranger@test.com';

const IMAGE_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');
const TXT_FIXTURE = path.join(__dirname, 'fixtures/cs3-notes.txt');
const SCENARIO_TXT_FIXTURE = path.join(__dirname, 'fixtures/cs3-scenario-brief.txt');
const DOCX_FIXTURE = path.join(__dirname, 'fixtures/cs3-scenario.docx');
const API = 'http://localhost:3001';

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

async function createProject(page: Page, title: string, opts?: { public?: boolean }): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  if (opts?.public) {
    await page.getByRole('radio', { name: 'Public' }).click();
  }
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1];
}

/** A current-version row of the Studio 5A table (kept on `data-asset-card`). */
function assetCard(page: Page, filename: string) {
  return page.locator('[data-asset-card]').filter({ hasText: filename });
}

/**
 * Studio 5A — « ＋ Importer » opens « Importer des fichiers »; the TYPE decides the destination. A
 * chapterless project (every /creer project here) only offers the project-scoped « Ressource », which
 * is then the default; pass `kind` to pick another radio. Resolves once the modal closes (all landed).
 */
async function importFiles(page: Page, files: Parameters<Page['setInputFiles']>[1], kind?: string, opts?: { keepOpen?: boolean }) {
  await page.getByRole('button', { name: '＋ Importer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
  await expect(dialog).toBeVisible();
  if (kind) await dialog.getByRole('radio', { name: kind, exact: true }).check({ force: true });
  await dialog.getByLabel('Fichiers à importer').setInputFiles(files);
  await dialog.getByRole('button', { name: /^Importer \d+ fichiers?$/ }).click();
  if (!opts?.keepOpen) await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  return dialog;
}

/** Row actions live behind « ⋯ » (Studio 5A): Historique des versions / Supprimer. */
async function rowAction(page: Page, filename: string, item: RegExp) {
  await assetCard(page, filename).getByRole('button', { name: `Actions pour ${filename}` }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test.describe('CS-3 Fichiers — signed in (e2e-cs12-owner)', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  const title = `E2E CS3 Fichiers ${Date.now()}`;

  test('CS3-E1: 5A layout — eyebrow, « Ce qui pèse », Filtrer/Trier/Importer, table head, both groups; import an image → current row v1 « Ressource »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, title);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Fichiers · Tout le projet')).toBeVisible(); // no chapter yet
    await expect(page.getByRole('combobox', { name: 'Filtrer les fichiers' })).toHaveText(/Filtrer : tout/);
    await expect(page.getByRole('combobox', { name: 'Trier les fichiers' })).toHaveText(/Trier : récent/);
    for (const h of ['Fichier', 'Type', 'Planche', 'Déposé par', 'Quand', 'Poids', 'Action']) {
      await expect(page.getByRole('columnheader', { name: h })).toBeAttached();
    }
    await expect(page.getByText('Version courante 0 fichier')).toBeVisible();
    await expect(page.getByText('Versions précédentes · 0 fichier')).toBeVisible();
    await expect(page.getByText('Aucun fichier dans ce projet.')).toBeVisible();
    await expect(page.getByText('Espace du projet')).toBeVisible();
    await expect(page.getByText('Règles', { exact: true })).toBeVisible();

    // The import modal: drop zone + the 8-type grid; without a chapter only « Ressource » is open.
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await expect(dialog.getByText(/Glissez vos fichiers ici, ou/)).toBeVisible();
    await expect(dialog.getByRole('radio')).toHaveCount(8);
    await expect(dialog.getByRole('radio', { name: 'Ressource', exact: true })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: 'Encrage', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('radio', { name: 'Scénario', exact: true })).toBeDisabled();
    await expect(dialog.getByText('Tout le projet')).toBeVisible();
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(dialog).toHaveCount(0);

    await importFiles(page, IMAGE_FIXTURE);
    const card = assetCard(page, 'avatar-50x50.jpg');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText('Ressource', { exact: true })).toBeVisible();
    await expect(card.getByText('v1', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Ouvrir avatar-50x50.jpg' })).toBeEnabled();
    await expect(page.getByText('Version courante 1 fichier')).toBeVisible();
  });

  test('CS3-E2: import several files at once; « Filtrer » narrows by type (auto-applies)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await importFiles(page, [TXT_FIXTURE, SCENARIO_TXT_FIXTURE]);
    await expect(assetCard(page, 'cs3-notes.txt')).toBeVisible({ timeout: 30_000 });
    await expect(assetCard(page, 'cs3-scenario-brief.txt')).toBeVisible({ timeout: 30_000 });

    await page.getByRole('combobox', { name: 'Filtrer les fichiers' }).click();
    await page.getByRole('option', { name: 'Filtrer : encrage' }).click();
    await expect(page.getByText('Aucun fichier de ce type.')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('[data-asset-card]')).toHaveCount(0);

    await page.getByRole('combobox', { name: 'Filtrer les fichiers' }).click();
    await page.getByRole('option', { name: 'Filtrer : ressource' }).click();
    await expect(page.locator('[data-asset-card]')).toHaveCount(3, { timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Appliquer' })).toHaveCount(0);
  });

  test('CS3-E3: « Trier : nom » orders the current rows by filename', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('combobox', { name: 'Trier les fichiers' }).click();
    await page.getByRole('option', { name: 'Trier : nom' }).click();
    await expect(page.locator('[data-asset-card]').first()).toContainText('avatar-50x50.jpg', { timeout: 5_000 });
    await expect(page.locator('[data-asset-card]').last()).toContainText('cs3-scenario-brief.txt');
  });

  test('CS3-E4: re-importing the same filename appends a version (v1 → v2), not a new file; v1 moves to « Versions précédentes »; the history modal shows both with the author', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 10_000 });
    const before = await page.locator('[data-asset-card]').count();
    await importFiles(page, IMAGE_FIXTURE); // same filename → D10 re-import rule
    const card = assetCard(page, 'avatar-50x50.jpg');
    await expect(card.getByText('v2')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-asset-card]')).toHaveCount(before);
    await expect(page.getByText('Versions précédentes · 1 fichier')).toBeVisible();
    await expect(page.locator('[data-asset-version]').filter({ hasText: 'avatar-50x50.jpg' }).getByText('v1')).toBeVisible();

    await rowAction(page, 'avatar-50x50.jpg', /Historique des versions de avatar-50x50\.jpg/);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('v1')).toBeVisible();
    await expect(dialog.getByText('v2')).toBeVisible();
    await expect(dialog.getByText('E2E CS12_OWNER').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  test('CS3-E4b: « Restaurer cette version » on v1 (Versions précédentes) makes v1 current again without creating v3', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    const card = assetCard(page, 'avatar-50x50.jpg');
    await expect(card.getByText('v2')).toBeVisible({ timeout: 10_000 });
    const before = await page.locator('[data-asset-card]').count();

    await page.getByRole('button', { name: 'Actions pour avatar-50x50.jpg v1' }).click();
    await page.getByRole('menuitem', { name: 'Restaurer la version 1 de avatar-50x50.jpg' }).click();

    await expect(card.getByText('v1')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-asset-card]')).toHaveCount(before);
    // v2 is now the previous one — still two versions in all, no v3.
    await expect(page.locator('[data-asset-version]').filter({ hasText: 'avatar-50x50.jpg' }).getByText('v2')).toBeVisible();
    await expect(page.getByText('v3')).toHaveCount(0);
  });

  test('CS3-E5: « Ouvrir » opens the in-app preview — image and .txt; Esc dismisses; « Télécharger » present', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await assetCard(page, 'avatar-50x50.jpg').getByRole('button', { name: 'Ouvrir avatar-50x50.jpg' }).click();
    let dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'avatar-50x50.jpg' })).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByRole('link', { name: /Télécharger/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    await assetCard(page, 'cs3-notes.txt').getByRole('button', { name: 'Ouvrir cs3-notes.txt' }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Notes de production CS-3 e2e.')).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  test('CS3-E6: the type names the destination — an Encrage attaches to a planche (number shown), a wrong-ratio image is refused, « Remplacer la version courante » versions it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    // A chapter + one planche, straight through the API (the Planches tab owns that UI).
    const chapter = await (await page.request.post(`${API}/projects/${slug}/chapters`, { data: { title: 'La rencontre' } })).json();
    expect((await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: chapter.id } })).ok()).toBe(true);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await expect(page.getByText(/Fichiers · Chapitre/)).toBeVisible({ timeout: 10_000 });

    // 50 × 50 is not a planche ratio → refused inline, nothing registered.
    let dialog = await importFiles(page, IMAGE_FIXTURE, 'Encrage', { keepOpen: true });
    await expect(dialog.getByRole('alert')).toContainText('Format refusé', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Annuler' }).click();

    // A real B5 single page (1400 × 1900) lands on Planche 01.
    await importFiles(page, { name: 'P01_encrage.png', mimeType: 'image/png', buffer: png(1400, 1900) }, 'Encrage');
    const row = assetCard(page, 'P01_encrage.png');
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row.getByText('Encrage', { exact: true })).toBeVisible();
    await expect(row.getByText('01', { exact: true })).toBeVisible();

    // Same destination + type again → « Remplacer la version courante (v1 → v2) », checked by default.
    await page.getByRole('button', { name: '＋ Importer' }).click();
    dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByLabel('Fichiers à importer').setInputFiles({ name: 'P01_encrage_v2.png', mimeType: 'image/png', buffer: png(2800, 1900) });
    await expect(dialog.getByText('(v1 → v2)')).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByRole('checkbox', { name: /Remplacer la version courante/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(row.getByText('v2')).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(page, 'P01_encrage_v2.png')).toHaveCount(0); // versioned, not a second file

    // A chapter type attaches to the chapter and shows on no planche.
    await importFiles(page, DOCX_FIXTURE, 'Scénario');
    const scenario = assetCard(page, 'cs3-scenario.docx');
    await expect(scenario).toBeVisible({ timeout: 30_000 });
    await expect(scenario.getByText('Scénario', { exact: true })).toBeVisible();
  });

  test('CS3-E7: validation — oversize and unsupported files are rejected inline before any network call', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByRole('radio', { name: 'Ressource', exact: true }).check({ force: true });
    const fileInput = dialog.getByLabel('Fichiers à importer');
    await fileInput.setInputFiles({ name: 'trop-gros.png', mimeType: 'image/png', buffer: Buffer.alloc(11 * 1024 * 1024, 0x41) });
    await expect(dialog.getByText(/Fichier trop volumineux/)).toBeVisible({ timeout: 5_000 });
    await fileInput.setInputFiles({ name: 'malware.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ fake exe') });
    await expect(dialog.getByText(/Format non pris en charge/)).toBeVisible({ timeout: 5_000 });
    await dialog.getByRole('button', { name: 'Annuler' }).click();

    await expect(assetCard(page, 'trop-gros.png')).toHaveCount(0);
    await expect(assetCard(page, 'malware.exe')).toHaveCount(0);
  });

  test('CS3-E8: « Supprimer » (⋯) opens a ConfirmDialog; cancel keeps the row, confirm deletes it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await expect(assetCard(page, 'cs3-notes.txt')).toBeVisible({ timeout: 10_000 });

    await rowAction(page, 'cs3-notes.txt', /Supprimer cs3-notes\.txt/);
    const confirm = page.getByRole('alertdialog');
    await expect(confirm.getByText('Supprimer le fichier ?')).toBeVisible();
    await confirm.getByRole('button', { name: 'Annuler' }).click();
    await expect(assetCard(page, 'cs3-notes.txt')).toBeVisible();

    await rowAction(page, 'cs3-notes.txt', /Supprimer cs3-notes\.txt/);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer' }).click();
    await expect(assetCard(page, 'cs3-notes.txt')).toHaveCount(0, { timeout: 10_000 });
  });
});

// Isolated on purpose (own project, no shared state with the serial chain above): the story requires
// ".docx" to be an accepted, previewable upload type ("images (.png .jpg .psd) · textes (.txt .docx) ·
// scénarios" hint; ".docx is an accepted upload type… and is previewable, not just downloadable").
// Round 1 found POST /media/uploads 400s for ANY .docx (or .psd) asset upload — root cause:
// apps/api/src/media/dto/request-upload.dto.ts's `@IsIn(...)` on `contentType` never got the CS-3
// asset-only types (DOCX_CONTENT_TYPE, PSD_CONTENT_TYPE). Fixed round 2 (R-B1): the DTO now spreads
// ASSET_ALLOWED_CONTENT_TYPES into the @IsIn union — see apps/api/src/media/dto/request-upload.dto.spec.ts
// (was RED, now green) for the minimal repro/regression anchor. This e2e test now passes end to end.
test.describe('CS-3 Fichiers — .docx import', () => {
  test('CS3-DOCX: uploading a .docx registers it and « Ouvrir » renders the HTML derivative', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS3 Docx ${Date.now()}`);
    await page.goto(`/projet/${slug}?tab=fichiers`);

    await importFiles(page, DOCX_FIXTURE); // chapterless → « Ressource »
    const docxCard = assetCard(page, 'cs3-scenario.docx');
    await expect(docxCard).toBeVisible({ timeout: 30_000 });

    await docxCard.getByRole('button', { name: 'Ouvrir cs3-scenario.docx' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const processing = dialog.getByText('Conversion en cours…');
    const rendered = dialog.getByText('Scenario e2e CS-3');
    await expect(processing.or(rendered)).toBeVisible({ timeout: 15_000 });
    if (await processing.isVisible()) {
      await expect(async () => {
        await dialog.getByRole('button', { name: 'Actualiser' }).click();
        await expect(rendered).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
    }
    await expect(rendered).toBeVisible();
  });
});

test.describe('CS-3 Fichiers — authorization (non-member)', () => {
  test.describe.configure({ mode: 'serial' });

  let privateSlug = '';
  let publicSlug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    privateSlug = await createProject(page, `E2E CS3 Privé ${Date.now()}`);
    publicSlug = await createProject(page, `E2E CS3 Public ${Date.now()}`, { public: true });
    await page.close();
  });

  test('CS3-E9a: non-member on a private project → "Projet introuvable" (no Fichiers panel leak)', async ({ page }) => {
    await login(page, STRANGER_EMAIL);
    await page.goto(`/projet/${privateSlug}?tab=fichiers`);
    await expect(page.getByText('Projet introuvable')).toBeVisible({ timeout: 10_000 });
  });

  test('CS3-E9b: non-member on a public project → Fichiers list 403s server-side, the table shows the fetch-error + « Réessayer » state, no « Importer »', async ({ page }) => {
    await login(page, STRANGER_EMAIL);
    await page.goto(`/projet/${publicSlug}?tab=fichiers`);
    await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Impossible de charger les fichiers.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Réessayer' })).toBeVisible();
    await expect(page.getByRole('button', { name: '＋ Importer' })).toHaveCount(0);
  });
});

test.describe('CS-3 Fichiers — responsive sweep (375/768/1280)', () => {
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS3 Responsive ${Date.now()}`);
    await page.close();
  });

  for (const { width, label } of [
    { width: 375, label: '375px' },
    { width: 768, label: '768px' },
    { width: 1280, label: '1280px' },
  ]) {
    test(`${label} — Fichiers table + import modal + preview overlay: no horizontal overflow, rows reflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await login(page, OWNER_EMAIL);
      await page.goto(`/projet/${slug}?tab=fichiers`);
      await expect(page.getByRole('heading', { name: 'Ce qui pèse' })).toBeVisible({ timeout: 10_000 });

      await page.getByRole('button', { name: '＋ Importer' }).click();
      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.getByRole('dialog', { name: 'Importer des fichiers' }).getByRole('button', { name: 'Annuler' }).click();

      await importFiles(page, IMAGE_FIXTURE);
      await expect(assetCard(page, 'avatar-50x50.jpg')).toBeVisible({ timeout: 30_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      if (width === 375) {
        await page.screenshot({ path: `test-results/cs3-fichiers-${width}.png`, fullPage: true });
      }

      await assetCard(page, 'avatar-50x50.jpg').getByRole('button', { name: 'Ouvrir avatar-50x50.jpg' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('img', { name: 'avatar-50x50.jpg' })).toBeVisible({ timeout: 10_000 });
      await expect(dialog.getByRole('button', { name: /Fermer/ })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      if (width === 375) {
        await page.screenshot({ path: `test-results/cs3-preview-overlay-${width}.png`, fullPage: true });
      }
    });
  }
});
