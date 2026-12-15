/**
 * CS-4 — Real-time collaborative script editor "Éditeur" — scoped e2e acceptance suite.
 *
 * Real backend + Redis adapter (no mocks) — the realtime block proves the `/editor` socket.io
 * namespace actually fans out across two independent browser contexts, same pattern as
 * mc9-messaging.spec.ts / mc13-comptoir-roster.spec.ts. Hermeticity traps heeded (repo memory):
 * kill a stale API on :3001 + flush `rl:*` before running (a stale server silently serves
 * pre-CS-4 code and every realtime/materialization assertion fails confusingly).
 *
 * Fixture accounts:
 *  - qa_e2e_cs12_owner@test.com / qa_e2e_cs13_stranger@test.com (existing fixtures, reused for the
 *    single-member blank/version/comments/entry-point flows + the non-member authz check).
 *  - The seeded `e2e-cs4-multi` project (CS12_OWNER scénariste + CS12_COLLAB dessinateur — 2 real
 *    WorkCreators, `apps/api/prisma/e2e-seed.js`) is this spec's OWN dedicated 2-real-member fixture,
 *    used for the two-context realtime collaboration block. e2e-seed.js resets that project's pages on
 *    every run, so each run gets a fresh card.
 *
 * CI fix (2026-07-15): this spec used to reuse `e2e-cs2-multi`, ALSO used by cs2-card-modal.spec.ts.
 * Under CI's file-level parallelism (workers:2) the two specs could run CONCURRENTLY and mutate the
 * SAME kanban board (cs2 assigning/commenting, cs4 adding cards) → duplicate/contended DOM elements →
 * strict-mode "resolved to 2 elements" in both specs' setup (reproduced live even after giving
 * cs5-revision its own separate fixture — cs2/cs4 still contended with EACH OTHER). This spec's
 * realtime tests only need a project with 2 real members for the join/awareness/attribution mechanic,
 * not cs2-card-modal's specific card/assignment state, so it now gets its OWN dedicated project
 * (`e2e-cs4-multi`) instead, leaving `e2e-cs2-multi` exclusively to cs2-card-modal.spec.ts.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const COLLAB_EMAIL = 'qa_e2e_cs12_collab@test.com';
const STRANGER_EMAIL = 'qa_e2e_cs13_stranger@test.com';
const MULTI_SLUG = 'e2e-cs4-multi'; // this spec's OWN dedicated fixture — never shared with another spec
const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const SCENARIO_TXT_FIXTURE = path.join(__dirname, 'fixtures/cs3-scenario-brief.txt');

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

/** The project slug of the Studio route the page is on. */
function slugOf(page: Page): string {
  return page.url().split('/projet/')[1]!.split(/[/?#]/)[0]!;
}

type WsPage = { id: string; title: string; fileTags: string[]; linkedFiles: { type: string; version: number }[] };
async function workspace(page: Page, slug = slugOf(page)): Promise<{ chapters: { id: string }[]; pages: WsPage[] }> {
  const res = await page.request.get(`${API}/projects/${encodeURIComponent(slug)}`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

/**
 * Studio rework: the CS-2 kanban (and its « ＋ Ajouter une carte ») is gone — the chemin de fer
 * replaced it. Planches are created through the same API the Planches tab uses (a chapter first, R2-1),
 * then the Studio is reloaded so its one workspace fetch sees them.
 */
async function addCard(page: Page, index = 1): Promise<string> {
  const title = `Page ${index}`;
  const slug = slugOf(page);
  let { chapters } = await workspace(page, slug);
  if (chapters.length === 0) {
    const ch = await page.request.post(`${API}/projects/${encodeURIComponent(slug)}/chapters`, { data: {} });
    expect(ch.ok()).toBeTruthy();
    chapters = [await ch.json()];
  }
  const res = await page.request.post(`${API}/projects/${encodeURIComponent(slug)}/pages`, { data: { chapterId: chapters[0]!.id, title } });
  expect(res.ok()).toBeTruthy();
  await page.reload();
  return title;
}

async function wsPage(page: Page, title: string, slug = slugOf(page)): Promise<WsPage> {
  const found = (await workspace(page, slug)).pages.find((p) => p.title === title);
  expect(found, `planche ${title}`).toBeTruthy();
  return found!;
}

/** « Cases · planche NN » — the planche's scenario editor (Studio 2B), opened by URL. */
async function editorHref(page: Page, title: string, slug = slugOf(page)): Promise<string> {
  return `/projet/${slug}/editeur/${(await wsPage(page, title, slug)).id}`;
}
async function openEditor(page: Page, title: string) {
  const slug = slugOf(page);
  await page.goto(await editorHref(page, title, slug));
  await expect(page.getByRole('group', { name: 'Document' })).toBeVisible({ timeout: 10_000 });
}

function caseBlock(page: Page, no: number) {
  return page.locator(`[data-case-block][data-case-no="${no}"]`);
}

// Scoped to DIRECT children of the comments list (`.ep-comments-scroll > div`, one per comment) — NOT
// `aside.locator('div', { hasText }).last()`, which over-matches: a case-level comment's own `{c.text}`
// div also satisfies `hasText` and sits deeper in DOM order, so `.last()` resolves to that inner text-only
// div instead of the comment card, silently losing the sibling "case N" / quote / "voir dans le texte"
// markup the test actually wants to assert on.
function commentItem(page: Page, text: string) {
  return page.getByRole('complementary', { name: 'Commentaires' }).locator('.ep-comments-scroll > div').filter({ hasText: text }).last();
}

// R2-8 (critical author-identity regression) — the bold `<b>{authorName}</b>` element inside a
// comment card (EditorClient.tsx:1325), so a test can assert WHOSE name is attached, not just that
// some comment with the right text exists.
function commentAuthor(page: Page, text: string) {
  return commentItem(page, text).locator('b').first();
}

/** Selects `text` inside a case's description. Keyboard selection is unreliable here: the 2B column wraps a
 *  sentence (Home / Shift+End act on the VISUAL line) and a collaborator's live updates can eat arrow presses.
 *  So focus the paragraph, then put the DOM selection exactly on the text; ProseMirror adopts it. */
async function selectCaseText(page: Page, no: number, text: string, caretAt?: number) {
  const para = caseBlock(page, no).locator('[data-case-description] p').first();
  await para.click();
  await para.evaluate((el, [t, at]) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i < 0) continue;
      const range = document.createRange();
      // `at` collapses the selection to a caret `at` characters into the text.
      range.setStart(n, at === null ? i : i + at);
      range.setEnd(n, at === null ? i + t.length : i + at);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`text not found in the case: ${t}`);
  }, [text, caretAt ?? null] as const);
}

async function typeIntoCase(page: Page, no: number, text: string) {
  // A plain click lands the caret wherever it hits (the paragraph's centre when the line already has
  // text) — appending to a non-empty case would then splice the new run mid-word. `End` is NOT a
  // reliable fix: on macOS the End key doesn't move the caret in a contenteditable. Instead click at the
  // paragraph's right edge, which places the caret at the end of the text (or the empty tail) cross-
  // platform (harmless on an empty case).
  const para = caseBlock(page, no).locator('[data-case-description] p').first();
  const box = await para.boundingBox();
  if (box) await para.click({ position: { x: box.width - 2, y: box.height - 2 } });
  else await para.click();
  await page.keyboard.type(text, { delay: 20 });
}

// CS-21 — persistence is background compaction: no « Enregistrer » button, no Ctrl+S. The client
// compacts ~5s after the last edit (and on hide/unmount), so wait for that PATCH to land, then for
// the header to settle back on « Enregistré ». Nothing is pressed and nothing steals editor focus.
async function saveDoc(page: Page) {
  await page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/(pages\/[^/]+\/document|chapters\/[^/]+\/scenario)/.test(r.url()) && r.ok(),
    { timeout: 20_000 },
  );
  await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 10_000 });
}

/** « Scénario · chapitre N » — the chapter's continuous scenario (Studio tab « Scénario du chapitre »). */
async function openChapterScenario(page: Page) {
  await page.goto(`/projet/${slugOf(page)}?tab=scenario`);
  await expect(page.getByRole('group', { name: 'Document' })).toBeVisible({ timeout: 10_000 });
}

// The toolbar's version-switcher combobox (`aria-label="Version affichée"`, e.g. "v1") — a bare
// `page.getByText('v1')` becomes ambiguous once ANY comment on the page also carries a per-row
// `v{n}` version chip (Fb-7), so scope to the toolbar specifically wherever a comment may already
// exist on the page.
function toolbarVersion(page: Page) {
  return page.getByRole('combobox', { name: 'Version affichée' });
}

test.describe('CS-4 Éditeur — blank scenario, autosave, versions, comments', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS4 Éditeur ${Date.now()}`);
    await addCard(page);
    await page.close();
  });

  test('CS4-E1: « Scénario de la planche » opens the 2B editor on a planche with no scenario — document bar, blank CASE 1, toolbar, disabled comment', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);

    // Studio 1B entry point: right-click the vignette › « Scénario de la planche ».
    await page.getByRole('link', { name: /^Planche 01/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Scénario de la planche/ }).click();
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    // 2B document bar (the Studio bar + tab row come from the layout): the mode switch, the save-version
    // action and the ⋯ menu (Comparer · Ouvrir un fichier · Copier le lien).
    const doc = page.getByRole('group', { name: 'Document' });
    await expect(doc.getByRole('link', { name: /Scénario chapitre 1/ })).toBeVisible({ timeout: 10_000 });
    await expect(doc.locator('[aria-current="page"]')).toHaveText('Cases planche 01');
    await page.getByRole('button', { name: 'Plus d’actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Ouvrir un fichier…' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Copier le lien' })).toBeVisible();
    await page.keyboard.press('Escape');

    // Toolbar: ↶ ↷ · Style ▾ · B I U · lists · ＋ Ajouter une case · Rechercher — no version chip yet
    // (not materialized) and comments disabled until the first save.
    const toolbar = page.getByRole('toolbar', { name: 'Mise en forme' });
    await expect(toolbar.getByRole('button', { name: 'Style ▾' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Gras' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Italique' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Souligné' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Liste à puces' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: '＋ Ajouter une case' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Rechercher' })).toBeVisible();
    await expect(page.getByText('v1')).toHaveCount(0);
    await expect(page.getByText('Enregistrez d’abord le scénario pour commenter.')).toBeVisible();

    // Canvas: a blank CASE 1 (item 15 — the "Planche N / M" counter was removed).
    await expect(caseBlock(page, 1)).toBeVisible();

    // No emojis anywhere in the shell chrome (user rule) — the file-dropdown/comment glyphs are SVGs.
    await expect(page.locator('body')).not.toContainText('📄');
  });

  test('CS4-E2: typing in CASE 1 autosaves in place and materializes a scenario asset — v1 chip + the planche carries the scénario file', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await typeIntoCase(page, 1, 'Rin pénètre dans le sanctuaire abandonné.');
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Enregistrer une nouvelle version' })).toBeVisible();

    // The kanban card face is gone (Studio rework): assert the planche's file tag + version on the workspace.
    await expect.poll(async () => (await wsPage(page, 'Page 1', slug)).fileTags).toContain('scenario');
    expect((await wsPage(page, 'Page 1', slug)).linkedFiles.find((f) => f.type === 'scenario')?.version).toBe(1);
  });

  // CS-21 (A2) — background compaction: typing then going idle ~5s persists on its own, exactly once,
  // with nobody pressing anything, and it still never creates a version. The header carries a passive
  // status, never a button.
  test('CS4-E2b (A): typing then idling ~5 s compacts once by itself, and creates NO version', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    // The content-persist endpoint is `PATCH /pages/:id/document` (see `autosaveEditorDocument` in
    // lib/api.ts) — a PATCH, not a POST, and no literal "/autosave" path segment. The version-creating
    // endpoint is `POST /pages/:id/document/versions`.
    const autosavePosts: string[] = [];
    const versionPosts: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (req.method() === 'PATCH' && /\/pages\/[^/]+\/document(\?|$)/.test(url)) autosavePosts.push(url);
      if (req.method() === 'POST' && url.includes('/document/versions')) versionPosts.push(url);
    });

    // A1 — the affordance is gone: no « Enregistrer » button, and Ctrl+S does not persist.
    await expect(page.getByRole('button', { name: 'Enregistrer', exact: true })).toHaveCount(0);

    await typeIntoCase(page, 1, ' Une phrase de plus pour tester la compaction de fond.');
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1_500); // inside the idle window — Ctrl+S must not have persisted anything
    expect(autosavePosts.length).toBe(0);

    // Now just wait: the idle tick compacts on its own.
    await saveDoc(page);
    // Screenshot evidence: the passive header status, for the qa-report.
    await page.screenshot({ path: 'e2e/screenshots/cs4-save-dirty-indicator.png' });
    expect(autosavePosts.length).toBe(1);
    expect(versionPosts.length).toBe(0);
  });

  test('CS4-E3: comment validation (empty rejected) + a valid per-case comment persists and anchors to the caret\'s case', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    // Comments are now enabled (materialized in CS4-E2).
    const sidebar = page.getByRole('complementary', { name: 'Commentaires' });
    const commentBox = page.getByLabel('Ajouter un commentaire');
    await expect(commentBox).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Commenter' }).click();
    await expect(sidebar.getByRole('alert')).toHaveText('Le commentaire ne peut pas être vide');

    await commentBox.fill('On raccourcit la réplique ?');
    await page.getByRole('button', { name: 'Commenter' }).click();
    const posted = commentItem(page, 'On raccourcit la réplique ?');
    await expect(posted).toBeVisible({ timeout: 10_000 });
  });

  test('CS4-E4: "Enregistrer une nouvelle version" snapshots vN explicitly; a further autosave does NOT bump it again', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    // Scoped to the toolbar (not a bare getByText): CS4-E3 already posted a plain comment, which
    // carries its own "v1" per-row chip in the sidebar (Fb-7) — a bare `getByText('v1')` is ambiguous
    // once that chip exists. Bug found in the PRE-EXISTING test (fixed here, test-only).
    await expect(toolbarVersion(page)).toContainText('v1', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    // Feedback 2026-09-01 — the version flow confirms through the base-preview modal.
    await page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible({ timeout: 10_000 });
    await expect(toolbarVersion(page)).toContainText('v2');

    // Another explicit content save (no version action) must NOT bump the chip past v2.
    await typeIntoCase(page, 1, ' Encore une phrase.');
    await saveDoc(page);
    await expect(toolbarVersion(page)).toContainText('v2');
    await expect(toolbarVersion(page)).not.toContainText('v3');

    await expect.poll(async () => (await wsPage(page, 'Page 1', slug)).linkedFiles.find((f) => f.type === 'scenario')?.version).toBe(2);
  });

  test('CS4-E5: reopening the editor loads the persisted draft (content survives a reload)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await expect(caseBlock(page, 1)).toContainText('Rin pénètre dans le sanctuaire abandonné.', { timeout: 10_000 });
    await expect(caseBlock(page, 1)).toContainText('Encore une phrase.');
  });

  // r4 (FR15, revert) — no version filter/chips anywhere: comments render as ONE plain list, mixing
  // plain and correction-tagged rows. r4 (FR14, Option B) — a correction-comment's highlight is tagged
  // distinctly (`ep-correction-highlight`) and its status (à corriger→en cours→corrigé) is now stepped
  // from THIS panel (the revision page no longer lists scenario corrections at all).
  test('CS4-E9 (r4 FR14/FR15): plain + correction comments coexist in ONE list (no version filter); the correction highlight is tagged; « Résoudre » moves it to Corrigé', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });
    await expect(toolbarVersion(page)).toContainText('v2', { timeout: 10_000 }); // head is v2 (bumped in CS4-E4)

    // FR15 — the per-version comment filter is GONE (r2/r3 revert).
    await expect(page.getByLabel('Filtrer les commentaires par version')).toHaveCount(0);
    await expect(page.getByText('Toutes les versions')).toHaveCount(0);

    const plainComment = commentItem(page, 'On raccourcit la réplique ?'); // filed in CS4-E3, while head was v1
    await expect(plainComment).toBeVisible({ timeout: 10_000 });

    // File a scenario correction via « Corriger » — a tagged comment (FR14). This
    // paragraph now holds THREE concatenated sentences (built up across CS4-E2/E2b/E4) — a triple-click
    // only selects the SENTENCE under the click point in this Chromium build, not the whole paragraph
    // (bug found while writing this test — matches CS4-E5it's own comment about relying on Home/Shift+End
    // rather than triple-click for reliable whole-line selection); use Home/Shift+End instead.
    const descPara = caseBlock(page, 1).locator('[data-case-description] p').first();
    await descPara.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.getByLabel('Commenter la sélection').fill('Correction sur la v2.');
    const createCorrectionResp = page.waitForResponse(
      (r) => r.url().includes('/corrections') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Corriger', exact: true }).click();
    expect((await createCorrectionResp).status()).toBe(201);
    await expect(page.getByText('Demande de correction envoyée')).toBeVisible({ timeout: 10_000 });

    // The tagged comment arrives via the `editor:comment` WS fan-out (B9) — same live-echo mechanism
    // already exercised by CS4-RT's cross-context comment check, just echoed back to the SAME emitting
    // client here; give it a generous margin.
    const correctionComment = commentItem(page, 'Correction sur la v2.');
    await expect(correctionComment).toBeVisible({ timeout: 20_000 });
    await expect(correctionComment.getByText('Correction', { exact: true })).toBeVisible(); // the 2B tag

    // File a genuine RANGE-ANCHORED plain comment on the DIALOGUE block (a separate leaf from the
    // description paragraph the correction just anchored to) so its highlight can be contrasted
    // against the correction's tagged one, without the two decorations overlapping on the same text.
    //
    // Bug 2 fix (2026-07-15, `clampHighlightToBlock`) — a correction filed on a whole line landed its
    // `to` at the following (empty) field's block boundary; typing there used to grow the correction's
    // decoration into the dialogue and overshoot onto the plain comment's own range (ProseMirror merges
    // overlapping decorations' classes) — the exact QA-found cross-comment mis-tag. Keep a brief settle
    // after the click as defensive margin for the WS echo, then assert the fix HARD (no more soft/scoped
    // workarounds): the plain highlight must NEVER carry the correction class, and there must be exactly
    // ONE `.ep-correction-highlight` on the whole page (the description's own, not a bled-over copy).
    const dialogue = caseBlock(page, 1).locator('[data-case-dialogue] p').first();
    await dialogue.click();
    await page.waitForTimeout(500);
    await page.keyboard.type('Une réplique à commenter.');
    // A single short sentence with nothing else in the paragraph — a real triple-click reliably selects
    // the whole (only) sentence here (unlike the multi-sentence description paragraph elsewhere in this
    // file, where triple-click only grabs the sentence under the click point).
    await dialogue.click({ clickCount: 3 });
    await page.getByLabel('Commenter la sélection').fill('Simple commentaire ancré, pas une correction.');
    await page.getByRole('button', { name: 'Commenter' }).click();
    await expect(commentItem(page, 'Simple commentaire ancré, pas une correction.')).toBeVisible({ timeout: 10_000 });
    const plainHighlight = dialogue.locator('.ep-comment-highlight').first();
    await expect(plainHighlight).toBeVisible({ timeout: 5_000 });
    await expect(plainHighlight).not.toHaveClass(/ep-correction-highlight/);
    await expect(caseBlock(page, 1).locator('.ep-correction-highlight')).toHaveCount(1);

    // B3/FR14 — BOTH the plain and the correction comment render fully (author, quote, text) in the
    // SAME single list — the exact regression FR14/FR15 must not reproduce.
    await expect(plainComment).toBeVisible();
    await expect(correctionComment).toBeVisible();

    // FR14 — the correction's in-canvas highlight IS visually tagged (double-underline class), distinct
    // from a plain comment highlight (colour-plus-shape, not colour-only — a11y); with Bug 2 fixed this
    // is the ONLY `.ep-correction-highlight` on the page (already proven above), on its real anchor.
    const correctionHighlight = caseBlock(page, 1).locator('[data-case-description] .ep-correction-highlight');
    await expect(correctionHighlight).toBeVisible({ timeout: 5_000 });

    // FR14 / Studio 2B — the author resolves it from the card (« Résoudre » → PATCH /corrections/:id,
    // status corrige); the card then reads « Résolu par … » and the case loses its red outline.
    await correctionComment.getByRole('button', { name: 'Résoudre' }).click();
    await expect(correctionComment.getByText(/^Résolu/)).toBeVisible({ timeout: 10_000 });
    await expect(correctionComment.getByRole('button', { name: 'Résoudre' })).toHaveCount(0);
  });

  // Item 1 (r5) — "Comparer les versions" side-by-side modal: both scenario versions on the A4 sheet,
  // default N-1↔N, pickers, Escape/backdrop close.
  test('CS4-E10 (r5 Item 1): ⋯ › « Comparer les versions » opens a modal with both versions on the A4 sheet, defaults N-1↔N, and closes on Escape', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });
    await expect(toolbarVersion(page)).toContainText('v2', { timeout: 10_000 }); // ≥2 versions exist (CS4-E4)

    // Studio 2B — « Comparer les versions » lives in the document bar's ⋯ menu.
    const openCompare = async () => {
      await page.getByRole('button', { name: 'Plus d’actions' }).click();
      await page.getByRole('menuitem', { name: 'Comparer les versions' }).click();
    };
    await openCompare();

    const modal = page.getByRole('dialog', { name: 'Comparer les versions' });
    await expect(modal).toBeVisible({ timeout: 5_000 });
    // Default pickers read v1 ↔ v2 (N-1 ↔ N, head = v2).
    await expect(modal.getByLabel('Version à gauche')).toContainText('v1');
    await expect(modal.getByLabel('Version à droite')).toContainText('v2');
    // Both panes render on the A4 sheet (VersionSheet — `.ep-case-block`), with real content.
    const sheets = modal.locator('.ep-compare-sheet .ep-case-block');
    await expect(sheets).toHaveCount(2, { timeout: 10_000 });
    await expect(modal).toContainText('Rin pénètre dans le sanctuaire abandonné.');

    // r6 C7 — the modal is portalled to <body> (a direct child, escaping the editor's own sticky-header
    // stacking context) and renders ABOVE the top nav banner at every breakpoint, header included.
    const isBodyChild = await modal.evaluate((el) => {
      let n: Node | null = el;
      while (n && n.parentElement !== document.body) n = n.parentElement;
      return n?.parentElement === document.body;
    });
    expect(isBodyChild).toBe(true);
    const modalZ = await modal.evaluate((el) => Number(getComputedStyle(el.parentElement!).zIndex));
    const navZ = await page.getByRole('banner').first().evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
    expect(modalZ).toBeGreaterThan(navZ);
    // Visually: the title, at the very top of the panel, must not be covered by the nav banner —
    // its bounding box top must sit at/after the nav's own bottom edge (nothing overlapping above it).
    const titleBox = (await modal.getByText('Comparer les versions').boundingBox())!;
    const navBox = (await page.getByRole('banner').first().boundingBox())!;
    expect(titleBox.y).toBeGreaterThanOrEqual(navBox.y + navBox.height - 2);

    // r6 C8 — diff highlighting: v2 appends text to the same paragraph as v1 (a "changed" leaf block),
    // so the right pane must show word-level `<ins>` runs over the sanitized HTML (not colour-only —
    // `<ins>`/`<del>` are real semantic tags, not just a CSS colour). The sr-only "Ajouté :"/"Supprimé :"
    // label applies to WHOLE added/removed blocks (covered at the unit level in version-compare.test.ts);
    // this fixture only exercises a word-level change, so assert the `<ins>` runs themselves here.
    const insRuns = modal.locator('.ep-compare-sheet ins');
    await expect(insRuns.first()).toBeVisible({ timeout: 5_000 });
    await expect(insRuns.first()).toHaveText(/./); // carries real (non-empty) added text, not colour-only

    await page.screenshot({ path: 'e2e/screenshots/cs4-compare-modal.png', fullPage: true });

    // Escape closes it.
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    // Re-open, close via backdrop click (mousedown on the overlay itself, not the panel). Compute a
    // point definitely OUTSIDE the centered panel's bounding box (rather than guessing a fixed corner,
    // which can land inside the panel depending on the actual viewport/panel geometry).
    await openCompare();
    const reopened = page.getByRole('dialog', { name: 'Comparer les versions' });
    await expect(reopened).toBeVisible({ timeout: 5_000 });
    const panelBox = (await reopened.boundingBox())!;
    const outsideX = panelBox.x > 20 ? panelBox.x - 10 : panelBox.x + panelBox.width + 10;
    await page.mouse.click(outsideX, panelBox.y + panelBox.height / 2);
    await expect(reopened).toHaveCount(0);
  });

  // CS-21 (F1/F2/F6) — the save affordance is gone; the same header slot carries a passive status
  // that reports and is never a button, and truncates rather than wrapping the header at any width.
  test('CS4-E11 (CS-21): no « Enregistrer » button; the header slot is a passive status that truncates at 375/768/1280', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await expect(page.getByRole('button', { name: 'Enregistrer', exact: true })).toHaveCount(0);
    await expect(page.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 15_000 });
    // « ● Enregistré · il y a 12 s » — the whole report is the status region.
    const status = page.locator('.ep-ed-status');
    await expect(status).toHaveRole('status');
    // It reports; it is not an affordance.
    expect(await status.evaluate((el) => el.closest('button') !== null)).toBe(false);

    const header = page.locator('.ep-ed-subbar'); // the 2B document bar
    for (const [w, h] of [[375, 800], [768, 900], [1280, 900]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await expect(status).toBeVisible();
      // F6 — one line, truncated, and never wider than the header (no horizontal overflow).
      const box = (await status.boundingBox())!;
      const headerBox = (await header.boundingBox())!;
      expect(box.height).toBeLessThan(26); // a single 12px line, never wrapped to two
      expect(box.x + box.width).toBeLessThanOrEqual(headerBox.x + headerBox.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.screenshot({ path: `e2e/screenshots/cs21-status-${w}.png` });
    }
  });
});

// Isolated on purpose (own project, own describe block — NOT chained into the serial flow above): a
// failure here must not cascade-skip the unrelated autosave/version/comment coverage in that block.
test.describe('CS-4 Éditeur — presence count (single connected user)', () => {
  test('CS4-E1b: a single connected browser shows exactly "1 en ligne" and lists itself once (no self-duplication)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS4 Présence ${Date.now()}`);
    await addCard(page);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 }); // editor mounted, awareness settled
    await page.waitForTimeout(1500); // let the CollaborationCaret ProseMirror view finish mounting
    // Presence is the header count (the named roster was removed — see EditorClient.test.tsx). A single
    // connected browser must read EXACTLY "1 en ligne": if self were double-counted (the old caret-clobber
    // bug) readPeers would leak the self clientID back in and the header would read "2 en ligne".
    await expect(page.getByText('1 en ligne')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('2 en ligne')).toHaveCount(0);
  });
});

// Bug fix (2026-07-15) — scenario version off-by-one: a blank/on-mount Save used to materialize an
// EMPTY v1, shifting all real content one version late (v1 empty, first real content lands in v2, etc).
// The server (`isBlankHtml` guard in `autosave`) and the client (`save()`'s own blank-html no-op) both
// now refuse to persist a blank document. This is the LIVE, real-API, real-browser proof the coordinator
// asked for — no mocks — reading each version's actual content back via the editor's own version
// switcher (Fb-5, read-only view) so the observed version↔content mapping is exactly what a real user
// would see.
test.describe('CS-4 Éditeur — bug fix: scenario version off-by-one (real content, no shifted versions)', () => {
  test('CS4-E12: a blank/stray Save is a no-op (no empty v1); v1 = the first real content; "Enregistrer une nouvelle version" makes v2 = the snapshot, v1 stays unchanged', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS4 Versioning ${Date.now()}`);
    await addCard(page);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });

    // 1) A blank document (nothing typed yet) must never be persisted: no PATCH, no "v1", no
    // materialization at all. Nothing has been typed, so no compaction tick is even scheduled —
    // assert the pre-conditions the no-op protects: no version chip, comments still gated.
    await expect(toolbarVersion(page)).toHaveCount(0);
    await expect(page.getByText('Enregistrez d’abord le scénario pour commenter.')).toBeVisible();
    // CS-21 A1 — a real Ctrl+S keypress must persist nothing (the binding is gone; it may fall
    // through to the browser). Watch the real persist endpoint: `PATCH /pages/:id/document`.
    let strayRequestFired = false;
    const onReq = (req: import('@playwright/test').Request) => {
      if (req.method() === 'PATCH' && /\/pages\/[^/]+\/document(\?|$)/.test(req.url())) strayRequestFired = true;
    };
    page.on('request', onReq);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(800); // give a real (wrongly-fired) request time to show up
    page.off('request', onReq);
    expect(strayRequestFired).toBe(false);
    await expect(toolbarVersion(page)).toHaveCount(0); // still not materialized

    // 2) Real content in, explicit Save → v1 = exactly this content (never empty, never shifted). v1 IS
    // the head at this point, so the version switcher's "v1" option is live-editing, not a distinct
    // read-only snapshot (selecting the current head is a no-op per `onSelectVersion`) — read v1's
    // content straight off the live canvas, which is exactly what a head version's content is.
    const v1Text = `CONTENU-V1-UNIQUE-${Date.now()}`;
    await typeIntoCase(page, 1, v1Text);
    await saveDoc(page);
    await expect(toolbarVersion(page)).toContainText('v1', { timeout: 10_000 });
    // The off-by-one symptom would show v1 EMPTY (content shifted into v2 on the NEXT save) — assert
    // the head's own content is present now, before any second version exists.
    await expect(caseBlock(page, 1)).toContainText(v1Text);

    // 3) Add more content, snapshot an explicit v2 — v1 must NOT have shifted to include it.
    const v2Extra = ` SUITE-V2-${Date.now()}`;
    await typeIntoCase(page, 1, v2Extra);
    await saveDoc(page);
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    // Feedback 2026-09-01 — the version flow confirms through the base-preview modal.
    await page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible({ timeout: 10_000 });
    await expect(toolbarVersion(page)).toContainText('v2', { timeout: 10_000 });
    // v2 IS the head now — its content is the live canvas: v1's text + the new sentence (the real
    // snapshot taken at v2-creation time), not shifted/duplicated.
    await expect(caseBlock(page, 1)).toContainText(v1Text + v2Extra);

    // v1, re-read via the version switcher NOW that it's no longer head (a genuine read-only snapshot),
    // is STILL exactly the original — no off-by-one shift occurred
    // (the classic symptom was "v1 = v2, v2 = v3": re-reading v1 here would show the SUITE-V2 text too).
    await toolbarVersion(page).click();
    await page.getByRole('option', { name: 'v1' }).click();
    await expect(page.getByText('Lecture seule v1', { exact: true })).toBeVisible({ timeout: 10_000 });
    const v1Again = page.locator('.ep-version-sheet');
    await expect(v1Again).toContainText(v1Text, { timeout: 10_000 });
    await expect(v1Again).not.toContainText(v2Extra.trim());

    await page.screenshot({ path: 'e2e/screenshots/cs4-version-offbyone-v1.png', fullPage: true });
  });
});

test.describe('CS-4 Éditeur — edit an existing linked scenario file (no duplicate asset)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS4 Fichier existant ${Date.now()}`);
    await addCard(page);
    // Studio 5A import (« Scénario » is a chapter type), then link it to Page 1 through the CS-3 link
    // API — the 5A table draws no « Lier à une carte » action.
    await page.goto(`/projet/${slug}?tab=fichiers`);
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const importDialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await importDialog.getByRole('radio', { name: 'Scénario', exact: true }).check({ force: true });
    await importDialog.getByLabel('Fichiers à importer').setInputFiles(SCENARIO_TXT_FIXTURE);
    await importDialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(importDialog).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-asset-card]').filter({ hasText: 'cs3-scenario-brief.txt' })).toBeVisible({ timeout: 30_000 });
    const assets = await (await page.request.get(`http://localhost:3001/projects/${slug}/assets?q=cs3-scenario-brief`)).json();
    const workspace = await (await page.request.get(`http://localhost:3001/projects/${slug}`)).json();
    const page1 = workspace.pages.find((p: { title: string }) => p.title === 'Page 1');
    expect((await page.request.post(`http://localhost:3001/assets/${assets.items[0].id}/link`, { data: { pageId: page1.id } })).ok()).toBe(true);
    await page.close();
  });

  test('CS4-E6: the planche editor opens the linked .txt (and ⋯ › Ouvrir un fichier lists it); editing + autosave does not spawn a duplicate asset', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    // The CS-2 card modal is gone (Studio rework): the planche editor resolves its linked scenario itself.
    await openEditor(page, 'Page 1');
    await page.getByRole('button', { name: 'Plus d’actions' }).click();
    await page.getByRole('menuitem', { name: 'Ouvrir un fichier…' }).click();
    await expect(page.getByRole('menuitem', { name: /cs3-scenario-brief\.txt/ })).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    // .txt content is converted to <p> paragraphs and seeded into CASE 1's description.
    await expect(caseBlock(page, 1)).toContainText('Brief de scenario e2e CS-3.', { timeout: 10_000 });

    await typeIntoCase(page, 1, ' Ajout édition.');
    await saveDoc(page);

    await page.goto(`/projet/${slug}?tab=fichiers`);
    await expect(page.locator('[data-asset-card]').filter({ hasText: 'cs3-scenario-brief.txt' })).toHaveCount(1, { timeout: 10_000 });
  });
});

test.describe('CS-4 Éditeur — entry point: a planche with no scenario opens a blank editor', () => {
  test('CS4-E7: « Scénario de la planche » on a fresh planche opens a blank CASE 1 (no version yet)', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS4 Nouveau scénario ${Date.now()}`);
    await addCard(page);
    await page.getByRole('link', { name: /^Planche 01/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Scénario de la planche/ }).click();

    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });
    await expect(caseBlock(page, 1)).toBeVisible();
    await expect(page.getByText('v1')).toHaveCount(0);
  });
});

test.describe('CS-4 Éditeur — version-note split button (item 22)', () => {
  test('CS4-E22: the chevron opens a note form; submitting snapshots WITH the note, visible in the CS-3 version history', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS4 Note version ${Date.now()}`);
    await addCard(page);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await typeIntoCase(page, 1, 'Kenji observe le quartier depuis le pont.');
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 });

    // B11 (the server-side snapshot dedupe guard) refuses to create a version identical to the
    // head — a real content change is required before EACH version-bump, not just a save. Bug found
    // in the PRE-EXISTING test (fixed here, test-only): it used to request v1→v2 with unchanged
    // content, which the guard correctly no-ops.
    await typeIntoCase(page, 1, ' Encore une phrase avant la deuxième version.');
    await saveDoc(page);
    // Primary split-button click (no chevron) snapshots immediately, without a note — v1 → v2.
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    // Feedback 2026-09-01 — the version flow confirms through the base-preview modal.
    await page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('v2')).toBeVisible();

    await typeIntoCase(page, 1, ' Et encore une phrase avant la troisième version.');
    await saveDoc(page);
    // Feedback 2026-09-01 — the note lives in the version confirm modal (chevron popover superseded).
    await page.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    const noteForm = page.getByRole('dialog', { name: 'Enregistrer une nouvelle version' });
    await expect(noteForm).toBeVisible();
    await noteForm.getByLabel('NOTE (optionnelle)').fill('Version stable pour relecture');
    await noteForm.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('v3')).toBeVisible();
    await expect(noteForm).not.toBeVisible();

    // The note rides onto the CS-3 AssetVersion — verify it in the Fichiers version-history modal.
    await page.goto(`/projet/${slug}?tab=fichiers`);
    const scenarioCard = page.locator('[data-asset-card]').filter({ hasText: 'scenario-page-1' });
    await expect(scenarioCard).toBeVisible({ timeout: 10_000 });
    await expect(scenarioCard.getByText('v3', { exact: true })).toBeVisible();
    await scenarioCard.getByRole('button', { name: /^Actions pour scenario-page-1/ }).click();
    await page.getByRole('menuitem', { name: /^Historique des versions de scenario-page-1/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Version stable pour relecture')).toBeVisible();
    // v1/v2 have no note ("—" placeholder).
    await expect(dialog.locator('li').filter({ hasText: 'v1' }).getByText('Sans note')).toBeVisible();
  });
});

test.describe('CS-4 Éditeur — highlight-anchored comments (item 5)', () => {
  test('CS4-E5it: selecting text switches the composer to "Commenter la sélection", posts an anchored comment, paints an inline highlight, and "voir dans le texte" jumps to it', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS4 Highlight ${Date.now()}`);
    await addCard(page);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await typeIntoCase(page, 1, 'Rin observe la ville depuis le toit.');
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 }); // materialized → comments enabled

    await selectCaseText(page, 1, 'Rin observe la ville depuis le toit.');

    const sidebar = page.getByRole('complementary', { name: 'Commentaires' });
    // 2B redesign: the composer has no mode heading; its field is relabelled for the selection.
    await expect(sidebar.getByLabel('Commenter la sélection')).toBeVisible({ timeout: 5_000 });
    await expect(sidebar.getByText('« Rin observe la ville depuis le toit. »')).toBeVisible();

    const commentBox = page.getByLabel('Commenter la sélection');
    await commentBox.fill('Préciser : quel toit ?');
    await page.getByRole('button', { name: 'Commenter' }).click();

    const posted = commentItem(page, 'Préciser : quel toit ?');
    await expect(posted).toBeVisible({ timeout: 10_000 });
    await expect(posted.getByText('« Rin observe la ville depuis le toit. »')).toBeVisible();
    const jumpBtn = posted.getByRole('button', { name: 'voir dans le texte' });
    await expect(jumpBtn).toBeVisible();

    // Inline highlight decoration painted in the canvas over the anchored run.
    const highlight = caseBlock(page, 1).locator('.ep-comment-highlight');
    await expect(highlight).toBeVisible({ timeout: 5_000 });
    await expect(highlight).toHaveText('Rin observe la ville depuis le toit.');

    // "voir dans le texte" re-selects the run and returns focus to the canvas without erroring.
    await jumpBtn.click();
    await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.ProseMirror:focus, .ProseMirror-focused')).toHaveCount(1);

    // Case-level (no-selection) comments still work unchanged (range optional): click into the
    // (empty) dialogue field — a plain click collapses any active selection reliably, unlike a
    // keyboard nav key on top of a decoration-driven ProseMirror selection.
    await caseBlock(page, 1).locator('[data-case-dialogue] p').first().click();
    await expect(sidebar.getByLabel('Ajouter un commentaire')).toBeVisible({ timeout: 5_000 });
    await page.getByLabel('Ajouter un commentaire').fill('Commentaire de case, pas de sélection.');
    await page.getByRole('button', { name: 'Commenter' }).click();
    const posted2 = commentItem(page, 'Commentaire de case, pas de sélection.');
    await expect(posted2).toBeVisible({ timeout: 10_000 });
    await expect(posted2.getByText('«', { exact: false })).toHaveCount(0); // no quote block for a case-level comment
  });

  // CS-22 — the anchor is persisted (Yjs relative positions), so it survives a RELOAD. Before CS-22 the
  // comment stored only absolute ProseMirror positions: text typed above it shifted the highlight onto
  // the wrong words as soon as the page was reopened.
  test('CS4-E25 (CS-22): an anchored comment still highlights the SAME words after text is inserted above it and the page is reloaded', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    const slug = await createProject(page, `E2E CS22 Anchor ${Date.now()}`);
    await addCard(page);
    await openEditor(page, 'Page 1');
    await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });

    await typeIntoCase(page, 1, 'Rin observe la ville depuis le toit.');
    await saveDoc(page);
    await expect(page.getByText('v1')).toBeVisible({ timeout: 10_000 });

    // Anchor a comment on the words « Rin observe » (a run inside the line, the ordinary case).
    const ANCHORED = 'Rin observe';
    await selectCaseText(page, 1, ANCHORED);
    await expect(page.getByRole('complementary', { name: 'Commentaires' }).getByText(`« ${ANCHORED} »`)).toBeVisible({ timeout: 5_000 });
    await page.getByLabel('Commenter la sélection').fill('Quel toit exactement ?');
    await page.getByRole('button', { name: 'Commenter' }).click();
    await expect(commentItem(page, 'Quel toit exactement ?')).toBeVisible({ timeout: 10_000 });
    await expect(caseBlock(page, 1).locator('.ep-comment-highlight')).toHaveText(ANCHORED, { timeout: 5_000 });

    // Insert text immediately ABOVE / before the anchored run: every absolute position after it shifts
    // by 24 characters, so the stored anchorFrom/anchorTo alone can no longer find the right words.
    await caseBlock(page, 1).locator('[data-case-description] p').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.type('Le port au petit matin. ', { delay: 20 });
    await saveDoc(page);

    // Reload: the anchor is rebuilt from what was persisted.
    await page.reload();
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 15_000 });
    await expect(commentItem(page, 'Quel toit exactement ?')).toBeVisible({ timeout: 10_000 });
    await expect(caseBlock(page, 1).locator('.ep-comment-highlight')).toHaveText(ANCHORED, { timeout: 10_000 });
    // The quoted snippet is unchanged, so no « · modifié » marker on the sidebar row.
    await expect(commentItem(page, 'Quel toit exactement ?').getByText('modifié', { exact: true })).toHaveCount(0);
  });
});

// Reads the live pagination geometry of CASE `no` from the DOM. The case block IS the bordered A4
// sheet (no frame overlay), so pages are counted by page-break spacers (pages = non-zero spacers + 1),
// and — critically — we verify every editable paragraph sits INSIDE the sheet's border box (content
// must never escape onto the background). `--ep-page-h` is the measured one-page height.
async function paginationGeometry(page: Page, no: number) {
  return page.evaluate((caseNo) => {
    const block = document.querySelector(`[data-case-block][data-case-no="${caseNo}"]`) as HTMLElement | null;
    if (!block) return null;
    const b = block.getBoundingClientRect();
    const spacers = Array.from(block.querySelectorAll('.ep-page-spacer')) as HTMLElement[];
    const pageH = parseFloat(getComputedStyle(block).getPropertyValue('--ep-page-h')) || 0;
    const nonZeroSpacers = spacers.filter((s) => s.getBoundingClientRect().height > 1).length;
    const paras = Array.from(block.querySelectorAll('.ep-case-content p, .ep-case-content li')) as HTMLElement[];
    // Every paragraph must be within the sheet's border box (a small tolerance for sub-pixel rounding).
    const allInside = paras.every((p) => {
      const r = p.getBoundingClientRect();
      return r.left >= b.left - 2 && r.right <= b.right + 2 && r.top >= b.top - 2 && r.bottom <= b.bottom + 2;
    });
    return {
      blockHeight: block.offsetHeight,
      pageH,
      nonZeroSpacers,
      pages: nonZeroSpacers + 1,
      paraCount: paras.length,
      contentInsideSheet: allInside,
    };
  }, no);
}

// Asserts every editable paragraph of CASE `no` is inside the bordered sheet (content on the page).
async function expectContentInsideSheet(page: Page, no = 1) {
  const geo = (await paginationGeometry(page, no))!;
  expect(geo.paraCount).toBeGreaterThan(0);
  expect(geo.contentInsideSheet).toBe(true);
}

// Types `lines` Enter-separated single-line paragraphs into CASE `no`'s description — reliably taller
// than one A4 page and, crucially, MADE OF MANY BLOCKS (so the paginator can break BETWEEN paragraphs;
// a single giant block can't be split, that's the documented limit). Each line is its own block.
async function fillPastOnePage(page: Page, no: number, lines: number) {
  const content = caseBlock(page, no).locator('.ep-case-content').first();
  await content.click({ position: { x: 40, y: 40 } });
  for (let i = 0; i < lines; i++) {
    await page.keyboard.type(`Ligne ${i} de description assez longue pour bien remplir la planche.`);
    await page.keyboard.press('Enter');
  }
}

// Asserts CASE 1 grew onto ≥2 pages (a page-break spacer pushed content past the boundary) and that
// all content is still inside the sheet. Retries the read (pagination measures on rAF after the last
// keystroke settles) so the check is deterministic.
async function expectMultiSheetReflow(page: Page) {
  await expect
    .poll(async () => (await paginationGeometry(page, 1))?.pages ?? 0, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(2);
  const geo = (await paginationGeometry(page, 1))!;
  expect(geo.pageH).toBeGreaterThan(0);
  // Content grew past one page → the sheet is taller than a single A4 page.
  expect(geo.blockHeight).toBeGreaterThan(geo.pageH);
  // A block that would cross the page boundary was pushed down → at least one real page-break spacer.
  expect(geo.nonZeroSpacers).toBeGreaterThanOrEqual(1);
  // The content never escaped the bordered sheet.
  expect(geo.contentInsideSheet).toBe(true);
}

// Studio 2B — the continuous A4-paginated prose is the CHAPTER scenario now (« Scénario du chapitre »);
// a planche is edited as short case cards. The reflow suite therefore runs on the chapter mode.
test.describe('CS-4 Éditeur — A4 content reflow across bordered sheets (item 24, chapter scenario)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS4 A4 ${Date.now()}`);
    await addCard(page);
    await page.close();
  });

  test('CS4-E24: content past one A4 page reflows onto successive bordered sheets; caret stays put on Enter', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    await openChapterScenario(page);
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });

    // Fill past one page — content must reflow onto a 2nd bordered sheet.
    await fillPastOnePage(page, 1, 55);
    await saveDoc(page);
    await expectMultiSheetReflow(page);
    await expectContentInsideSheet(page); // content stays on the page

    // Caret stability: with the doc paginated, press Enter then type a marker — it lands right after
    // the caret (the spacer is a view-only decoration that never touches the doc position).
    const lastPara = caseBlock(page, 1).locator('[data-case-description] p').last();
    await lastPara.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARQUEUR-FIN', { delay: 20 });
    await expect(caseBlock(page, 1).locator('[data-case-description] p').last()).toHaveText('MARQUEUR-FIN');
  });
});

// Reads the caret's viewport-relative Y and the viewport height — used to prove the caret stays
// centered (not drifting to the bottom edge) as the doc grows down. A collapsed selection's bounding
// rect can be zero-sized, so fall back to the paragraph element that holds the caret.
async function caretViewportY(page: Page) {
  return page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let r = sel.getRangeAt(0).getBoundingClientRect();
    if (!r || (r.top === 0 && r.height === 0)) {
      const n = sel.anchorNode;
      const el = n && n.nodeType === 3 ? (n.parentElement as HTMLElement | null) : (n as HTMLElement | null);
      if (!el) return null;
      r = el.getBoundingClientRect();
    }
    return { top: r.top, ih: window.innerHeight };
  });
}

test.describe('CS-4 Éditeur — A4 pagination edge cases (caret + phantom-page fixes)', () => {
  test.describe.configure({ mode: 'serial' });
  let slug = '';
  let card = 0;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS4 Pagination ${Date.now()}`);
    await page.close();
  });

  // Each test gets a fresh blank document (the docs mutate), opened at 1280×900. Studio 2B: the
  // paginated prose is the CHAPTER scenario, so « fresh » = a new chapter (its scenario is created on
  // first open).
  async function openFreshEditor(page: Page) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${slug}`);
    card += 1;
    const res = await page.request.post(`${API}/projects/${encodeURIComponent(slug)}/chapters`, { data: { title: `Pagination ${card}` } });
    expect(res.ok()).toBeTruthy();
    const { number } = (await res.json()) as { number: number };
    await page.goto(`/projet/${slug}?tab=scenario&ch=${number}`);
    await expect(page.getByRole('group', { name: 'Document' })).toBeVisible({ timeout: 10_000 });
    await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });
  }

  test('CS4-E24b: a doc UNDER one page stays a single sheet even with many trailing blank lines — no phantom page 2', async ({ page }) => {
    await openFreshEditor(page);
    const content = caseBlock(page, 1).locator('.ep-case-content').first();
    await content.click({ position: { x: 40, y: 40 } });
    // ~18 real lines is well under one A4 page…
    for (let i = 0; i < 18; i++) {
      await page.keyboard.type(`Ligne ${i} de description, assez longue pour occuper la planche.`);
      await page.keyboard.press('Enter');
    }
    // …then a run of trailing BLANK lines (the classic phantom-page trigger).
    for (let i = 0; i < 15; i++) await page.keyboard.press('Enter');
    await saveDoc(page);

    // Exactly ONE page (no page-break spacer), sheet no taller than one A4, content on the page.
    await expect.poll(async () => (await paginationGeometry(page, 1))?.pages ?? 0, { timeout: 10_000 }).toBe(1);
    const geo = (await paginationGeometry(page, 1))!;
    expect(geo.nonZeroSpacers).toBe(0);
    expect(geo.blockHeight).toBeLessThanOrEqual(geo.pageH + 4);
    expect(geo.contentInsideSheet).toBe(true);
    await page.screenshot({ path: 'e2e/screenshots/cs4-pagination-single-sheet-1280.png', fullPage: true });
  });

  test('CS4-E24c: typing down a long doc keeps the caret centered in the viewport (not stuck at the bottom edge)', async ({ page }) => {
    await openFreshEditor(page);
    await fillPastOnePage(page, 1, 60); // well past one page → plenty of scroll room
    await page.keyboard.type('POSITION-CARET'); // one more keystroke so a scroll-to-selection fires
    await saveDoc(page);

    const y = await caretViewportY(page);
    expect(y).not.toBeNull();
    // Centered means comfortably inside the middle band — NOT near the bottom edge (the pre-fix drift).
    expect(y!.top).toBeGreaterThan(y!.ih * 0.55);
    expect(y!.top).toBeLessThan(y!.ih * 0.95);
    await page.screenshot({ path: 'e2e/screenshots/cs4-pagination-multipage-1280.png', fullPage: true });
  });

  test('CS4-E24d: clicking the page-break gap lands the caret on real content, never in the gap (delete-keeps-caret is covered by CS4-E24f)', async ({ page }) => {
    await openFreshEditor(page);
    await fillPastOnePage(page, 1, 55);
    await saveDoc(page);
    await expectMultiSheetReflow(page);
    // Evidence: a clean sheet with a partly-filled 2nd page below the page-break rule, content inside.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({ path: 'e2e/screenshots/cs4-pagination-partly-filled-page2-1280.png', fullPage: true });

    // Click the page-break gap (the spacer region) — the caret must snap to real text, not the gap.
    const target = await page.evaluate(() => {
      const spacer = Array.from(document.querySelectorAll('[data-case-block][data-case-no="1"] .ep-page-spacer'))
        .map((s) => s.getBoundingClientRect())
        .find((r) => r.height > 1);
      if (!spacer) return null;
      return { x: spacer.left + 60, y: spacer.top + spacer.height / 2 };
    });
    expect(target).not.toBeNull();
    await page.mouse.click(target!.x, target!.y);
    const landed = await page.evaluate(() => {
      const sel = window.getSelection();
      const node = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
      const el = node && node.nodeType === 3 ? (node.parentElement as HTMLElement | null) : (node as HTMLElement | null);
      return { gapcursor: document.querySelectorAll('.ProseMirror-gapcursor').length, inSpacer: !!el?.closest?.('.ep-page-spacer') };
    });
    expect(landed.gapcursor).toBe(0); // no gap cursor (the black horizontal line) anywhere
    expect(landed.inSpacer).toBe(false); // caret is NOT stranded inside the spacer/gap
    // Typing after the gap-click writes onto a real page line, and all content stays on the sheet.
    await page.keyboard.type('X');
    await expect(page.locator('.ProseMirror-focused')).toHaveCount(1);
    await expectContentInsideSheet(page);
  });

  test('CS4-E24e: editing at the bottom of a paginated doc scrolls the view to follow the caret (no manual scroll needed)', async ({ page }) => {
    await openFreshEditor(page);
    await fillPastOnePage(page, 1, 55); // ≥ 2 sheets
    await saveDoc(page);
    await expectMultiSheetReflow(page);

    // Force the viewport to the very top, then edit at the END of the doc: the view must follow the
    // caret back down and keep it centered — the user shouldn't have to scroll/click to find it.
    await page.evaluate(() => window.scrollTo(0, 0));
    const lastPara = caseBlock(page, 1).locator('[data-case-description] p').last();
    await lastPara.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('APPEND');

    const y = await caretViewportY(page);
    expect(y).not.toBeNull();
    expect(y!.top).toBeGreaterThan(y!.ih * 0.55);
    expect(y!.top).toBeLessThan(y!.ih * 0.95); // centered, not off the bottom nor stranded at the top
  });

  test('CS4-E24f: full cycle — fill a page then Enter adds a SECOND page the caret follows to; delete back down collapses to ONE page; content stays on the sheet throughout', async ({ page }) => {
    await openFreshEditor(page);
    const content = caseBlock(page, 1).locator('.ep-case-content').first();
    await content.click({ position: { x: 40, y: 40 } });

    // Type line by line until content overflows onto a SECOND page. The line that tips it over is
    // exactly "Enter at the bottom of a filled page adds a new page". We do NOT reset scroll between
    // lines: the caret-follow is line-change-gated on absolute document Y (EditorClient.scrollCaretIntoView)
    // and deliberately ignores an external scroll (it treats it as a manual scroll not to fight), so a
    // per-line scrollTo(0,0) would defeat the very re-anchoring we mean to observe. Letting the app
    // scroll as it re-anchors each new line IS the view following the caret — which the band check below
    // then proves, since past one page there is real overflow beyond a single viewport.
    let pages = 1;
    for (let i = 0; i < 70 && pages < 2; i++) {
      await page.keyboard.type(`Ligne ${i} pour remplir la planche jusqu'en bas.`);
      pages = (await paginationGeometry(page, 1))?.pages ?? 1;
      if (pages < 2) await page.keyboard.press('Enter');
    }
    expect(pages).toBe(2); // a real second page appeared once content overflowed
    let geo = (await paginationGeometry(page, 1))!;
    expect(geo.contentInsideSheet).toBe(true); // content on the page, not the background
    const yAfter = await caretViewportY(page);
    expect(yAfter).not.toBeNull();
    expect(yAfter!.top).toBeGreaterThan(yAfter!.ih * 0.55);
    expect(yAfter!.top).toBeLessThan(yAfter!.ih * 0.95); // caret followed onto the new page, centered

    // Delete back down: remove content until it fits one page again → the second page collapses away.
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press('Backspace');
      if (i % 4 === 0 && ((await paginationGeometry(page, 1))?.pages ?? 2) === 1) break;
    }
    await expect.poll(async () => (await paginationGeometry(page, 1))?.pages ?? 0, { timeout: 5_000 }).toBe(1);
    geo = (await paginationGeometry(page, 1))!;
    expect(geo.nonZeroSpacers).toBe(0); // page-break gap gone
    expect(geo.contentInsideSheet).toBe(true);
    await expect(page.locator('.ProseMirror-focused')).toHaveCount(1); // caret preserved through the collapse
  });
});

test.describe('CS-4 Éditeur — realtime collaboration (two browser contexts)', () => {
  let pageId = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}`);
    await addCard(page);
    // The planche's editor URL, from the workspace (the kanban ✎ link is gone).
    const href = await editorHref(page, 'Page 1');
    pageId = href!.split('/editeur/')[1];
    await page.close();
  });

  test('CS4-RT: presence, named colored carets, live CRDT merge, typing indicator, live comment', async ({ browser }) => {
    // Two real WS contexts doing a long sequence of joins/edits/assertions — under CI's 2-worker
    // config another spec file's own two-context test can be hammering the SAME single API's WS
    // gateway concurrently. Triple the per-test budget (30s → 90s) so a slow-but-correct settle
    // never blows the overall test timeout on top of each individual wait's own timeout.
    test.slow();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await login(a, OWNER_EMAIL); // "E2E CS12_OWNER"
    await login(b, COLLAB_EMAIL); // "E2E CS12_COLLAB"

    // Staggered joins (not simultaneous `goto`s): avoids the plan's documented pre-materialization
    // double-join race (D-seeding) so the CRDT/caret/typing/comment assertions below get a clean
    // signal independent of the presence-count bug asserted next.
    await a.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(a, 1)).toBeVisible({ timeout: 10_000 });
    await a.waitForTimeout(1000);
    await b.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(b, 1)).toBeVisible({ timeout: 10_000 });
    await a.waitForTimeout(1500);
    await b.waitForTimeout(1500);

    // Root-caused (systematic-debugging): a bare `waitForTimeout` isn't a reliable settle-gate for the
    // WS awareness/room join under a cold `node dist/main.js` start — this real, polling assertion
    // (both sides see "2 en ligne") IS the settle-gate; without it the CRDT-merge check below raced
    // the join and flaked (received "" on B). Confirmed via isolated diagnostic run: A's own typing
    // always worked immediately; only B's *mirror* needed this extra join-settle margin.
    await expect(a.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(b.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });

    // CRDT merge: A types into CASE 1 → the text (and A's named colored caret) appear live in B,
    // with no error UI (conflict is a merge, not a rejection). Asserted BEFORE the presence-count
    // block below so a failure there can't cascade-skip this coverage.
    await typeIntoCase(a, 1, 'Camille : tu savais que je viendrais.');
    await expect(caseBlock(b, 1)).toContainText('Camille : tu savais que je viendrais.', { timeout: 15_000 });
    await expect(b.locator('.collaboration-carets__label', { hasText: 'E2E CS12_OWNER' })).toBeVisible({ timeout: 10_000 });
    // No error UI (conflict is a merge, not a rejection) — scoped to `main` since the app shell
    // carries its own always-present (empty) global toast `role="alert"` region unrelated to CS-4.
    await expect(b.locator('main').getByRole('alert')).toHaveCount(0);

    // Typing indicator: while A is actively typing, B's sidebar shows "{A} écrit…".
    const typingLocator = caseBlock(a, 1).locator('[data-case-dialogue] p').first();
    await typingLocator.click();
    await a.keyboard.type('Encore une réplique en train de s’écrire', { delay: 80 });
    await expect(b.getByText(/écrit…/)).toBeVisible({ timeout: 5_000 });

    // Presence: with two real members joined, BOTH header counts must read EXACTLY "2 en ligne" — no
    // more, no less. This is the self-duplication regression guard: `CollaborationCaret`'s ProseMirror
    // view mount overwrites the app's `{id,name,color,role}` Yjs-awareness "user" field with `{name,color}`
    // only, stripping `id`, so `readPeers()` (EditorClient.tsx) MUST self-exclude on the Yjs clientID, not
    // user.id. If it regressed to id-keyed exclusion each client would re-count itself and read "3 en
    // ligne". (The named presence roster was removed — presence now lives in the header count + the avatar
    // stack; see EditorClient.test.tsx "the En ligne presence roster is intentionally gone".)
    await expect(a.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(b.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(a.getByText('3 en ligne')).toHaveCount(0);
    await expect(b.getByText('3 en ligne')).toHaveCount(0);

    // CS-21 (A4) — nobody saves: A's idle tick compacts on its own and materializes the scenario (v1);
    // B's toolbar picks up the version chip too. B's edit reached A over the CRDT, so A's compaction
    // carries it.
    await a.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /\/pages\/[^/]+\/document/.test(r.url()) && r.ok(),
      { timeout: 25_000 },
    );
    await expect(a.getByText('Enregistré', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(a.getByText('v1')).toBeVisible({ timeout: 10_000 });

    // Comments: A posts a comment → it appears live in B, anchored to the right case, no reload.
    await a.getByLabel('Ajouter un commentaire').fill('Yuki: on garde cette version ?');
    await a.getByRole('button', { name: 'Commenter' }).click();
    await expect(a.getByText('Yuki: on garde cette version ?')).toBeVisible({ timeout: 10_000 });
    const postedInB = commentItem(b, 'Yuki: on garde cette version ?');
    await expect(postedInB).toBeVisible({ timeout: 10_000 });

    await ctxA.close();
    await ctxB.close();
  });

  // R2-8 — CRITICAL, blocking regression: "creating a new version and editing it directly creates a
  // comment attributed to ANOTHER user account linked to the project." Two truly isolated browser
  // contexts (own cookie jar each, per Playwright) — the FE fix (SessionProvider re-fetches /auth/me
  // on focus/visibilitychange) plus the server's authoritative `req.accountId` stamping (B12) must
  // together guarantee: whoever creates a version and comments is attributed to THEMSELVES, never to
  // the other real project member, even right after a version bump in the same live session.
  test('CS4-RT2 (R2-8, CRITICAL): creating a new version then commenting attributes the comment to the ACTING user, never another member', async ({ browser }) => {
    // See CS4-RT's comment — triple the per-test budget for CI 2-worker WS contention.
    test.slow();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await login(a, OWNER_EMAIL); // "E2E CS12_OWNER"
    await login(b, COLLAB_EMAIL); // "E2E CS12_COLLAB"

    await a.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(a, 1)).toBeVisible({ timeout: 10_000 });
    await b.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(b, 1)).toBeVisible({ timeout: 10_000 });
    // Real settle-gate (not a bare sleep — see CS4-RT) so the WS awareness join is actually done
    // before the version/comment flow below.
    await expect(a.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(b.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });

    // B11 (the server-side snapshot dedupe guard) refuses to create a version identical to the head.
    // Self-sufficient regardless of run order/filtering (don't assume the sibling CS4-RT test ran
    // first and already materialized v1 on this shared `pageId` — e.g. `-g CS4-RT2` alone matches
    // only this test, so the page starts blank): materialize with an initial edit, THEN make a
    // SECOND, different edit so the version-bump click snapshots real content, not a no-op.
    await typeIntoCase(a, 1, ' Contenu initial.');
    await saveDoc(a);
    await typeIntoCase(a, 1, ' Avant la nouvelle version.');
    await saveDoc(a);
    // A creates a new version, then edits DIRECTLY (same session, right after the version bump) and
    // comments — the exact repro shape from the original bug report.
    await a.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
    // Feedback 2026-09-01 — the version flow confirms through the base-preview modal.
    await a.getByRole('dialog', { name: 'Enregistrer une nouvelle version' }).getByRole('button', { name: 'Enregistrer' }).click();
    await expect(a.getByText('Nouvelle version enregistrée')).toBeVisible({ timeout: 10_000 });
    await typeIntoCase(a, 1, ' Ajout de A juste après la nouvelle version.');
    await saveDoc(a);
    await caseBlock(a, 1).locator('[data-case-description] p').first().click();
    await a.getByLabel('Ajouter un commentaire').fill('Commentaire posté par A après la nouvelle version.');
    await a.getByRole('button', { name: 'Commenter' }).click();
    const aComment = commentItem(a, 'Commentaire posté par A après la nouvelle version.');
    await expect(aComment).toBeVisible({ timeout: 10_000 });
    // Attribution check IN A's OWN VIEW — must read A, never B.
    await expect(commentAuthor(a, 'Commentaire posté par A après la nouvelle version.')).toHaveText('E2E CS12_OWNER');

    // B, in a fully isolated context/session, also edits directly and comments right after.
    await typeIntoCase(b, 1, ' Ajout de B.');
    await saveDoc(b);
    await b.getByLabel('Ajouter un commentaire').fill('Commentaire posté par B.');
    await b.getByRole('button', { name: 'Commenter' }).click();
    const bComment = commentItem(b, 'Commentaire posté par B.');
    await expect(bComment).toBeVisible({ timeout: 10_000 });
    await expect(commentAuthor(b, 'Commentaire posté par B.')).toHaveText('E2E CS12_COLLAB');

    // Cross-check: A's comment as seen live in B's view is STILL attributed to A (never swapped to B),
    // and vice versa — the WS fan-out must carry the true author, not whichever client rendered it.
    await expect(commentAuthor(b, 'Commentaire posté par A après la nouvelle version.')).toHaveText('E2E CS12_OWNER', { timeout: 10_000 });
    await expect(commentAuthor(a, 'Commentaire posté par B.')).toHaveText('E2E CS12_COLLAB', { timeout: 10_000 });

    await ctxA.close();
    await ctxB.close();
  });
});

test.describe('CS-4 Éditeur — authorization (non-member)', () => {
  // Studio rework: the editor route sits under the project shell, which answers a non-member first.
  test('CS4-E8: a non-member opening a private project\'s editor URL sees "Projet introuvable" (no leak)', async ({ page }) => {
    const ownerPage = await page.context().browser()!.newPage();
    await login(ownerPage, OWNER_EMAIL);
    const slug = await createProject(ownerPage, `E2E CS4 Privé ${Date.now()}`);
    await addCard(ownerPage);
    const href = await editorHref(ownerPage, 'Page 1');
    await ownerPage.close();

    await login(page, STRANGER_EMAIL);
    await page.goto(href!);
    await expect(page.getByText('Projet introuvable')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Ce projet n'existe pas ou vous n'y avez pas accès.")).toBeVisible();
    await expect(page.locator('.ProseMirror')).toHaveCount(0);
  });
});

// ─── CS-15 — comment change-tracking ("· modifié") + author-only delete + live removal ───
// Reuses the seeded two-member `e2e-cs2-multi` project (OWNER author + COLLAB non-author), same
// two-context pattern as CS4-RT. e2e-seed.js resets that project's pages every run → fresh card.
test.describe('CS-4 Éditeur — CS-15 change-tracking & delete (two browser contexts)', () => {
  let pageId = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    await page.goto(`/projet/${MULTI_SLUG}`);
    // MULTI_SLUG is shared with the CS4-RT block above (same project, same e2e-seed reset) — when the
    // full spec file runs, that block already added its own "Page 1" planche, so the title here is
    // "Page N+1", not "Page 1" (a hardcoded 'Page 1' lookup would resolve to the earlier block's
    // planche). The kanban is gone: count the planches from the workspace payload.
    const existing = (await workspace(page, MULTI_SLUG)).pages.filter((p) => /^Page \d+$/.test(p.title)).length;
    const title = await addCard(page, existing + 1);
    const href = await editorHref(page, title);
    pageId = href!.split('/editeur/')[1];
    await page.close();
  });

  // CS15-E1 (AC-1) + CS15-E2 (AC-2): typing INSIDE an anchored range extends the highlight in BOTH
  // clients; typing at the outer boundaries stays outside; the author's sidebar then shows "· modifié".
  test('CS15-E1/E2: inside-edit extends the highlight live (two clients); the sidebar shows "· modifié"', async ({ browser }) => {
    // See CS4-RT's comment — triple the per-test budget for CI 2-worker WS contention.
    test.slow();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await login(a, OWNER_EMAIL);
    await login(b, COLLAB_EMAIL);

    await a.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(a, 1)).toBeVisible({ timeout: 10_000 });
    await b.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(b, 1)).toBeVisible({ timeout: 10_000 });
    // Real settle-gate (see CS4-RT) so the WS awareness join is actually done before editing.
    await expect(a.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(b.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });

    // A types a line, then SAVES EXPLICITLY (r3 — no autosave) to materialize the scenario (comments
    // enabled), then comments the whole line. Bug found in the PRE-EXISTING test (fixed here,
    // test-only): it used to expect 'v1' right after typing, with no save.
    await typeIntoCase(a, 1, 'Le chat dort ici.');
    await saveDoc(a);
    await expect(a.getByText('v1')).toBeVisible({ timeout: 15_000 });
    await expect(caseBlock(b, 1)).toContainText('Le chat dort ici.', { timeout: 15_000 });

    await selectCaseText(a, 1, 'Le chat dort ici.');
    await a.getByLabel('Commenter la sélection').fill('Vérifier ce passage');
    await a.getByRole('button', { name: 'Commenter' }).click();
    await expect(caseBlock(a, 1).locator('.ep-comment-highlight')).toHaveText('Le chat dort ici.', { timeout: 20_000 });
    await expect(caseBlock(b, 1).locator('.ep-comment-highlight')).toHaveText('Le chat dort ici.', { timeout: 20_000 });

    // B types INSIDE the highlighted run → the highlight grows to cover the inserted text in BOTH clients.
    // Place the caret DETERMINISTICALLY strictly inside the range: a pixel-center click on a full-width
    // paragraph with short text lands PAST the text (caret at the line end = the `to` boundary), where an
    // insertion correctly does NOT extend the highlight (see the next case) — that's rendering-dependent
    // and flaked on CI. Home→3×ArrowRight is font/width-independent and lands at offset 3, strictly
    // inside "Le chat dort ici." [from=0, to=17].
    await selectCaseText(b, 1, 'Le chat dort ici.', 3);
    await b.keyboard.type('MIAOU');
    // Cross-client WS propagation under CI 2-worker load — generous margin (this is the exact wait
    // the coordinator's CI failure named as timing out). Assert by CONTENT, not by a single span: a
    // mid-range insertion splits the ProseMirror decoration into 2 adjacent .ep-comment-highlight spans
    // (cosmetically seamless), so match the highlight span that carries MIAOU rather than the whole set.
    await expect(caseBlock(b, 1).locator('.ep-comment-highlight', { hasText: 'MIAOU' })).toBeVisible({ timeout: 20_000 });
    await expect(caseBlock(a, 1).locator('.ep-comment-highlight', { hasText: 'MIAOU' })).toBeVisible({ timeout: 20_000 });

    // Typing at the very START of the range stays OUTSIDE it (from is right-associated) → no highlight
    // span carries AVANT.
    // The caret goes to the line's very start through the DOM selection: on macOS, Home does not move the
    // caret in a contenteditable (measured: it stayed after « MIAOU »), so AVANT landed inside the range.
    await selectCaseText(b, 1, 'Le MIAOU', 0);
    await b.keyboard.type('AVANT');
    await expect(caseBlock(b, 1).locator('.ep-comment-highlight', { hasText: 'AVANT' })).toHaveCount(0, { timeout: 10_000 });

    // CS15-E2 (AC-2): now that the anchored text differs from the stored quote, A's sidebar comment
    // shows the "· modifié" marker + the current text; the original quote line is still present.
    const posted = commentItem(a, 'Vérifier ce passage');
    await expect(posted.getByText('modifié', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(posted.getByText(/maintenant :/)).toBeVisible();
    await expect(posted.getByText('« Le chat dort ici. »')).toBeVisible();

    await ctxA.close();
    await ctxB.close();
  });

  // CS15-E3 (AC-3) + CS15-E4 (AC-4) + CS15-E5 (AC-5): author-only delete, non-author 403, live removal.
  test('CS15-E3/E4/E5: only the author can delete; a forged non-author DELETE is 403; the removal is live + survives refetch', async ({ browser }) => {
    // See CS4-RT's comment — triple the per-test budget for CI 2-worker WS contention.
    test.slow();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await login(a, OWNER_EMAIL);
    await login(b, COLLAB_EMAIL);

    await a.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(a, 1)).toBeVisible({ timeout: 10_000 });
    await b.goto(`/projet/${MULTI_SLUG}/editeur/${pageId}`);
    await expect(caseBlock(b, 1)).toBeVisible({ timeout: 10_000 });
    // Real settle-gate (see CS4-RT) so the WS awareness join is actually done before editing.
    await expect(a.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });
    await expect(b.getByText('2 en ligne')).toBeVisible({ timeout: 45_000 });

    // r3 — no autosave; save explicitly before expecting materialization (bug found in the
    // PRE-EXISTING test, fixed here, test-only).
    await typeIntoCase(a, 1, 'Réplique à supprimer plus tard.');
    await saveDoc(a);
    await expect(a.getByText('v1')).toBeVisible({ timeout: 15_000 });

    // A posts a case-level comment and captures its id from the POST response (for the forged DELETE).
    await a.getByLabel(/Ajouter un commentaire/).fill('Note à supprimer');
    const [postResp] = await Promise.all([
      a.waitForResponse((r) => r.url().includes('/comments') && r.request().method() === 'POST'),
      a.getByRole('button', { name: 'Commenter' }).click(),
    ]);
    const commentId = (await postResp.json()).id as string;

    const inB = commentItem(b, 'Note à supprimer');
    await expect(inB).toBeVisible({ timeout: 15_000 });

    // CS15-E4 (AC-4, client): the non-author sees NO trash affordance on the author's comment.
    await expect(b.getByRole('button', { name: 'Supprimer le commentaire' })).toHaveCount(0);
    // CS15-E4 (AC-4, server): a forged DELETE with the non-author's session returns 403; comment persists.
    const forged = await ctxB.request.delete(`${API}/pages/${pageId}/document/comments/${commentId}`);
    expect(forged.status()).toBe(403);
    await b.reload();
    await expect(commentItem(b, 'Note à supprimer')).toBeVisible({ timeout: 10_000 });
    // The REST-fetched page (comment visible above) renders before B's collab WS socket has finished
    // rejoining the asset room; same convention as the post-goto waits above — give the socket time to
    // reconnect before A's delete fires the live broadcast, or B (still mid-handshake) would miss it.
    await b.waitForTimeout(1500);

    // CS15-E3 (AC-3): the author deletes via the trash + ConfirmDialog → it vanishes optimistically.
    // Scoped to THIS comment — the prior test in this describe block (which shares `pageId`) leaves its
    // own authored comment ("Vérifier ce passage") on the page, so a page-level locator over-matches.
    await commentItem(a, 'Note à supprimer').getByRole('button', { name: 'Supprimer le commentaire' }).click();
    await expect(a.getByText('Supprimer ce commentaire ?')).toBeVisible({ timeout: 5_000 });
    await a.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(a.getByText('Note à supprimer')).toHaveCount(0, { timeout: 10_000 });

    // CS15-E5 (AC-5): the deletion propagates live to B without a reload — the exact class of
    // cross-client WS wait that flakes under CI 2-worker load, generous margin.
    await expect(commentItem(b, 'Note à supprimer')).toHaveCount(0, { timeout: 20_000 });

    // CS15-E3 refetch: reloading A keeps it gone (server-side delete committed).
    await a.reload();
    await expect(caseBlock(a, 1)).toBeVisible({ timeout: 10_000 });
    await expect(a.getByText('Note à supprimer')).toHaveCount(0, { timeout: 10_000 });

    await ctxA.close();
    await ctxB.close();
  });
});

test.describe('CS-4 Éditeur — responsive sweep (375/768/1280)', () => {
  let slug = '';

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    slug = await createProject(page, `E2E CS4 Responsive ${Date.now()}`);
    await addCard(page);
    await page.close();
  });

  for (const { width, label } of [
    { width: 375, label: '375px' },
    { width: 768, label: '768px' },
    { width: 1280, label: '1280px' },
  ]) {
    test(`${label} — editor shell: no horizontal overflow, sidebar adapts`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await login(page, OWNER_EMAIL);
      await page.goto(`/projet/${slug}`);
      await openEditor(page, 'Page 1');
      await expect(page).toHaveURL(new RegExp(`/projet/${slug}/editeur/`), { timeout: 10_000 });
      await expect(caseBlock(page, 1)).toBeVisible({ timeout: 10_000 });

      expect(await noHorizontalOverflow(page)).toBe(true);
      if (width === 375) {
        // The comments sidebar stacks below the canvas, still reachable (the aside is aria-label
        // "Commentaires" — the removed presence roster no longer renders an "En ligne" heading here).
        await expect(page.getByRole('complementary', { name: 'Commentaires' }).getByText('Commentaires', { exact: true })).toBeVisible();
        await page.screenshot({ path: `test-results/cs4-editeur-${width}.png`, fullPage: true });
      }
    });
  }
});
