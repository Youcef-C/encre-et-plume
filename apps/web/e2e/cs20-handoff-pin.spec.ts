/**
 * CS-20 — « Passation du scénario » (scenario handoff pin) — scoped e2e acceptance suite.
 *
 * Real backend, real editor, real versions. The planche leaves Scénario from the Studio 1D Atelier's
 * stage bar (which stamps the pin server-side), the scenarist then snapshots a new version, and the
 * Atelier's « Scénario de la planche » panel must say so (« vN · figé », the stale marker) without ever
 * blocking anything. The kanban and its card modal are retired (redesign 2026-12-13); « Retirer la
 * passation » had no place in the Atelier and was dropped with them (CS20-E6 removed).
 *
 * Fixture: qa_e2e_cs12_owner@test.com creates its OWN fresh project (timestamped title) — the pin is
 * per card and this spec mutates the card's stage and its scenario's version chain, so sharing a
 * seeded project with another spec would cross-contaminate under parallel workers.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const MARKER = 'Le scénario a changé depuis la passation';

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

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

/** One planche in a fresh chapter, through the API (the kanban is gone). Returns its id. */
async function addPlanche(page: Page, slug: string): Promise<string> {
  let ws = await (await page.request.get(`${API}/projects/${slug}`)).json();
  if (ws.chapters.length === 0) {
    expect((await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} })).status()).toBe(201);
    ws = await (await page.request.get(`${API}/projects/${slug}`)).json();
  }
  const created = await page.request.post(`${API}/projects/${slug}/pages`, { data: { chapterId: ws.chapters[0].id } });
  expect(created.status()).toBe(201);
  return (await created.json()).id as string;
}

function stageButton(page: Page, name: string) {
  return page.getByRole('group', { name: 'Étape de la planche' }).getByRole('button', { name });
}

function caseBlock(page: Page, no: number) {
  return page.locator(`[data-case-block][data-case-no="${no}"]`);
}

async function typeIntoCase(page: Page, no: number, text: string) {
  const para = caseBlock(page, no).locator('[data-case-description] p').first();
  const box = await para.boundingBox();
  if (box) await para.click({ position: { x: box.width - 2, y: box.height - 2 } });
  else await para.click();
  await page.keyboard.type(text, { delay: 15 });
}

// CS-21 — no save button: the client compacts ~5s after the last edit. Wait for that PATCH.
async function saveDoc(page: Page) {
  await page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/pages\/[^/]+\/document/.test(r.url()) && r.ok(),
    { timeout: 20_000 },
  );
  await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 10_000 });
}

test.describe('CS-20 — scenario handoff pin', () => {
  test.describe.configure({ mode: 'serial' });

  let slug = '';
  let p1 = ''; // Planche 01 — the pinned one
  let p2 = ''; // Planche 02 — no scenario at all

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS20 Passation ${Date.now()}`);
    p1 = await addPlanche(page, slug);
    p2 = await addPlanche(page, slug);
    await page.close();
  });

  test('CS20-E1: a planche with no scenario at all leaves Scénario with no prompt and no pin', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/revision/${p2}`);
    await stageButton(page, 'Nemu').click();
    await expect(stageButton(page, 'Nemu')).toHaveAttribute('aria-current', 'step', { timeout: 10_000 });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByText(MARKER)).toHaveCount(0);
    await expect(page.getByText(/^v\d+ figé$/)).toHaveCount(0);
  });

  test('CS20-E2: an unsaved scenario offers « Créer une version »; « Passer sans version » still moves and pins the head', async ({ page }) => {
    await login(page, OWNER_EMAIL);

    // v1 — the first real content materializes the scenario asset.
    await page.goto(`/projet/${slug}/editeur/${p1}`);
    await typeIntoCase(page, 1, 'Rin pousse la porte du sanctuaire.');
    await saveDoc(page);
    await expect(page.getByRole('combobox', { name: 'Version affichée' })).toBeVisible({ timeout: 10_000 });

    // A further save moves the draft AHEAD of v1 without creating a version → the offer's signal (the
    // server ignores edits landing within 5s of a version write).
    await page.waitForTimeout(5_500);
    await typeIntoCase(page, 1, ' Le vent claque derrière elle.');
    await saveDoc(page);

    await page.goto(`/projet/${slug}/revision/${p1}`);
    await stageButton(page, 'Nemu').click();
    const offer = page.getByRole('alertdialog');
    await expect(offer).toBeVisible({ timeout: 5_000 });
    await expect(offer.getByRole('link', { name: 'Créer une version' })).toHaveAttribute('href', `/projet/${slug}/editeur/${p1}`);
    // The three actions fit on ONE row.
    const boxes = await Promise.all(
      [
        offer.getByRole('button', { name: 'Annuler' }),
        offer.getByRole('button', { name: 'Passer sans version' }),
        offer.getByRole('link', { name: 'Créer une version' }),
      ].map((l) => l.boundingBox()),
    );
    expect(new Set(boxes.map((b) => Math.round(b!.y))).size).toBe(1);
    await offer.getByRole('button', { name: 'Passer sans version' }).click();
    await expect(stageButton(page, 'Nemu')).toHaveAttribute('aria-current', 'step', { timeout: 10_000 });

    // The pin is at head → the cases panel states it, and no marker anywhere.
    await page.reload();
    await expect(page.getByText('v1 figé')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(MARKER)).toHaveCount(0);
  });

  test('CS20-E3: saving a NEW version raises the marker with the right pair in the Atelier', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/editeur/${p1}`);
    await typeIntoCase(page, 1, ' Une ombre bouge au fond.');
    await saveDoc(page);
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    await page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('combobox', { name: 'Version affichée' })).toContainText('v2', { timeout: 10_000 });

    await page.goto(`/projet/${slug}/revision/${p1}`);
    const left = page.getByRole('complementary', { name: 'Scénario de la planche' });
    await expect(left.getByText('v1 figé')).toBeVisible({ timeout: 10_000 });
    await expect(left.getByText(MARKER)).toBeVisible();
    await expect(left.getByText('v1 → v2')).toBeVisible();
  });

  test('CS20-E4: responsive — 375 / 768 / 1280, the marker wraps and never overflows', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    for (const [w, h, name] of [
      [375, 812, 'mobile-375'],
      [768, 1024, 'tablet-768'],
      [1280, 900, 'desktop-1280'],
    ] as [number, number, string][]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/projet/${slug}/revision/${p1}`);
      const left = page.getByRole('complementary', { name: 'Scénario de la planche' });
      await expect(left.getByText(MARKER)).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      // The marker WRAPS inside the panel; it never widens it. (Measured on the marker itself: since the
      // Studio rework the panel's resize handle straddles its edge on purpose, so the panel's own scrollWidth
      // is a few px wider at 1280.)
      const panelBox = (await left.boundingBox())!;
      const markerBox = (await left.getByRole('button', { name: /a changé depuis la passation/ }).boundingBox())!;
      expect(markerBox.x + markerBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 1);
      await page.screenshot({ path: `e2e/screenshots/cs20-handoff-${name}.png`, fullPage: true });
    }
  });

  test('CS20-E5: the marker opens the EXISTING compare modal on pinned ↔ head, and « J’ai pris connaissance » clears it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}/revision/${p1}`);
    await page.getByText(MARKER).click();

    const compare = page.getByRole('dialog', { name: /Comparer les versions/i });
    await expect(compare).toBeVisible({ timeout: 10_000 });
    await expect(compare.getByRole('combobox', { name: 'Version à gauche' })).toContainText('v1');
    await expect(compare.getByRole('combobox', { name: 'Version à droite' })).toContainText('v2');
    await page.screenshot({ path: 'e2e/screenshots/cs20-compare-from-pin.png' });

    await compare.getByRole('button', { name: 'J’ai pris connaissance' }).click();
    await expect(page.getByText(MARKER)).toHaveCount(0, { timeout: 10_000 });

    // Persisted, not just optimistic: the pin moved to v2.
    await page.reload();
    await expect(page.getByText(MARKER)).toHaveCount(0);
    await expect(page.getByText('v2 figé')).toBeVisible({ timeout: 10_000 });
  });
});
