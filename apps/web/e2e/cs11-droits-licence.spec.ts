/**
 * CS-11 · Droits & licence (Gérer le groupe › Rôles & droits). Real backend + seeded e2e DB
 * (apps/api/prisma/e2e-seed.js « CS-11 » block): the CS-10 pair on `e2e-cs11-droits`, A leader, B member, no
 * agreement yet, one draft chapter. Drives propose → A accepts → B accepts → A changes the terms (every consent
 * resets), the Publier checklist row, and direct-API probes (a member cannot edit, a stale version is refused).
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const A_EMAIL = 'qa_e2e_cs10_a@test.com';
const B_EMAIL = 'qa_e2e_cs10_b@test.com';
const SLUG = 'e2e-cs11-droits';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const RIGHTS = `/projet/${SLUG}/groupe#droits`;

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function asB<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await login(page, B_EMAIL);
    return await run(page);
  } finally {
    await ctx.close();
  }
}

const section = (page: Page) => page.getByRole('region', { name: 'Droits & licence' });
const consentRow = (page: Page, name: string) => section(page).getByRole('list', { name: 'Consentements' }).getByRole('listitem').filter({ hasText: name });

async function accept(page: Page) {
  await page.goto(RIGHTS);
  await section(page).getByLabel("J'accepte les termes ci-dessus").check();
  await section(page).getByRole('button', { name: 'Confirmer mon accord' }).click();
  await expect(section(page).getByText('Vous avez accepté ces termes.')).toBeVisible();
}

test.describe('CS-11 Droits & licence, e2e-cs11-droits (A leader, B member)', () => {
  test.describe.configure({ mode: 'serial' });

  test('CS11-E1: no agreement yet: A is offered the default terms, B is told none was proposed', async ({ page, browser }) => {
    await asB(browser, async (b) => {
      await b.goto(RIGHTS);
      await expect(section(b).getByText("La direction du groupe n'a pas encore proposé de termes.")).toBeVisible({ timeout: 10_000 });
      await expect(section(b).getByRole('button', { name: 'Proposer ces termes' })).toHaveCount(0);
    });
    await login(page, A_EMAIL);
    await page.goto(RIGHTS);
    await expect(section(page).getByText('Aucun accord')).toBeVisible({ timeout: 10_000 });
    await expect(section(page).getByLabel('Publication sur Encre & Plume')).toBeDisabled();
    await expect(section(page).getByText(/ne touche pas aux crédits/)).toBeVisible();
    await section(page).getByRole('button', { name: 'Proposer ces termes' }).click();
    await expect(section(page).getByText('2 acceptations en attente')).toBeVisible();
    await expect(consentRow(page, 'E2E CS10_B')).toContainText('En attente');
  });

  test('CS11-E2: publishing waits on every consent (the Publier checklist names it)', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(`/projet/${SLUG}/publier?ch=1`);
    const row = page.locator('[data-check="droits"]');
    await expect(row).toContainText('2 acceptations en attente', { timeout: 10_000 });
    await expect(row).toHaveAttribute('data-blocking', 'true');
    await expect(row.getByRole('link', { name: 'Voir' })).toHaveAttribute('href', `/projet/${SLUG}/groupe#droits`);
  });

  test('CS11-E3: each member accepts from their own session; once all did, « Accord complet »', async ({ page, browser }) => {
    await login(page, A_EMAIL);
    await accept(page);
    await expect(section(page).getByText('1 acceptation en attente')).toBeVisible();
    await asB(browser, async (b) => {
      await accept(b);
      await expect(section(b).getByText('Accord complet')).toBeVisible();
    });
    await page.reload();
    await expect(consentRow(page, 'E2E CS10_B')).toContainText('Accepté le');
  });

  test('CS11-E4: B cannot edit the terms, nor accept a version they did not read (server-side)', async ({ browser }) => {
    await asB(browser, async (b) => {
      const terms = { ownershipModel: 'sole', soleOwnerId: null, clauses: { publication: true, promotion: true, concours: true, espace_editeurs: true } };
      expect((await b.context().request.patch(`${API}/projects/${SLUG}/rights`, { data: terms })).status()).toBe(403);
      expect((await b.context().request.post(`${API}/projects/${SLUG}/rights/consent`, { data: { version: 99 } })).status()).toBe(409);
    });
  });

  test('CS11-E5: changing the terms warns first, then resets every consent to « En attente »', async ({ page }) => {
    await login(page, A_EMAIL);
    await page.goto(RIGHTS);
    await section(page).getByRole('button', { name: 'Modifier les termes' }).click();
    await section(page).getByLabel('Participation aux concours').uncheck();
    await section(page).getByRole('button', { name: 'Enregistrer les termes' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('En attente');
    await dialog.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(section(page).getByText('2 acceptations en attente')).toBeVisible();
    await expect(section(page).getByRole('list', { name: 'Licence de publication' })).toContainText('Participation aux concours : non autorisé');
    // The history the whole group reads.
    await page.goto(`/projet/${SLUG}?tab=groupe`);
    await expect(page.locator('.ep-groupe-activity')).toContainText('a modifié les droits & licence (version 2)', { timeout: 10_000 });
  });

  test('CS11-E7: a removed co-author keeps the rights: reads them on /droits, and nothing publishes without them', async ({ page, browser }) => {
    await login(page, A_EMAIL);
    const req = page.context().request;
    const group = await (await req.get(`${API}/projects/${SLUG}/members`)).json();
    const b = group.members.find((m: { name: string }) => m.name === 'E2E CS10_B');
    expect((await req.delete(`${API}/members/${b.id}`)).ok()).toBeTruthy();
    // A switches to sole ownership: B, a former co-author, must consent before anything publishes.
    const terms = { ownershipModel: 'sole', soleOwnerId: group.members.find((m: { isOwner: boolean }) => m.isOwner).accountId, clauses: { publication: true, promotion: true, concours: false, espace_editeurs: true } };
    expect((await req.patch(`${API}/projects/${SLUG}/rights`, { data: terms })).ok()).toBeTruthy();
    await page.goto(`/projet/${SLUG}/publier?ch=1`);
    await expect(page.locator('[data-check="droits"]')).toHaveAttribute('data-blocking', 'true', { timeout: 10_000 });
    await asB(browser, async (bp) => {
      await bp.goto(`/droits/${SLUG}`);
      await expect(section(bp).getByText(/vous restez titulaire des droits/)).toBeVisible({ timeout: 10_000 });
      await expect(section(bp).getByRole('button', { name: 'Modifier les termes' })).toHaveCount(0);
      await expect(section(bp).getByRole('button', { name: 'Confirmer mon accord' })).toBeVisible();
    });
  });

  test('CS11-E6: the section fits a phone (no horizontal overflow at 375)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await login(page, A_EMAIL);
    await page.goto(RIGHTS);
    await expect(section(page)).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});

test('CS11-E8 (owner 2026-12-15): an erased co-author is listed as a part owner, never asked (the rights read is mocked)', async ({ page }) => {
  await login(page, A_EMAIL);
  await page.route(`${API}/projects/${SLUG}/rights`, (route) =>
    route.request().method() !== 'GET'
      ? route.fallback()
      : route.fulfill({
          json: {
            agreement: { version: 1, ownershipModel: 'equal', soleOwner: null, clauses: { publication: true, promotion: true, concours: true, espace_editeurs: true }, notes: null, updatedAt: '2026-12-01T10:00:00.000Z', updatedBy: 'A' },
            members: [
              { accountId: 'a', name: 'A', avatar: null, acceptedAt: '2026-12-02T10:00:00.000Z', former: false, required: true },
              { accountId: 'gone', name: 'Utilisateur supprimé', avatar: null, acceptedAt: null, former: true, required: false, erased: true },
            ],
            solo: true,
            complete: true,
            viewer: { canEdit: true, accepted: true, former: false },
          },
        }),
  );
  await page.goto(RIGHTS);
  await expect(consentRow(page, 'Utilisateur supprimé')).toContainText("Compte supprimé : sa part reste inscrite, son accord n'est pas demandé");
});
