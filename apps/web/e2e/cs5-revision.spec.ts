/**
 * CS-5 « Révision & corrections » → Studio 1D « Atelier » (redesign 2026-12-13) — scoped e2e suite.
 *
 * The review screen is now the Atelier: ONE planche at /projet/[slug]/revision/[pageId], inside the Studio
 * (dark bar, no tab row). Left: the planche's cases (its scenario document). Centre: the displayed file
 * with numbered pins, the stage bar (SCÉNARIO … VALIDÉ, the CS-26 gate) and « Passer la main ▾ ». Right:
 * « Corrections · N » (cards: Résoudre, « Assignée à … ▾ », CS-24 Vu / Rouvrir) | « Versions · N », and
 * « ＋ Corriger » → « Nouvelle correction » (case picked in the list or toute la planche, optional drawn
 * zone, Correction | Commentaire, Assignée à). The Studio bar carries « Planche NN » + the « Fichier
 * affiché » menu (versions by stage, Comparer deux versions, ＋ Importer une nouvelle version…).
 *
 * Retired with the redesign: the status filter (CS5-3), the « Valider les modifications » button (the
 * stage bar's Propre step keeps its gate), the always-on composer (CS5-8) and the CS-25 walkthrough
 * (« Passer en revue ») — the compare view keeps its onion-skin.
 *
 * Fixture: this spec's OWN project (`e2e-cs5-review`, e2e-seed.js) — owner = CS12 scénariste, a second
 * real member = CS12 dessinateur (authz negatives). The kanban is gone, so the planches are set up
 * through the API (DELETE + POST /pages) instead of the board UI.
 *
 * Hermeticity traps heeded (repo memory): kill a stale API on :3001 + flush `rl:*` before running.
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import { plancheFile } from './fixtures/png';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com'; // scénariste, owner of e2e-cs5-review — files every correction
const COLLAB_EMAIL = 'qa_e2e_cs12_collab@test.com'; // dessinateur, a REAL member — neither author nor assignee
const STRANGER_EMAIL = 'qa_e2e_cs13_stranger@test.com'; // signed-in, NOT a project member
const MULTI_SLUG = 'e2e-cs5-review'; // this spec's OWN dedicated fixture — never shared with another spec
const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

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

function noVerticalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight + 1);
}

// CI retry-hardening: the fixture is reset by e2e-seed.js once per suite, never between Playwright
// RETRIES of this serial block — so every attempt deletes the chapter's planches and recreates them.
async function freshPlanches(page: Page, count: number): Promise<string[]> {
  let ws = await (await page.request.get(`${API}/projects/${MULTI_SLUG}`)).json();
  if (ws.chapters.length === 0) {
    expect((await page.request.post(`${API}/projects/${MULTI_SLUG}/chapters`, { data: {} })).status()).toBe(201);
    ws = await (await page.request.get(`${API}/projects/${MULTI_SLUG}`)).json();
  }
  for (const p of ws.pages as { id: string }[]) await page.request.delete(`${API}/pages/${p.id}`);
  const chapterId = (ws.chapters as { id: string; number: number }[]).sort((x, y) => x.number - y.number)[0]!.id;
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const created = await page.request.post(`${API}/projects/${MULTI_SLUG}/pages`, { data: { chapterId } });
    expect(created.status()).toBe(201);
    ids.push((await created.json()).id as string);
  }
  return ids;
}

/** A correction card in the Atelier's right panel. */
function card(page: Page, id: string) {
  return page.locator(`.ep-atelier-card[data-correction-id="${id}"]`);
}

function caseBlock(page: Page, no: number) {
  return page.locator(`[data-case-block][data-case-no="${no}"]`);
}

function assetCard(page: Page, filename: string) {
  return page.locator('[data-asset-card]').filter({ hasText: filename });
}

async function typeIntoCase(page: Page, no: number, text: string) {
  const para = caseBlock(page, no).locator('[data-case-description] p').first();
  const box = await para.boundingBox();
  if (box) await para.click({ position: { x: box.width - 2, y: box.height - 2 } });
  else await para.click();
  await page.keyboard.type(text, { delay: 20 });
}

// CS-21 — there is no « Enregistrer » button any more: the client compacts ~5s after the last edit
// (and on hide/unmount). Wait for THAT request to land rather than pressing anything.
async function saveDoc(page: Page) {
  await page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/pages\/[^/]+\/document/.test(r.url()) && r.ok(),
    { timeout: 20_000 },
  );
  await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 10_000 });
}

test.describe('Studio 1D Atelier — CS-5 corrections, CS-24, CS-26', () => {
  test.describe.configure({ mode: 'serial' });

  let pageId1 = ''; // Planche 01 — scenario v1 + an Encrage file: every correction flow
  let pageId2 = ''; // Planche 02 — scenario v1, no file, no correction (empty states, CS-26)

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    [pageId1, pageId2] = await freshPlanches(page, 2);

    // Planche 01: materialize a v1 scenario document (cases for the left panel; scenario corrections).
    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pageId1}`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await typeIntoCase(page, 1, "Rin pénètre dans le sanctuaire abandonné, noyé d'ombre.");
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 });

    // Planche 01: an Encrage file — Studio 5A import, at the imposed B5 ratio (1400 × 1900).
    await page.goto(`/projet/${MULTI_SLUG}?tab=fichiers`);
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const importDialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await importDialog.getByRole('radio', { name: 'Encrage', exact: true }).check({ force: true });
    await importDialog.getByRole('combobox', { name: 'Planche' }).click();
    await page.getByRole('option', { name: /^Planche 01/ }).click();
    await importDialog.getByLabel('Fichiers à importer').setInputFiles(plancheFile('planche-01.png'));
    await importDialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(importDialog).toHaveCount(0, { timeout: 30_000 });
    await expect(assetCard(page, 'planche-01.png')).toBeVisible({ timeout: 30_000 });

    // Planche 01 goes to Corrections (the Propre step's CS-5 gate only applies from there).
    expect((await page.request.patch(`${API}/pages/${pageId1}/stage`, { data: { stage: 'corrections' } })).status()).toBe(200);

    // Entry point: a vignette of the chemin de fer opens the Atelier.
    await page.goto(`/projet/${MULTI_SLUG}`);
    await expect(page.getByRole('link', { name: /^Planche 01 : / })).toHaveAttribute('href', `/projet/${MULTI_SLUG}/revision/${pageId1}`);

    // Planche 02: a v1 scenario too, left untouched (the empty-list fixture).
    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pageId2}`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await typeIntoCase(page, 1, 'Une planche neuve, sans annotation.');
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 });

    await page.close();
  });

  test('ATL-1: the Atelier draws one planche — Studio bar extras, cases, the fitted file; a zone drawn on it files a correction through « Nouvelle correction »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);

    // No tab row on this route; the bar carries « Planche 01 » + the displayed file.
    await expect(page.getByText('Planche 01', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('navigation', { name: 'Sections du projet' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fichier affiché : ENCRAGE, v1' })).toBeVisible();

    // Left: the planche's cases, from its scenario document.
    const left = page.getByRole('complementary', { name: 'Scénario de la planche' });
    await expect(left.getByText(/Rin pénètre dans le sanctuaire/)).toBeVisible();
    await expect(left.getByRole('link', { name: 'Éditer les cases de la planche' })).toHaveAttribute('href', `/projet/${MULTI_SLUG}/editeur/${pageId1}`);

    // The displayed file is fitted (contain) and the surface is drawable.
    const img = page.getByAltText('Planche (v1)');
    await expect(img).toBeVisible({ timeout: 10_000 });
    expect(await img.evaluate((el) => (el as HTMLElement).style.objectFit)).toBe('contain');

    // No camera movement: draw via the keyboard fallback, scroll position never changes.
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const surface = page.getByRole('application', { name: 'Tracer une zone de correction' });
    await surface.focus();
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);

    // Drawing opens « Nouvelle correction » on the drawn zone.
    const dialog = page.getByRole('dialog', { name: 'Nouvelle correction' });
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    await expect(dialog.getByText('Zone tracée')).toBeVisible();

    // The committed draft box is still movable (arrow keys, +2 %).
    const mover = page.getByRole('button', { name: /Déplacer la zone/ });
    await mover.focus();
    await page.keyboard.press('ArrowRight');

    // A description is required.
    await dialog.getByRole('button', { name: 'Ouvrir la correction' }).click();
    await expect(dialog.getByText('Description requise')).toBeVisible();
    await dialog.getByLabel('Décrivez ce qui doit changer').fill("Agrandir le plan, on perd l'échelle.");
    await dialog.getByRole('button', { name: 'Ouvrir la correction' }).click();
    await expect(page.getByText('Correction demandée.')).toBeVisible({ timeout: 10_000 });

    // The card (CORRECTION tag, à corriger) and its pin at the MOVED position (0.375 + 0.02 → 39.5 %).
    const row = page.locator('.ep-atelier-card').filter({ hasText: 'Agrandir le plan' });
    await expect(row).toHaveAttribute('data-status', 'a_corriger');
    await expect(row.getByText('Correction', { exact: true })).toBeVisible();
    const pin = page.locator('[data-dessin-surface] [data-correction-id]').first();
    expect(await pin.evaluate((el) => (el as HTMLElement).style.left)).toBe('39.5%');
    await expect(page.getByRole('tab', { name: 'Corrections 1' })).toBeVisible();

    await page.screenshot({ path: 'e2e/screenshots/atelier-1280.png', fullPage: true });
  });

  test('ATL-2: « ＋ Version » imports a new version; « Comparer » shows old ↔ new with the opacity onion-skin; an older version is read-only', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await expect(page.getByAltText('Planche (v1)')).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: '＋ Version' }).click();
    const modal = page.getByRole('dialog', { name: 'Versions' });
    await expect(modal).toBeVisible({ timeout: 5_000 });
    await modal.getByLabel('Choisir un fichier pour la nouvelle version').setInputFiles(plancheFile('planche-01-v2.png'));
    await expect(modal.getByText('v2')).toBeVisible({ timeout: 15_000 });
    await modal.getByRole('button', { name: 'Fermer' }).click();
    await expect(page.getByRole('button', { name: 'Fichier affiché : ENCRAGE, v2' })).toBeVisible({ timeout: 10_000 });

    // Versions tab → Comparer: both panes + the onion-skin (opacity over two untouched images, no canvas).
    await page.getByRole('tab', { name: /^Versions / }).click();
    await page.getByRole('button', { name: 'Comparer' }).click();
    await expect(page.getByAltText('Planche révisée (v1)')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByAltText('Nouvelle planche (v2)')).toBeVisible();
    const slider = page.getByLabel(/^Fondu v1 → v2$/);
    await slider.fill('70');
    expect(await page.locator('[data-onion-skin]').evaluate((e) => getComputedStyle(e).opacity)).toBe('0.7');
    expect(await page.locator('.ep-dessin-compare canvas').count()).toBe(0);
    await page.getByRole('button', { name: 'Fermer la comparaison' }).click();

    // « Sélectionner » an older version: read-only (no drawing, no « ＋ Corriger ») until « Revenir sur v2 ».
    await page.getByRole('tab', { name: /^Versions / }).click();
    await page.locator('.ep-atelier-version').filter({ hasText: 'Encrage v1' }).getByRole('button', { name: 'Sélectionner' }).click();
    await expect(page.getByText('Lecture seule Encrage v1')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('application', { name: 'Tracer une zone de correction' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Revenir sur v2' }).click();
    await expect(page.getByAltText('Planche (v2)')).toBeVisible({ timeout: 10_000 });
  });

  test('ATL-3: deleting a correction asks first, with the on-brand red « Supprimer »', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    const row = page.locator('.ep-atelier-card').filter({ hasText: 'Agrandir le plan' });
    await row.hover();
    await row.getByRole('button', { name: 'Supprimer la demande' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Supprimer cette demande ?' });
    await expect(dialog.getByRole('button', { name: 'Supprimer', exact: true })).toHaveCSS('background-color', 'rgb(232, 38, 28)');
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('ATL-4: the whole Atelier fits the viewport at 1280 (no page scroll)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await expect(page.getByAltText('Planche (v2)')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => noVerticalOverflow(page)).toBe(true);
  });

  test('ATL-5: the Propre step keeps the CS-5 gate on ALL corrections — a scenario one (filed + resolved in the EDITOR) and a dessin one (resolved here)', async ({ page }) => {
    await login(page, OWNER_EMAIL);

    // A scenario correction from the editor (its home: a tagged case comment).
    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pageId1}`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
    await caseBlock(page, 1).locator('[data-case-description] p').first().click({ clickCount: 3 });
    await page.getByLabel('Commenter la sélection').fill("Remplacer « abandonné, noyé d'ombre » — trop chargé.");
    await page.getByRole('button', { name: 'Corriger', exact: true }).click(); // 2B: « Corriger » files the correction
    await expect(page.getByText('Demande de correction envoyée')).toBeVisible({ timeout: 10_000 });

    // The Atelier lists BOTH (the scenario one on its case), and the left panel flags case 1.
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    const dessinRow = page.locator('.ep-atelier-card').filter({ hasText: 'Agrandir le plan' });
    const scenarioRow = page.locator('.ep-atelier-card').filter({ hasText: 'Remplacer « abandonné' });
    await expect(dessinRow).toBeVisible({ timeout: 10_000 });
    await expect(scenarioRow).toContainText('Case 1');
    await expect(page.getByRole('tab', { name: 'Corrections 2' })).toBeVisible();

    // Direct API: 409 with the unresolved count (≥2).
    const forbidden = await page.request.post(`${API}/pages/${pageId1}/review/validate`);
    expect(forbidden.status()).toBe(409);
    expect((await forbidden.json()).unresolved).toBeGreaterThanOrEqual(2);

    // Résoudre the dessin one (wait for the real PATCH, not the optimistic paint).
    const resolved = page.waitForResponse((r) => /\/corrections\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH');
    await dessinRow.getByRole('button', { name: 'Résoudre' }).click();
    expect((await resolved).status()).toBe(200);
    await expect(dessinRow).toHaveAttribute('data-status', 'corrige', { timeout: 10_000 });

    // Propre is still refused — the scenario correction is open.
    const stages = page.getByRole('group', { name: 'Étape de la planche' });
    await stages.getByRole('button', { name: 'Propre' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'bloque le passage' })).toBeVisible({ timeout: 10_000 });

    // Resolve the scenario one from the EDITOR panel.
    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pageId1}`);
    const scenarioComment = page.locator('aside .ep-comments-scroll > div').filter({ hasText: 'Remplacer « abandonné' });
    await expect(scenarioComment).toBeVisible({ timeout: 10_000 });
    // 2B redesign: the status picker became one « Résoudre » (→ Corrigé) on the correction card.
    await scenarioComment.getByRole('button', { name: 'Résoudre' }).click();
    await expect(scenarioComment.getByText(/^Résolu par /)).toBeVisible({ timeout: 10_000 });

    // Now the Propre step moves the planche.
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await page.getByRole('group', { name: 'Étape de la planche' }).getByRole('button', { name: 'Propre' }).click();
    await expect(page.getByRole('group', { name: 'Étape de la planche' }).getByRole('button', { name: 'Propre' })).toHaveAttribute('aria-current', 'step', { timeout: 10_000 });
    await page.screenshot({ path: 'e2e/screenshots/atelier-populated-1280.png', fullPage: true });
  });

  test('ATL-6: « Passer la main » hands the planche to a member with a due date', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const me = await (await page.request.get(`${API}/auth/me`)).json();
    const ws = await (await page.request.get(`${API}/projects/${MULTI_SLUG}`)).json();
    const other = (ws.members as { accountId: string; displayName: string }[]).find((m) => m.accountId !== me.id)!;

    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await page.getByRole('button', { name: /^Passer la main/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Passer la main, Pl. 01' });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    // The rows show first names only, and both fixture members are « E2E … »: pick the collaborator's row by
    // its place in the member list (the popover keeps the workspace's order).
    const otherIndex = (ws.members as { accountId: string }[]).findIndex((m) => m.accountId === other.accountId);
    await dialog.getByRole('radiogroup', { name: 'À qui' }).getByRole('radio').nth(otherIndex).click();
    await dialog.getByLabel('Échéance').fill('2027-09-12');
    const patched = page.waitForResponse((r) => r.url().endsWith(`/pages/${pageId1}`) && r.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: 'Passer la main' }).click();
    expect((await patched).status()).toBe(200);
    await expect(dialog).toHaveCount(0);

    const after = await (await page.request.get(`${API}/projects/${MULTI_SLUG}`)).json();
    const p1 = (after.pages as { id: string; dueDate: string | null; assignees: { accountId: string }[] }[]).find((p) => p.id === pageId1)!;
    expect(p1.assignees[0]?.accountId).toBe(other.accountId);
    expect(p1.dueDate).toBe('2027-09-12');
  });

  test('CS5-5: an untouched planche shows « Aucune demande » and the hatched page', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId2}`);
    await expect(page.getByText('Aucune demande')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Aucun fichier de dessin sur cette planche.')).toBeVisible();
  });

  test('CS5-6: responsive at 375 / 768 / 1280 — no horizontal overflow; the three columns stack under 1024', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await expect(page.getByText('Planche 01', { exact: true })).toBeVisible({ timeout: 10_000 });

    for (const width of [1280, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
      await page.screenshot({ path: `e2e/screenshots/atelier-${width}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ep-atelier')!).flexDirection)).toBe('row');
    await page.setViewportSize({ width: 375, height: 800 });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ep-atelier')!).flexDirection)).toBe('column');
  });

  test('CS5-7: a member who is neither author nor assignee cannot change a correction\'s status (403) and sees no « Résoudre »; a non-member cannot validate (403)', async ({ browser }) => {
    const ownerCtx = await browser.newContext();
    const collabCtx = await browser.newContext();
    const strangerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    const collab = await collabCtx.newPage();
    const stranger = await strangerCtx.newPage();
    await login(owner, OWNER_EMAIL);
    await login(collab, COLLAB_EMAIL);
    await login(stranger, STRANGER_EMAIL);

    // A correction filed by the owner on Planche 01's file, assigned to nobody.
    const review = await (await owner.request.get(`${API}/pages/${pageId1}/review`)).json();
    const created = await owner.request.post(`${API}/pages/${pageId1}/corrections`, {
      data: { type: 'dessin', assetId: review.selected.assetId, anchor: { region: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } }, description: 'Corriger cette case.' },
    });
    expect(created.status()).toBe(201);
    const correctionId = (await created.json()).id as string;

    // Forged PATCH by COLLAB (a real member, neither author nor assignee) → 403.
    expect((await collab.request.patch(`${API}/corrections/${correctionId}`, { data: { status: 'corrige' } })).status()).toBe(403);

    // Client-side: COLLAB sees the card but no « Résoudre » and no assignee menu.
    await collab.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await expect(card(collab, correctionId)).toBeVisible({ timeout: 10_000 });
    await expect(card(collab, correctionId).getByRole('button', { name: 'Résoudre' })).toHaveCount(0);
    await expect(card(collab, correctionId).getByRole('button', { name: /Non assignée/ })).toHaveCount(0);

    // Validate by STRANGER (signed in, NOT a project member) → 403.
    expect((await stranger.request.post(`${API}/pages/${pageId1}/review/validate`)).status()).toBe(403);

    expect((await owner.request.delete(`${API}/corrections/${correctionId}`)).status()).toBe(204);
    await ownerCtx.close();
    await collabCtx.close();
    await strangerCtx.close();
  });

  // ── CS-26 — VALIDÉ is gated on corrections open against the CURRENT version ──────────────
  test('CS26: an open correction against the current version blocks Validé (chemin de fer + stage bar + 409), and the move works once resolved', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const pid = pageId2;
    expect((await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'scenario' } })).status()).toBe(200);

    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pid}`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await caseBlock(page, 1).locator('[data-case-description] p').first().click({ clickCount: 3 });
    await page.getByLabel('Commenter la sélection').fill('Revoir cette case avant validation.');
    const createResp = page.waitForResponse((r) => r.url().includes('/corrections') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Corriger', exact: true }).click(); // 2B: « Corriger » files the correction
    const correctionId = (await (await createResp).json()).id as string;

    // The vignette pre-empts the block with its count.
    await page.goto(`/projet/${MULTI_SLUG}`);
    await expect(page.getByRole('link', { name: /^Planche 02 : .*1 corrections/ })).toBeVisible({ timeout: 10_000 });

    // The Atelier's stage bar: Validé is disabled and the gate is spelled out; the API refuses (409).
    await page.goto(`/projet/${MULTI_SLUG}/revision/${pid}`);
    const stages = page.getByRole('group', { name: 'Étape de la planche' });
    await expect(stages.getByRole('button', { name: 'Validé' })).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
    await expect(page.getByText('1 correction bloque la validation')).toBeVisible();
    const blocked = await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'valide' } });
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).unresolved).toBe(1);
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      // Polled: the Atelier's resize handles unmount on the viewport change a render later (Resizable.tsx).
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
      await page.screenshot({ path: `e2e/screenshots/cs26-valide-blocked-${width}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // Resolved → the stage bar moves it to Validé.
    expect((await page.request.patch(`${API}/corrections/${correctionId}`, { data: { status: 'corrige' } })).status()).toBe(200);
    await page.reload();
    await stages.getByRole('button', { name: 'Validé' }).click();
    await expect(stages.getByRole('button', { name: 'Validé' })).toHaveAttribute('aria-current', 'step', { timeout: 10_000 });

    // Idempotence + the unguarded reverse move.
    expect((await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'valide' } })).status()).toBe(200);
    expect((await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'encrage' } })).status()).toBe(200);
  });

  // CS-26 follow-up — a correction filed against a SUPERSEDED version must NOT block the terminal move.
  test('CS26b: corrections filed against a SUPERSEDED version do not block VALIDÉ (the move succeeds with them still open)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const pid = pageId2;
    expect((await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'scenario' } })).status()).toBe(200);

    await page.goto(`/projet/${MULTI_SLUG}/editeur/${pid}`);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await caseBlock(page, 1).locator('[data-case-description] p').first().click({ clickCount: 3 });
    await page.getByLabel('Commenter la sélection').fill('À revoir — filed against the current head.');
    const createResp = page.waitForResponse((r) => r.url().includes('/corrections') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Corriger', exact: true }).click(); // 2B: « Corriger » files the correction
    await createResp;

    const blocked = await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'valide' } });
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).unresolved).toBeGreaterThanOrEqual(1);

    // A new version lands (an edit first: the snapshot dedupe guard refuses to clone a head).
    await caseBlock(page, 1).locator('[data-case-description] p').first().click();
    await page.keyboard.type(' Une ombre bouge au fond.');
    await page.waitForTimeout(6_000); // CS-21: idle compaction persists the edit before the snapshot
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    await page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('combobox', { name: 'Version affichée' })).toContainText('v2', { timeout: 15_000 });

    // The vignette stops pre-empting a block that no longer applies…
    await page.goto(`/projet/${MULTI_SLUG}`);
    await expect(page.getByRole('link', { name: /^Planche 02 : / })).not.toHaveAccessibleName(/corrections/, { timeout: 15_000 });

    // …and the move succeeds with the correction still OPEN.
    const ok = await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'valide' } });
    expect(ok.status()).toBe(200);
    const list = await (await page.request.get(`${API}/pages/${pid}/corrections`)).json();
    expect((list.items as { status: string }[]).some((c) => c.status !== 'corrige')).toBe(true);

    expect((await page.request.patch(`${API}/pages/${pid}/stage`, { data: { stage: 'scenario' } })).status()).toBe(200);
  });

  // ── CS-24 — the correction verification loop, through the Atelier UI ──────────────────────
  test('CS24: a correction filed with an assignee and resolved by them notifies the filer, deep-links to its card, « Vu » verifies and « Rouvrir » reopens', async ({ browser }) => {
    const ownerCtx = await browser.newContext();
    const collabCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    const collab = await collabCtx.newPage();
    await login(owner, OWNER_EMAIL);
    await login(collab, COLLAB_EMAIL);

    expect((await owner.request.patch(`${API}/pages/${pageId1}/stage`, { data: { stage: 'corrections' } })).status()).toBe(200);
    const me = await (await owner.request.get(`${API}/auth/me`)).json();
    const review = await (await owner.request.get(`${API}/pages/${pageId1}/review`)).json();
    const assignee = (review.members as { accountId: string; displayName: string }[]).find((m) => m.accountId !== me.id)!;

    // A files it from « ＋ Corriger » and hands it to B with « Assignée à ».
    await owner.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    await owner.getByRole('button', { name: '＋ Corriger' }).click();
    const dialog = owner.getByRole('dialog', { name: 'Nouvelle correction' });
    await dialog.getByLabel('Décrivez ce qui doit changer').fill('La main de la case 3 est à l’envers.');
    await dialog.getByRole('combobox', { name: 'Assignée à' }).click();
    await owner.getByRole('option', { name: assignee.displayName }).click();
    const posted = owner.waitForResponse((r) => r.url().endsWith(`/pages/${pageId1}/corrections`) && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Ouvrir la correction' }).click();
    const createdRes = await posted;
    expect(createdRes.status()).toBe(201);
    const createdBody = await createdRes.json();
    expect(createdBody.assigneeId).toBe(assignee.accountId);
    const correctionId = createdBody.id as string;

    // B — the ASSIGNEE — resolves it from B's own Atelier.
    await collab.goto(`/projet/${MULTI_SLUG}/revision/${pageId1}`);
    const collabRow = card(collab, correctionId);
    await expect(collabRow).toBeVisible({ timeout: 15_000 });
    const patched = collab.waitForResponse((r) => /\/corrections\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH');
    await collabRow.getByRole('button', { name: 'Résoudre' }).click();
    expect((await patched).status()).toBe(200);
    await expect(collabRow).toHaveAttribute('data-status', 'corrige', { timeout: 10_000 });

    // The filer is told, and the notification deep-links to the card, selected.
    await owner.goto('/notifications');
    const notif = owner.getByRole('button', { name: 'Votre correction a été marquée corrigée' });
    await expect(notif).toBeVisible({ timeout: 10_000 });
    await notif.click();
    await expect(owner).toHaveURL(new RegExp(`/projet/${MULTI_SLUG}/revision/${pageId1}\\?correction=${correctionId}`), { timeout: 15_000 });
    const row = card(owner, correctionId);
    await expect(row).toHaveAttribute('data-selected', 'true', { timeout: 10_000 });
    await expect(row.getByText('en attente de vérification')).toBeVisible();
    await expect(row.getByText(/Résolu par/)).toBeVisible();

    for (const width of [1280, 768, 375]) {
      await owner.setViewportSize({ width, height: 900 });
      await expect.poll(() => noHorizontalOverflow(owner)).toBe(true); // see CS26: the handles unmount a render later
      await owner.screenshot({ path: `e2e/screenshots/cs24-verification-${width}.png`, fullPage: true });
    }
    await owner.setViewportSize({ width: 1280, height: 900 });

    // « Vu » clears the marker WITHOUT changing the status.
    await row.getByRole('button', { name: 'Vu' }).click();
    await expect(row.getByText('en attente de vérification')).toHaveCount(0, { timeout: 10_000 });
    await expect(row).toHaveAttribute('data-status', 'corrige');

    // « Rouvrir » — one click — puts it back to à corriger and re-blocks validation.
    const reopened = owner.waitForResponse((r) => /\/corrections\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH');
    await row.getByRole('button', { name: 'Rouvrir' }).click();
    expect((await reopened).status()).toBe(200);
    await expect(row).toHaveAttribute('data-status', 'a_corriger', { timeout: 10_000 });
    const refused = await owner.request.post(`${API}/pages/${pageId1}/review/validate`);
    expect(refused.status()).toBe(409);

    expect((await owner.request.delete(`${API}/corrections/${correctionId}`)).status()).toBe(204);
    await ownerCtx.close();
    await collabCtx.close();
  });
});
