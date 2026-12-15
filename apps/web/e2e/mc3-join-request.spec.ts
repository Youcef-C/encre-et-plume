/**
 * MC-3 Mode B « Rejoindre ce projet » — a person asks to join a work's team; every leader decides (CS-10).
 *
 * Real backend + seeded e2e DB (apps/api/prisma/e2e-seed.js, « MC-3 Mode B » block): « E2E MC3 Rejoindre »
 * (/oeuvre/e2e-mc3-rejoindre) is published, its project takes join requests (CS-2 « Demandes de
 * collaboration » on), MC3J_LEAD owns and leads it, MC3J_CO is co-leader, MC3J_ASKER is outside the team. The
 * seed resets the request and the asker's membership every run.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only, not the full e2e suite.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const LEAD = 'qa_e2e_mc3j_lead@test.com';
const CO = 'qa_e2e_mc3j_co@test.com';
const ASKER = 'qa_e2e_mc3j_asker@test.com';
const SLUG = 'e2e-mc3-rejoindre';
const TITLE = 'E2E MC3 Rejoindre';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

/** The received join request card on /invitations. */
function requestCard(page: Page) {
  return page.locator('.ep-inv-card').filter({ hasText: `demande à rejoindre « ${TITLE} »` });
}

test.describe('MC-3 Mode B — join a project, decided by every leader', () => {
  test.describe.configure({ mode: 'serial' });

  test('MC3J-E1: from the work page, « Rejoindre ce projet » sends one request to the whole team', async ({ page }) => {
    await login(page, ASKER);
    await page.goto(`/oeuvre/${SLUG}`);
    await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: "Plus d'actions sur l'œuvre" }).click();
    await page.getByRole('menuitem', { name: 'Proposer une collab' }).click();
    const dialog = page.getByRole('dialog', { name: 'Proposer une collab' });

    await dialog.getByRole('radio', { name: new RegExp(`Rejoindre ce projet « ${TITLE} »`) }).click();
    await expect(dialog.getByText(`Toute l’équipe de « ${TITLE} »`)).toBeVisible();
    await expect(dialog.getByText('CHOISIR UN PROJET')).toHaveCount(0); // Mode A only
    await dialog.getByLabel('MESSAGE').fill('Je fais du lettrage et des décors, votre série me parle.');
    await dialog.getByRole('button', { name: 'Envoyer la demande' }).click();
    await expect(dialog.getByRole('status')).toContainText(`Demande envoyée à l’équipe de « ${TITLE} »`, { timeout: 8_000 });

    // One pending request per person and project: the server refuses a second one.
    const again = await page.context().request.post(`${API}/invitations`, { data: { kind: 'join', workId: await workId(page) } });
    expect(again.status()).toBe(409);
  });

  test('MC3J-E1b: responsive — at 375 px the pending request fits, and Accepter / Refuser are ≥44 px tap targets', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page, LEAD);
    await page.goto('/invitations');
    const card = requestCard(page);
    await expect(card).toBeVisible({ timeout: 10_000 });
    for (const name of ['Accepter', 'Refuser']) {
      const box = await card.getByRole('button', { name }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });

  test('MC3J-E2: the first leader accepts — it waits for the other one', async ({ page }) => {
    await login(page, LEAD);
    await page.goto('/invitations');
    const card = requestCard(page);
    await expect(card).toContainText('0 accord sur 2 : chaque responsable doit accepter', { timeout: 10_000 });
    await card.getByRole('button', { name: 'Accepter' }).click();
    await expect(card).toContainText('Vous avez accepté. 1 accord sur 2 : chaque responsable doit accepter', { timeout: 8_000 });
    await expect(card.getByRole('button', { name: 'Accepter' })).toHaveCount(0);
  });

  test('MC3J-E3: the co-leader accepts — the asker joins the team and is told', async ({ page, browser }) => {
    await login(page, CO);
    await page.goto('/invitations');
    const card = requestCard(page);
    await card.getByRole('button', { name: 'Accepter' }).click();
    await expect(card.getByText('Acceptée')).toBeVisible({ timeout: 8_000 });

    const askerCtx = await browser.newContext();
    const asker = await askerCtx.newPage();
    await login(asker, ASKER);
    const members = await asker.context().request.get(`${API}/projects/${SLUG}/members`);
    expect(members.ok()).toBeTruthy(); // a member now
    await asker.goto('/invitations');
    await asker.getByRole('button', { name: 'Envoyées' }).click();
    await expect(asker.getByText(`Votre demande pour rejoindre « ${TITLE} »`)).toBeVisible({ timeout: 8_000 });
    await expect(asker.locator('.ep-inv-card').getByText('Acceptée')).toBeVisible();
    await askerCtx.close();
  });

  test('MC3J-E4: the lead closes « Demandes de collaboration » in Infos; a new request is refused', async ({ page, browser }) => {
    await login(page, LEAD);
    await page.goto(`/projet/${SLUG}?tab=infos`);
    const toggle = page.getByRole('checkbox', { name: 'Accepter les demandes pour rejoindre le projet' });
    await expect(toggle).toBeChecked({ timeout: 10_000 });
    await toggle.uncheck();
    await expect(page.getByText('Enregistré')).toBeVisible({ timeout: 8_000 });

    // A stranger (not in the team) is now refused, server-side.
    const ctx = await browser.newContext();
    const login2 = await ctx.request.post(`${API}/auth/login`, { data: { email: 'qa_e2e_cs10_c@test.com', password: PASSWORD } });
    expect(login2.ok()).toBeTruthy();
    const refused = await ctx.request.post(`${API}/invitations`, { data: { kind: 'join', workId: await workId(page) } });
    expect(refused.status()).toBe(403);
    expect((await refused.json()).message).toBe("Ce projet n'accepte pas de demandes de collaboration pour le moment.");
    await ctx.close();

    // Leave the fixture open for the next run (the seed sets it again anyway).
    await toggle.check();
    await expect(toggle).toBeChecked();
  });
});

/** The work id behind the slug (public read). */
async function workId(page: Page): Promise<string> {
  const res = await page.context().request.get(`${API}/works/${SLUG}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()).id as string;
}
