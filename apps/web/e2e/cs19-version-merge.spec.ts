/**
 * CS-19 « Fusion des versions » — a version saved by a member without « Fusion » is a PROPOSAL (the head
 * does not move) that a Fusion holder integrates or rejects. Real backend + the e2e seed's
 * `e2e-cs19-fusion` fixture (apps/api/prisma/e2e-seed.js): CS12 owner = leader (holds Fusion), CS12
 * collab = member with the default toggles (Écriture + Corrections, no Fusion).
 *
 * Scoped, serial. Not run by the implementer (shared ports): the controller runs it after the merge.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';
import { png } from './fixtures/png';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const COLLAB_EMAIL = 'qa_e2e_cs12_collab@test.com';
const SLUG = 'e2e-cs19-fusion';
const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const IMAGE_FIXTURE = path.join(__dirname, 'fixtures/avatar-50x50.jpg');
const FICHIERS = `/projet/${SLUG}?tab=fichiers`;
const PROPOSED = 'Version proposée : en attente de validation';
const LINK_PROPOSED = 'Fichier proposé pour la planche : en attente de validation';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function importFile(page: Page) {
  await page.getByRole('button', { name: '＋ Importer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
  await dialog.getByLabel('Fichiers à importer').setInputFiles(IMAGE_FIXTURE);
  await dialog.getByRole('button', { name: /^Importer \d+ fichiers?$/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
}

async function openHistory(page: Page) {
  await page.locator('[data-asset-card]').getByRole('button', { name: /Actions pour/ }).click();
  await page.getByRole('menuitem', { name: /Historique des versions/ }).click();
  return page.getByRole('dialog', { name: 'Versions' });
}

async function assetId(page: Page): Promise<string> {
  const res = await page.request.get(`${API}/projects/${SLUG}/assets`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()).items[0].id as string;
}

test.describe.configure({ mode: 'serial' });

test('CS19-E0: the owner imports a file (v1, integrated: the owner holds Fusion)', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  await page.goto(FICHIERS);
  await importFile(page);
  await expect(page.locator('[data-asset-card]').getByText('v1', { exact: true })).toBeVisible();
});

test('CS19-E1: a member without « Fusion » proposes; the head stays and the UI says it waits', async ({ page }) => {
  await login(page, COLLAB_EMAIL);
  await page.goto(FICHIERS);
  await importFile(page); // same filename → v2, PROPOSED
  await expect(page.getByRole('status').filter({ hasText: PROPOSED })).toBeVisible();
  const row = page.locator('[data-asset-card]');
  await expect(row.getByText('v1', { exact: true })).toBeVisible();
  await expect(row.getByText('1 PROPOSITION')).toBeVisible();

  const dialog = await openHistory(page);
  await expect(dialog.getByText('En attente de fusion')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Intégrer la version 2' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /Rendre active/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Retirer la version 2' })).toBeVisible(); // their own proposal
});

test('CS19-E2: forged merge calls by a member without « Fusion » are refused (403)', async ({ page }) => {
  await login(page, COLLAB_EMAIL);
  const id = await assetId(page);
  expect((await page.request.post(`${API}/assets/${id}/versions/2/integrate`)).status()).toBe(403);
  expect((await page.request.post(`${API}/assets/${id}/active-version`, { data: { version: 1 } })).status()).toBe(403);
});

test('CS19-E3: a Fusion holder integrates the proposal; it becomes the head', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  await page.goto(FICHIERS);
  const dialog = await openHistory(page);
  await dialog.getByRole('button', { name: 'Intégrer la version 2' }).click();
  await expect(dialog.getByText('En attente de fusion')).toHaveCount(0);
  await expect(dialog.locator('li', { hasText: 'v2' }).getByText('Version active')).toBeVisible();
  await page.keyboard.press('Escape');
  const row = page.locator('[data-asset-card]');
  await expect(row.getByText('v2', { exact: true })).toBeVisible();
  await expect(row.getByText(/PROPOSITION/)).toHaveCount(0);
});

test('CS19-E4: a Fusion holder rejects a proposal (two-step); an integrated version cannot be rejected', async ({ page, browser }) => {
  const cCtx = await browser.newContext();
  const collab = await cCtx.newPage();
  await login(collab, COLLAB_EMAIL);
  await collab.goto(FICHIERS);
  await importFile(collab); // v3, proposed
  await cCtx.close();

  await login(page, OWNER_EMAIL);
  await page.goto(FICHIERS);
  const dialog = await openHistory(page);
  await dialog.getByRole('button', { name: 'Rejeter la version 3' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Rejeter', exact: true }).click();
  await expect(dialog.getByText('v3', { exact: true })).toHaveCount(0);

  const id = await assetId(page);
  expect((await page.request.post(`${API}/assets/${id}/versions/2/reject`)).status()).toBe(409);
});

test('CS19-E5: the editor says « Proposer », and the saved version waits; toggling « Fusion » changes the next one', async ({ page, browser }) => {
  // Owner: a chapter, a planche, and its scenario v1 (materialized by the first save).
  await login(page, OWNER_EMAIL);
  const chapter = await page.request.post(`${API}/projects/${SLUG}/chapters`, { data: { title: 'CS19' } });
  expect(chapter.ok()).toBeTruthy();
  const created = await page.request.post(`${API}/projects/${SLUG}/pages`, { data: { chapterId: (await chapter.json()).id, title: 'Fusion' } });
  expect(created.ok()).toBeTruthy();
  const pageId = (await created.json()).id as string;
  const draft = {
    ydocState: Buffer.from([0, 0]).toString('base64'), // a valid empty Yjs update
    contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Première version' }] }] },
    html: '<p>Première version</p>',
  };
  expect((await page.request.patch(`${API}/pages/${pageId}/document`, { data: draft })).ok()).toBeTruthy();

  const cCtx = await browser.newContext();
  const collab = await cCtx.newPage();
  await login(collab, COLLAB_EMAIL);
  await collab.goto(`/projet/${SLUG}/editeur/${pageId}`);
  await expect(collab.getByRole('button', { name: 'Enregistrer une nouvelle version' })).toHaveCount(0);
  await collab.getByRole('button', { name: 'Proposer une nouvelle version' }).click();
  await collab.getByRole('dialog', { name: 'Proposer une nouvelle version' }).getByRole('button', { name: 'Proposer' }).click();
  await expect(collab.getByText(PROPOSED)).toBeVisible({ timeout: 10_000 });

  const doc = await (await collab.request.get(`${API}/pages/${pageId}/document`)).json();
  expect(doc.asset.currentVersion).toBe(1); // the head did not move
  const versions = await (await collab.request.get(`${API}/assets/${doc.asset.id}/versions`)).json();
  expect(versions[0]).toMatchObject({ version: 2, status: 'proposee' });

  // The leader grants « Fusion »: the member's next version integrates directly…
  const members = await (await page.request.get(`${API}/projects/${SLUG}/members`)).json();
  const memberId = members.members.find((m: { isOwner: boolean }) => !m.isOwner).id as string;
  expect((await page.request.patch(`${API}/members/${memberId}`, { data: { permissions: ['ecriture', 'corrections', 'fusion'] } })).ok()).toBeTruthy();
  const merged = await collab.request.post(`${API}/pages/${pageId}/document/versions`, { data: { html: '<p>Avec le droit Fusion</p>' } });
  expect(await merged.json()).toMatchObject({ currentVersion: 3 });

  // …and toggling it off again makes the next one a proposal.
  expect((await page.request.patch(`${API}/members/${memberId}`, { data: { permissions: ['ecriture', 'corrections'] } })).ok()).toBeTruthy();
  const proposed = await collab.request.post(`${API}/pages/${pageId}/document/versions`, { data: { html: '<p>Sans le droit Fusion</p>' } });
  expect(await proposed.json()).toMatchObject({ currentVersion: 3, proposedVersion: 4 });
  await cCtx.close();
});

// Owner decision 2026-12-15 (Q2): the « Fusion » toggle on Rôles & droits. Ends with the right revoked again.
test('CS19-E6: a leader grants and revokes « Fusion » per member; leadership is locked; the history says so', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  const group = await (await page.request.get(`${API}/projects/${SLUG}/members`)).json();
  const owner = group.members.find((m: { isOwner: boolean }) => m.isOwner) as { id: string; name: string };
  const collab = group.members.find((m: { isOwner: boolean }) => !m.isOwner) as { id: string; name: string };

  await page.goto(`/projet/${SLUG}/groupe`);
  const card = page.getByRole('region', { name: 'Droit « Fusion »' });
  await expect(card.getByRole('checkbox', { name: `Fusion pour ${owner.name}` })).toBeChecked();
  await expect(card.getByRole('checkbox', { name: `Fusion pour ${owner.name}` })).toBeDisabled();
  const box = card.getByRole('checkbox', { name: `Fusion pour ${collab.name}` });
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(box).toBeChecked();

  await page.goto(`/projet/${SLUG}?tab=groupe`);
  const first = collab.name.trim().split(/\s+/)[0];
  await expect(page.getByText(`a donné le droit « Fusion » à ${first}`)).toBeVisible();

  await page.goto(`/projet/${SLUG}/groupe`);
  await card.getByRole('checkbox', { name: `Fusion pour ${collab.name}` }).uncheck();
  await expect(card.getByRole('checkbox', { name: `Fusion pour ${collab.name}` })).not.toBeChecked();

  // Nobody grants a right to themselves (server-side, not just the locked box).
  expect((await page.request.patch(`${API}/members/${owner.id}`, { data: { permissions: ['ecriture', 'corrections', 'fusion'] } })).status()).toBe(403);
});

// Owner decision 2026-12-15 (Q3, Option A): a NEW file attached to a planche by a member without « Fusion » is a
// proposed link: the planche keeps its file until a Fusion holder integrates it (or rejects it).
test('CS19-E7: a new file for a planche without « Fusion » is a proposed link; integrate and reject it', async ({ page, browser }) => {
  await login(page, OWNER_EMAIL);
  const chapter = await (await page.request.post(`${API}/projects/${SLUG}/chapters`, { data: { title: 'Liens proposés' } })).json();
  const planche = await (await page.request.post(`${API}/projects/${SLUG}/pages`, { data: { chapterId: chapter.id, title: 'Planche du lien' } })).json();
  const FICHIERS_CH = `/projet/${SLUG}?tab=fichiers&ch=${chapter.number}`;
  const onPlanche = async () =>
    ((await (await page.request.get(`${API}/projects/${SLUG}/assets?pageId=${planche.id}`)).json()).items as { filename: string }[]).map((a) => a.filename).sort();
  // A NEW file every time: when the planche already has an encrage, « Remplacer » (checked by default) is unchecked.
  const importEncrage = async (p: Page, name: string, hasCurrent: boolean) => {
    await p.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = p.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByLabel('Fichiers à importer').setInputFiles({ name, mimeType: 'image/png', buffer: png(1400, 1900) });
    if (hasCurrent) await dialog.getByRole('checkbox', { name: /Remplacer la version courante/ }).uncheck();
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  };

  // The leader's encrage is linked at once (Fusion holder, as today).
  await page.goto(FICHIERS_CH);
  await importEncrage(page, 'E7_encrage_lead.png', false);
  expect(await onPlanche()).toEqual(['E7_encrage_lead.png']);

  // The member imports a NEW encrage for the same planche: only proposed, the planche keeps the leader's file.
  const cCtx = await browser.newContext();
  const collab = await cCtx.newPage();
  await login(collab, COLLAB_EMAIL);
  await collab.goto(FICHIERS_CH);
  await importEncrage(collab, 'E7_encrage_collab.png', true);
  await expect(collab.getByRole('status').filter({ hasText: LINK_PROPOSED })).toBeVisible();
  expect(await onPlanche()).toEqual(['E7_encrage_lead.png']);
  const collabRow = collab.locator('[data-asset-card]', { hasText: 'E7_encrage_collab.png' });
  await expect(collabRow.getByText('1 PROPOSITION')).toBeVisible();
  const collabAsset = ((await (await collab.request.get(`${API}/projects/${SLUG}/assets?q=E7_encrage_collab`)).json()).items[0]) as { id: string };
  expect((await collab.request.post(`${API}/assets/${collabAsset.id}/links/${planche.id}/integrate`)).status()).toBe(403);

  // The leader integrates it from the file's history: now the planche uses it too.
  await page.goto(FICHIERS_CH);
  const row = page.locator('[data-asset-card]', { hasText: 'E7_encrage_collab.png' });
  await row.getByRole('button', { name: /Actions pour/ }).click();
  await page.getByRole('menuitem', { name: /Historique des versions/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Versions' });
  await expect(dialog.getByText('Proposé pour Planche du lien')).toBeVisible();
  await expect(dialog.getByText('En attente de fusion')).toBeVisible();
  await dialog.getByRole('button', { name: 'Intégrer le lien vers Planche du lien' }).click();
  await expect(dialog.getByText('Proposé pour Planche du lien')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await onPlanche()).toEqual(['E7_encrage_collab.png', 'E7_encrage_lead.png']);

  // Another proposal, rejected in two steps: the planche is unchanged, the file stays in Fichiers.
  await collab.goto(FICHIERS_CH);
  await importEncrage(collab, 'E7_encrage_rejet.png', true);
  await cCtx.close();
  await page.goto(FICHIERS_CH);
  const rejected = page.locator('[data-asset-card]', { hasText: 'E7_encrage_rejet.png' });
  await rejected.getByRole('button', { name: /Actions pour/ }).click();
  await page.getByRole('menuitem', { name: /Historique des versions/ }).click();
  await page.getByRole('dialog', { name: 'Versions' }).getByRole('button', { name: 'Rejeter le lien vers Planche du lien' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Rejeter', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Versions' }).getByText('Proposé pour Planche du lien')).toHaveCount(0);
  expect(await onPlanche()).toEqual(['E7_encrage_collab.png', 'E7_encrage_lead.png']);
  const left = (await (await page.request.get(`${API}/projects/${SLUG}/assets?q=E7_encrage_rejet`)).json()).items as unknown[];
  expect(left).toHaveLength(1);
});

