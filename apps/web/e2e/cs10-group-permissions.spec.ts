/**
 * CS-10 — Co-author permissions & revenue split "Gérer le groupe" — scoped e2e acceptance suite.
 *
 * Real backend + seeded e2e DB (apps/api/prisma/e2e-seed.js, "CS-10 'Gérer le groupe' fixture"
 * block): CS10_A owns `e2e-cs10-groupe` alone (leader/100 %); CS10_B is an already-accepted
 * Connection of A (so the InviteModal's picker — D5, no `recipient`/`fromWork` prop — finds B in
 * the contacts pool) but starts with NO membership row — this spec drives the real
 * invite → accept → rôle → promote → step down → split → remove flow itself, plus the last-leader,
 * sum-100 and consent invariants (CLAUDE.md « a membership change affects the FUTURE ») and a
 * direct-API authz probe (a forged request cannot bypass server checks).
 * Studio redesign: the flow runs on 5B « Qui fait quoi » (?tab=groupe) and 5D « Ce que chacun
 * peut » (/groupe); the per-member permission switches became the « Rôle ▾ » menu.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only, not the full e2e suite.
 * Hermeticity traps: a stale API on :3001 429s everything (kill it + flush `rl:*`); Postgres on :5433.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const A_EMAIL = 'qa_e2e_cs10_a@test.com';
const B_EMAIL = 'qa_e2e_cs10_b@test.com';
const C_EMAIL = 'qa_e2e_cs10_c@test.com';
const SLUG = 'e2e-cs10-groupe';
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

// Studio redesign: 5B « Qui fait quoi » is the Groupe tab, 5D « Ce que chacun peut » is /groupe.
const TAB = `/projet/${SLUG}?tab=groupe`;
const RIGHTS = `/projet/${SLUG}/groupe`;

/** A member row of the 5B table (the name is the row's <b>). */
function memberRow(page: Page, name: string) {
  return page.locator('.ep-groupe-row').filter({ has: page.locator('b', { hasText: name }) });
}

/** Open « Rôle ▾ » on a member row and pick an entry of the menu. */
async function pickRole(page: Page, name: string, entry: RegExp | string) {
  await page.getByRole('button', { name: `Rôle de ${name}` }).click();
  await page.getByRole('menu', { name: `Rôle de ${name}` }).getByRole('menuitem', { name: entry }).click();
}

/** Open « ⋯ » on a member row and pick an entry. */
async function pickMore(page: Page, name: string, entry: string) {
  await page.getByRole('button', { name: `Plus d’actions pour ${name}` }).click();
  await page.getByRole('menuitem', { name: entry }).click();
}

/** A chapter + a planche, created through the API as A (the board UI is not this spec's subject). */
async function createScenarioPage(page: Page): Promise<string> {
  const req = page.context().request;
  const chapter = await req.post(`${API}/projects/${SLUG}/chapters`, { data: { title: 'CS10' } });
  expect(chapter.ok()).toBeTruthy();
  const created = await req.post(`${API}/projects/${SLUG}/pages`, { data: { chapterId: (await chapter.json()).id } });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).id as string;
}

test.describe('CS-10 Gérer le groupe — e2e-cs10-groupe (A owner/leader, B invitee)', () => {
  test.describe.configure({ mode: 'serial' });

  /** The planche CS10-E6 creates — CS10-E17 replays the direct-API write bypass against it. */
  let scenarioPageId = '';

  test('CS10-E0: logged out, the Groupe pages redirect to sign-in', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: undefined });
    const page = await ctx.newPage();
    await page.goto(RIGHTS);
    // The Studio layout owns the redirect (next = the project).
    await expect(page).toHaveURL(new RegExp(`/connexion\\?next=(%2F|/)projet(%2F|/)${SLUG}`), { timeout: 10_000 });
    await ctx.close();
  });

  test('CS10-E1: A alone — 5B replica header, empty-state hint, own row tagged, nothing to remove', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await expect(page.getByRole('heading', { name: 'Qui fait quoi' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Groupe E2E CS10 · Groupe')).toBeVisible();
    await expect(page.getByText("Personne d'autre dans le groupe pour l'instant.", { exact: false })).toBeVisible();
    const me = memberRow(page, 'E2E CS10_A');
    await expect(me.getByText('TOI', { exact: true })).toBeVisible();
    await expect(me.getByText('FONDATION', { exact: true })).toBeVisible();
    for (const label of ['Membre', 'Rôle', 'Peut', 'Planches', 'Vu', 'Action']) {
      await expect(page.locator('.ep-groupe-thead').getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByText('Partage des revenus', { exact: true })).toBeVisible();
    await expect(page.getByText('Activité du groupe', { exact: true })).toBeVisible();
    // The owner is never removable; « Lecture seule » is locked on a leader.
    await page.getByRole('button', { name: 'Rôle de E2E CS10_A' }).click();
    await expect(page.getByRole('menuitem', { name: 'Retirer du projet' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: /Lecture seule/ })).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');

    // 5D — the rights matrix, columns in the redesign's order.
    await page.getByRole('link', { name: 'Rôles & droits ›' }).click();
    await expect(page).toHaveURL(new RegExp(`${RIGHTS}$`));
    await expect(page.getByRole('heading', { name: 'Ce que chacun peut' })).toBeVisible();
    const matrix = page.getByRole('table', { name: 'Droits par rôle' });
    for (const label of ['Droit', 'Fondation', 'Scénario', 'Dessin', 'Lettrage', 'Lecture seule']) {
      await expect(matrix.getByRole('columnheader', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('region', { name: 'Partage des revenus' }).getByText('Réparti')).toBeVisible();
  });

  test('CS10-E2: A invites B via « ＋ Inviter » (MC-3 picker modal, D5) → sent, B listed under Invitées', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await page.getByRole('button', { name: '＋ Inviter' }).click();
    await expect(page.getByRole('dialog', { name: 'Proposer une collab' })).toBeVisible();

    // 2026-07-26: the Contacts dropdown was retired — the reachable-user search IS the recipient
    // field now, listing contacts idle and turning a pick into a chip (same flow as MC3-D1).
    const dialog = page.getByRole('dialog', { name: 'Proposer une collab' });
    await dialog.getByRole('option', { name: /E2E CS10_B/ }).click();
    await expect(
      dialog.getByRole('list', { name: 'Personnes sélectionnées' }).getByText('E2E CS10_B'),
    ).toBeVisible();
    await page.getByRole('button', { name: "Envoyer l'invitation" }).click();
    await expect(page.getByText('Envoyée')).toBeVisible({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Fermer', exact: true }).and(page.locator('.ep-btn-primary')).click();

    // The modal close refetches — B shows as a display-only invitee row with the craft they join with.
    await expect(page.getByText('Invitées 1')).toBeVisible({ timeout: 8_000 });
    const b = memberRow(page, 'E2E CS10_B');
    await expect(b.getByText('Dessin', { exact: true })).toBeVisible();
    await expect(b.getByText(/^invitation /)).toBeVisible();
    await expect(page.getByText('a invité', { exact: false }).first()).toBeVisible(); // « Activité du groupe »
  });

  test('CS10-E3: B accepts the invite from /invitations (MC-3, real membership grant)', async ({ page }) => {
    await login(page, B_EMAIL);
    await page.goto('/invitations');
    await page.getByRole('button', { name: 'Accepter' }).click();
    await expect(page.getByText('Acceptée', { exact: true })).toBeVisible({ timeout: 8_000 });
  });

  test('CS10-E4: A sees B as an active member (defaults: Dessin, 0 %, écriture + corrections)', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await expect(page.getByText('Actifs 2 membres')).toBeVisible({ timeout: 8_000 });
    const b = memberRow(page, 'E2E CS10_B');
    await expect(b.getByText('Dessin', { exact: true })).toBeVisible();
    await expect(b.getByText('Écrire, déposer, corriger, valider', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Rôle de E2E CS10_B' }).click();
    await expect(page.getByRole('menuitem', { name: /Dessin/ })).toContainText('actuel');
    await expect(page.getByRole('menuitem', { name: /Part des revenus/ })).toContainText('0 %');
    await page.keyboard.press('Escape');
  });

  test('CS10-E5: A switches B to « Lecture seule » (PATCH /members/:id) — persisted', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await pickRole(page, 'E2E CS10_B', /Lecture seule/);
    await expect(memberRow(page, 'E2E CS10_B').getByText('Lecture seule', { exact: true })).toBeVisible({ timeout: 8_000 });
    await page.reload();
    await expect(memberRow(page, 'E2E CS10_B').getByText('Lecture seule', { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(memberRow(page, 'E2E CS10_B').getByText('Lire, relancer')).toBeVisible();
  });

  test("CS10-E6: in « Lecture seule », B's editor is read-only (Lecture seule banner, CS-4 seam wired)", async ({ page, browser }) => {
    await login(page, A_EMAIL);
    const pageId = await createScenarioPage(page);
    scenarioPageId = pageId;

    const bCtx = await browser.newContext();
    const bPage = await bCtx.newPage();
    await login(bPage, B_EMAIL);
    await bPage.goto(`/projet/${SLUG}/editeur/${pageId}`);
    await expect(bPage.getByText('Lecture seule')).toBeVisible({ timeout: 10_000 });
    // CS-21 — the « Enregistrer » button is gone for everyone; what must hold is that nothing invites
    // a write (the direct-API probe in CS10-E17 proves the server side).
    await expect(bPage.getByRole('button', { name: 'Enregistrer', exact: true })).toHaveCount(0);
    await bCtx.close();
  });

  // ── Round 3 · B-2 (reviewer, blocking, HIGH) ──────────────────────────────────────────────────
  // The permission was once enforced on the WS relay only; the editor's REST persistence routes were
  // member-gated but not permission-gated. This replays that reproduction, inverted, plus a positive
  // control — now driven by the 5B « Rôle » menu (Lecture seule ⇄ Dessin) instead of the old switches.
  test('CS10-E17: direct-API write probe — read-only B gets 403 on both editor write routes; as Dessin they succeed', async ({ page, browser }) => {
    expect(scenarioPageId).not.toBe('');
    const draft = {
      // A VALID (empty) Yjs update — `Y.encodeStateAsUpdate(new Y.Doc())` is the two bytes [0,0].
      ydocState: Buffer.from([0, 0]).toString('base64'),
      contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'forgé' }] }] },
      html: '<p>écriture forcée par appel direct</p>',
    };

    const bCtx = await browser.newContext();
    const bPage = await bCtx.newPage();
    await login(bPage, B_EMAIL);
    const b = bCtx.request;

    // « Lecture seule » (set in CS10-E5) → both write routes must refuse.
    const blockedSave = await b.patch(`${API}/pages/${scenarioPageId}/document`, { data: draft });
    expect(blockedSave.status()).toBe(403);
    expect((await blockedSave.json()).message).toContain('Écriture');
    const blockedSnapshot = await b.post(`${API}/pages/${scenarioPageId}/document/versions`, { data: { html: draft.html } });
    expect(blockedSnapshot.status()).toBe(403);

    // Reading stays open to any member — the role governs writing, not seeing.
    expect((await b.get(`${API}/pages/${scenarioPageId}/document`)).status()).toBe(200);

    // Positive control: A gives B « Dessin » back — the craft pick restores écriture + corrections.
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await pickRole(page, 'E2E CS10_B', /Dessin/);
    await expect(memberRow(page, 'E2E CS10_B').getByText('Dessin', { exact: true })).toBeVisible({ timeout: 8_000 });

    expect((await b.patch(`${API}/pages/${scenarioPageId}/document`, { data: draft })).status()).toBe(200);
    expect((await b.post(`${API}/pages/${scenarioPageId}/document/versions`, { data: { html: draft.html } })).status()).toBe(201);

    // Back to « Lecture seule » (CS10-E8 asserts it survives B stepping down from co-leadership).
    await pickRole(page, 'E2E CS10_B', /Lecture seule/);
    await expect(memberRow(page, 'E2E CS10_B').getByText('Lecture seule', { exact: true })).toBeVisible({ timeout: 8_000 });

    // The server gate follows the role back down (not just the UI).
    expect((await b.patch(`${API}/pages/${scenarioPageId}/document`, { data: draft })).status()).toBe(403);

    // F16-R3: now that the asset exists the "nouvelle version" split button renders — disabled too.
    await bPage.goto(`/projet/${SLUG}/editeur/${scenarioPageId}`);
    await expect(bPage.getByText('Lecture seule')).toBeVisible({ timeout: 10_000 });
    await expect(bPage.getByRole('button', { name: 'Enregistrer une nouvelle version' })).toBeDisabled();
    await bCtx.close();
  });

  test('CS10-E7: A names B co-responsable (⋯ menu) → B holds every right', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await pickMore(page, 'E2E CS10_B', 'Nommer co-responsable');
    const b = memberRow(page, 'E2E CS10_B');
    await expect(b.getByText('＋ co-responsable')).toBeVisible({ timeout: 8_000 });
    await expect(b.getByText('Tout, y compris gérer le groupe')).toBeVisible();
  });

  // ── Round 2 · B-1 (reviewer, blocking) ────────────────────────────────────────────────────────
  // `POST /invitations` used to gate on `ownerId === sender`, so the CO-LEADER role CS-10 itself
  // introduces was 403'd on the one action the Groupe page offers them. Runs here, between E7
  // (B promoted) and E8 (B steps down), because it needs B to actually hold co-leadership.
  test('CS10-E15: a CO-LEADER can invite from the Groupe tab — project preselected, invite sent', async ({ page }) => {
    await login(page, B_EMAIL);
    await page.goto(TAB);
    await page.getByRole('button', { name: '＋ Inviter' }).click();
    await expect(page.getByRole('dialog', { name: 'Proposer une collab' })).toBeVisible();

    // F15-R2: `/projects/mine` is owner-scoped, so without the fix the picker was blank for B.
    const projectRow = page.getByRole('radio', { name: /E2E CS10 · Groupe/ });
    await expect(projectRow).toBeVisible({ timeout: 8_000 });
    await expect(projectRow).toHaveAttribute('aria-checked', 'true');

    await page.getByRole('dialog', { name: 'Proposer une collab' }).getByRole('option', { name: /E2E CS10_C/ }).click();
    await page.getByRole('button', { name: "Envoyer l'invitation" }).click();
    await expect(page.getByText('Envoyée')).toBeVisible({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Fermer', exact: true }).and(page.locator('.ep-btn-primary')).click();
    await expect(memberRow(page, 'E2E CS10_C')).toBeVisible({ timeout: 8_000 });

    // Direct-API probe: the co-leader gate is server-side, not just an unblocked button.
    const projectId = await getProjectId(page.context().request, SLUG);
    const cId = await getAccountId(page.context().request, C_EMAIL);
    const asColeader = await page.context().request.post(`${API}/invitations`, {
      data: { kind: 'direct', toUsers: [cId], projectId },
    });
    // 201 with a per-recipient result (a second send to the same person is a `duplicate`, not a 403).
    expect(asColeader.status()).toBe(201);
    expect((await asColeader.json()).results[0].status).not.toBe(undefined);
  });

  // CLAUDE.md « nothing consequential is unilateral »: a co-leader is demoted only with their consent.
  test('CS10-E8: A only PROPOSES to demote co-leader B (never unilateral); B approves — « Lecture seule » survives', async ({ page, browser }) => {
    await login(page, A_EMAIL);
    // Removing a co-leader is offered as a proposal only, never a direct « Retirer du projet ».
    await page.goto(TAB);
    await page.getByRole('button', { name: 'Rôle de E2E CS10_B' }).click();
    await expect(page.getByRole('menuitem', { name: 'Retirer du projet' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Proposer de retirer du projet' })).toBeVisible();
    await page.keyboard.press('Escape');

    // A is the only other leader: the demotion waits for B (CLAUDE.md « nothing consequential is unilateral »).
    await pickMore(page, 'E2E CS10_B', 'Proposer de passer en membre');
    const pending = page.getByRole('region', { name: 'Modification en attente' });
    await expect(pending).toContainText('propose de passer E2E CS10_B en membre', { timeout: 8_000 });
    await expect(pending.getByRole('button', { name: 'Approuver' })).toHaveCount(0); // the proposer is not asked
    await expect(memberRow(page, 'E2E CS10_B').getByText('＋ co-responsable')).toBeVisible();

    const bCtx = await browser.newContext();
    const bPage = await bCtx.newPage();
    await login(bPage, B_EMAIL);
    await bPage.goto(TAB);
    await bPage.getByRole('region', { name: 'Modification en attente' }).getByRole('button', { name: 'Approuver' }).click();
    await expect(memberRow(bPage, 'E2E CS10_B').getByText('Lecture seule', { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(bPage.getByRole('region', { name: 'Modification en attente' })).toHaveCount(0);
    await bCtx.close();

    // B-1's other half: a PLAIN member is refused the project invite, server-side.
    const projectId = await getProjectId(page.context().request, SLUG);
    const mCtx = await browser.newContext();
    const bLogin = await mCtx.request.post(`${API}/auth/login`, { data: { email: B_EMAIL, password: PASSWORD } });
    expect(bLogin.ok()).toBeTruthy();
    const asMember = await mCtx.request.post(`${API}/invitations`, {
      data: { kind: 'direct', toUsers: ['whoever'], projectId },
    });
    expect(asMember.status()).toBe(403);
    expect((await asMember.json()).message).toBe('Ce projet ne vous appartient pas.');
    await mCtx.close();
  });

  test('CS10-E16: the « Rôle ▾ » control sits in the Action column (1280) and is ≥44px (375)', async ({ page }) => {
    await login(page, A_EMAIL);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(TAB);
    const header = page.locator('.ep-groupe-thead > span').last();
    const btn = page.getByRole('button', { name: 'Rôle de E2E CS10_B' });
    await expect(btn).toBeVisible({ timeout: 8_000 });
    const hBox = (await header.boundingBox())!;
    const bBox = (await btn.boundingBox())!;
    const center = bBox.x + bBox.width / 2;
    expect(center).toBeGreaterThanOrEqual(hBox.x);
    expect(center).toBeLessThanOrEqual(hBox.x + hBox.width);

    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(TAB);
    const mobileBtn = page.getByRole('button', { name: 'Rôle de E2E CS10_B' });
    await expect(mobileBtn).toBeVisible({ timeout: 8_000 });
    const mBox = (await mobileBtn.boundingBox())!;
    expect(mBox.width).toBeGreaterThanOrEqual(44);
    expect(mBox.height).toBeGreaterThanOrEqual(44);
    expect(await noHorizontalOverflow(page)).toBe(true);
  });

  test('CS10-E9: last-leader protection — A (sole leader) cannot step down', async ({ page }) => {
    await login(page, A_EMAIL);
    // The owner's row offers no « Quitter la direction du groupe »; the server refuses it anyway.
    await page.goto(TAB);
    await page.getByRole('button', { name: 'Plus d’actions pour E2E CS10_A' }).click();
    await expect(page.getByRole('menuitem', { name: 'Quitter la direction du groupe' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const aMemberId = await getSelfMemberId(page.context().request, SLUG);
    const res = await page.context().request.patch(`${API}/members/${aMemberId}`, { data: { groupRole: 'member' } });
    expect(res.status()).toBe(400);
    expect((await res.json()).message).toBe('Le groupe doit garder au moins une personne responsable.');
  });

  test('CS10-E10: B (plain member) sees the group read-only — no controls, own row tagged TOI', async ({ page }) => {
    await login(page, B_EMAIL);
    await page.goto(TAB);
    await expect(memberRow(page, 'E2E CS10_B').getByText('TOI', { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(page.getByRole('button', { name: /^Rôle de/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '＋ Inviter' })).toHaveCount(0);
    await page.goto(RIGHTS);
    await expect(page.getByRole('heading', { name: 'Ce que chacun peut' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Modifier/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toHaveCount(0);
    await expect(page.getByRole('spinbutton')).toHaveCount(0);
  });

  test('CS10-E11: revenue split — sum ≠ 100 blocks Enregistrer; sum = 100 saves and persists; no taking from another', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(RIGHTS);
    await page.getByRole('button', { name: 'Modifier votre part' }).click();

    const aInput = page.getByLabel('Votre part exacte');
    const bInput = page.getByLabel('Part exacte de E2E CS10_B');
    await aInput.fill('60');
    await bInput.fill('20');
    await expect(page.getByText('Le total des parts doit faire 100 %.')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();

    await bInput.fill('40');
    await expect(page.getByText('Le total des parts doit faire 100 %.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Réparti')).toBeVisible({ timeout: 8_000 });

    await page.reload();
    const parts = page.getByRole('region', { name: 'Partage des revenus' });
    await expect(parts.locator('.ep-parts-row').filter({ hasText: 'E2E CS10_A' }).getByText('60 %')).toBeVisible({ timeout: 8_000 });
    await expect(parts.locator('.ep-parts-row').filter({ hasText: 'E2E CS10_B' }).getByText('40 %')).toBeVisible();

    // Consent (CS-10): taking from B is a PROPOSAL that waits for B; the split in force does not move.
    await page.getByRole('button', { name: 'Modifier votre part' }).click();
    await page.getByLabel('Votre part exacte').fill('70');
    await page.getByLabel('Part exacte de E2E CS10_B').fill('30');
    await expect(page.getByText('Réduire la part de E2E CS10_B demande son accord : la modification attendra sa réponse.')).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Proposition envoyée : elle s’appliquera quand les personnes concernées l’auront acceptée.')).toBeVisible({ timeout: 8_000 });
    const pending = page.getByRole('region', { name: 'Modification en attente' });
    await expect(pending.getByText('E2E CS10_B')).toBeVisible();
    await expect(pending.getByRole('button', { name: 'Approuver' })).toHaveCount(0);
    const parts60 = page.getByRole('region', { name: 'Partage des revenus' }).locator('.ep-parts-row').filter({ hasText: 'E2E CS10_A' });
    await expect(parts60.getByText('60 %')).toBeVisible();
    // A second proposal waits for this one (server-side too).
    const aId = await getSelfMemberId(page.context().request, SLUG);
    const bId = await getMemberId(page.context().request, SLUG, 'E2E CS10_B');
    const again = await page.context().request.patch(`${API}/projects/${SLUG}/revenue-split`, {
      data: { shares: [{ memberId: aId, pct: 80 }, { memberId: bId, pct: 20 }] },
    });
    expect(again.status()).toBe(409);

    // B refuses from their own session: closed, the split in force stays 60 / 40, the history keeps it.
    const bCtx = await page.context().browser()!.newContext();
    const bPage = await bCtx.newPage();
    await login(bPage, B_EMAIL);
    await bPage.goto(RIGHTS);
    await bPage.getByRole('region', { name: 'Modification en attente' }).getByRole('button', { name: 'Refuser' }).click();
    await expect(bPage.getByRole('region', { name: 'Modification en attente' })).toHaveCount(0, { timeout: 8_000 });
    await bCtx.close();
    await page.reload();
    await expect(parts60.getByText('60 %')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByRole('region', { name: 'Historique des parts' })).toContainText('refusée par');
  });

  test('CS10-E12: remove B (danger confirm) → B disappears, their 40 % returns to A', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(TAB);
    await pickRole(page, 'E2E CS10_B', 'Retirer du projet');

    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('Retirer E2E CS10_B du projet ?')).toBeVisible();
    await expect(dialog.getByText(/Sa part de 40 % revient à la fondation/)).toBeVisible();
    const confirmBtn = dialog.getByRole('button', { name: 'Retirer' });
    await expect(confirmBtn).toHaveClass(/ep-btn-danger/);
    await confirmBtn.click();

    await expect(memberRow(page, 'E2E CS10_B')).toHaveCount(0, { timeout: 8_000 });
    await expect(page.getByText('Actifs 1 membre', { exact: true })).toBeVisible();
    await page.goto(RIGHTS);
    await expect(
      page.getByRole('region', { name: 'Partage des revenus' }).locator('.ep-parts-row').filter({ hasText: 'E2E CS10_A' }).getByText('100 %'),
    ).toBeVisible({ timeout: 8_000 });

    // B lost access — the Studio shell answers « Projet introuvable », never the workspace.
    const bCtx = await page.context().browser()!.newContext();
    const bPage = await bCtx.newPage();
    await login(bPage, B_EMAIL);
    await bPage.goto(RIGHTS);
    await expect(bPage.getByText('Projet introuvable', { exact: true })).toBeVisible({ timeout: 8_000 });
    await bCtx.close();
  });

  test('CS10-E13: direct-API authz probe — forged requests are rejected server-side, not just hidden client-side', async ({ page }) => {
    await login(page, A_EMAIL);
    const ctx = page.context();

    // Unknown member id → 404.
    const unknown = await ctx.request.patch(`${API}/members/does-not-exist`, { data: { groupRole: 'leader' } });
    expect(unknown.status()).toBe(404);

    // Sum ≠ 100 rejected even when sent straight to the API (A is now the sole/only member: 100 %).
    const badSplit = await ctx.request.patch(`${API}/projects/${SLUG}/revenue-split`, {
      data: { shares: [{ memberId: (await getSelfMemberId(ctx.request, SLUG)), pct: 50 }] },
    });
    expect(badSplit.status()).toBe(400);
    expect((await badSplit.json()).message).toContain('100');

    // An unknown craft is a French 400 (never trusts the client).
    const badCraft = await ctx.request.patch(`${API}/members/${await getSelfMemberId(ctx.request, SLUG)}`, {
      data: { creatorRole: 'coloriste' },
    });
    expect(badCraft.status()).toBe(400);

    // A non-member is rejected on GET (private → 404, never leaking existence) and on mutations.
    const strangerCtx = await page.context().browser()!.newContext();
    const stranger = strangerCtx.request;
    const strangerLogin = await stranger.post(`${API}/auth/login`, {
      data: { email: 'qa_e2e_utilisateur@test.com', password: PASSWORD },
    });
    expect(strangerLogin.ok()).toBeTruthy();
    const strangerGet = await stranger.get(`${API}/projects/${SLUG}/members`);
    expect(strangerGet.status()).toBe(404);
    const strangerSplit = await stranger.patch(`${API}/projects/${SLUG}/revenue-split`, {
      data: { shares: [{ memberId: 'whatever', pct: 100 }] },
    });
    expect([403, 404]).toContain(strangerSplit.status());
    await strangerCtx.close();
  });

  test('CS10-E14: responsive — 5B and 5D at 375 / 768 / 1280, no horizontal overflow, stacked mobile rows', async ({ page }) => {
    await login(page, A_EMAIL);
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(TAB);
      await expect(page.getByRole('heading', { name: 'Qui fait quoi' })).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.goto(RIGHTS);
      await expect(page.getByRole('heading', { name: 'Ce que chacun peut' })).toBeVisible({ timeout: 10_000 });
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
    // Mobile: the 6-column table head is hidden, member rows stack as cards.
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(TAB);
    await expect(page.locator('.ep-groupe-thead')).toBeHidden();
  });
});

/** Read the caller's own WorkCreator id from the group payload — used to build a valid-shape,
 *  invalid-VALUE split request for the direct-API sum-100 probe (CS10-E13). */
async function getSelfMemberId(ctx: import('@playwright/test').APIRequestContext, slug: string): Promise<string> {
  const res = await ctx.get(`${API}/projects/${slug}/members`);
  const body = await res.json();
  return body.viewer.memberId as string;
}

/** A member's WorkCreator id by display name — the {id} of PATCH/DELETE /members/{id}. */
async function getMemberId(ctx: import('@playwright/test').APIRequestContext, slug: string, name: string): Promise<string> {
  const res = await ctx.get(`${API}/projects/${slug}/members`);
  const body = await res.json();
  return (body.members as { id: string; name: string }[]).find((m) => m.name === name)!.id;
}

/** The Project id behind a slug — `POST /invitations` takes an id, not a slug (deviation D5). */
async function getProjectId(ctx: import('@playwright/test').APIRequestContext, slug: string): Promise<string> {
  const res = await ctx.get(`${API}/projects/${slug}/members`);
  return (await res.json()).projectId as string;
}

/** Resolve a fixture account id by display name through the caller's own contacts list. */
async function getAccountId(ctx: import('@playwright/test').APIRequestContext, email: string): Promise<string> {
  const key = email.replace('qa_e2e_', '').replace('@test.com', '').toUpperCase(); // cs10_c → CS10_C
  const res = await ctx.get(`${API}/contacts`);
  const body = await res.json();
  const hit = (body.items as { userId: string; name: string }[]).find((i) => i.name === `E2E ${key}`);
  if (!hit) throw new Error(`No contact named "E2E ${key}" for this session`);
  return hit.userId;
}
