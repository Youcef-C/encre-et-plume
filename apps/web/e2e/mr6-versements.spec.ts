/**
 * MR-6 — « Revenus » › « Versements » — scoped e2e acceptance suite.
 *
 * Real backend, no payment key: the fake provider verifies a payout account at once and marks a payout paid
 * when the `payouts` worker transfers it, so the e2e worker webServer must be running (as for MR-3). The
 * money path: e2e-seed.js gave MR6_OWNER 25 € ten days ago (withdrawable: past its 7 days « en attente »);
 * MR6_FAN gives 25 € more now (MR-3 « paiement simulé » → PaymentEvent → worker → Earning: « en attente »);
 * MR6_OWNER adds an IBAN and withdraws the available 25 € (Payout + items settled at the recorded split version
 * → queued transfer → « Versé »), the new 25 € still waiting. The split-version arithmetic itself is payouts.integration.spec.ts's (real
 * Postgres); this suite checks the screen, the server-side checks, the authorization boundary and the widths.
 *
 * Fixtures: e2e-seed.js gives MR6_FAN and MR6_OWNER (swept by the teardown with their payouts, method,
 * donations and test earnings); seed.js gives Camille Roux (IBAN ····4471, paid on the 1st of each month).
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const FAN = 'qa_e2e_mr6_fan@test.com';
const OWNER = 'qa_e2e_mr6_owner@test.com';
const OWNER_SLUG = 'e2e-mr6-owner';
const CAMILLE = 'camille.roux@seed.encre-et-plume.local';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const IBAN = 'FR76 3000 6000 0112 3456 7890 189';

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

test.describe.configure({ mode: 'serial' });

test.describe('MR-6 « Versements »', () => {
  test('MR6-E1 signed out: the section asks to sign in; every payouts endpoint answers 401', async ({ page }) => {
    await page.goto('/revenus/versements');
    await expect(page.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/revenus/versements');
    for (const path of ['balance', '', 'method']) expect((await page.request.get(`${API}/payouts${path ? `/${path}` : ''}`)).status()).toBe(401);
    expect((await page.request.post(`${API}/payouts/withdraw`, { data: { amountCents: 1000 } })).status()).toBe(401);
    expect((await page.request.patch(`${API}/payouts/method`, { data: { iban: IBAN } })).status()).toBe(401);
  });

  test('MR6-E2 no method yet: « Retirer maintenant » disabled with its reason; a bad IBAN is refused, a good one shows masked and enables it', async ({ page }) => {
    await login(page, OWNER);
    await page.goto('/revenus');
    await page.getByRole('navigation', { name: 'Revenus' }).getByRole('link', { name: 'Versements' }).click();
    await expect(page).toHaveURL('/revenus/versements');
    await expect(page.getByRole('link', { name: 'Versements' })).toHaveAttribute('aria-current', 'page');

    const balance = page.getByRole('region', { name: 'Solde disponible' });
    await expect(balance).toContainText('Prochain versement automatique le 1');
    const withdraw = balance.getByRole('button', { name: 'Retirer maintenant' });
    await expect(withdraw).toBeDisabled();
    await expect(withdraw).toHaveAccessibleDescription('Ajoutez un IBAN pour retirer vos gains.');

    // The server checks the IBAN too.
    expect((await page.request.patch(`${API}/payouts/method`, { data: { iban: 'FR76 3000 6000 0112 3456 7890 188' } })).status()).toBe(400);

    const method = page.getByRole('region', { name: 'Méthode de versement' });
    await method.getByRole('button', { name: 'Ajouter un IBAN' }).click();
    const dialog = page.getByRole('dialog', { name: 'Méthode de versement' });
    await dialog.getByLabel('IBAN').fill('FR76 3000 6000 0112 3456 7890 188');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog.getByRole('alert')).toHaveText("Cet IBAN n'est pas valide : vérifiez-le.");
    await dialog.getByLabel('IBAN').fill(IBAN);
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog).toBeHidden();
    await expect(method).toContainText('IBAN ····0189');
    await expect(method.getByRole('button', { name: 'Modifier' })).toBeVisible();
    await expect(balance).toContainText('25 €'); // the seeded donation, ten days old
    await expect(withdraw).toBeEnabled();
    // A withdrawal must name the balance it confirmed.
    expect((await page.request.post(`${API}/payouts/withdraw`, { data: { amountCents: 1000 } })).status()).toBe(409);
  });

  test('MR6-E3 a reader gives 25 € once on the creator\'s page (« en attente » for 7 days)', async ({ page }) => {
    await login(page, FAN);
    await page.goto(`/soutenir/profil/${OWNER_SLUG}`);
    const libre = page.getByRole('region', { name: 'Soutien libre' });
    await libre.getByLabel('Montant en euros').fill('25');
    await libre.getByRole('button', { name: 'Faire un don' }).click();
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    await page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(page).toHaveURL(`/soutenir/profil/${OWNER_SLUG}?don=ok`);
  });

  test('MR6-E4 the creator withdraws what is available: the breakdown (8 % + VAT on it), « À venir » until the transfer, then « Versé »; today\'s gift waits', async ({ page }) => {
    await login(page, OWNER);
    await page.goto('/revenus/versements');
    const balance = page.getByRole('region', { name: 'Solde disponible' });
    // Today's gift is paid asynchronously (webhook → queue → worker), then « en attente » for 7 days: reload until it lands.
    await expect(async () => {
      await page.reload();
      await expect(balance).toContainText('En attente : 25 €', { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });

    const table = page.getByRole('table', { name: 'Historique des versements' });
    await expect(table.getByRole('columnheader')).toHaveText(['Période', 'Brut', 'Net versé', 'Statut']);
    await expect(table.getByRole('row').nth(1)).toContainText('À venir');
    await expect(table.getByRole('row').nth(1)).toContainText('50 €'); // available and « en attente » alike

    await balance.getByRole('button', { name: 'Retirer maintenant' }).click();
    const dialog = page.getByRole('dialog', { name: 'Retirer maintenant' });
    const detail = dialog.getByRole('definition');
    await expect(detail).toHaveText(['25 €', '− 2 €', '− 0,40 €', '22,60 €']);
    await dialog.getByRole('button', { name: 'Confirmer le retrait' }).click();
    await expect(page.getByRole('status')).toContainText('Retrait demandé : 22,60 €');
    await expect(balance.getByRole('button', { name: 'Retirer maintenant' })).toBeDisabled();

    // A second request, straight to the API: no double withdrawal.
    expect((await page.request.post(`${API}/payouts/withdraw`, { data: { amountCents: 2500 } })).status()).toBe(409);

    await expect(async () => {
      await page.reload();
      await expect(table.getByRole('row').filter({ hasText: 'Versé' })).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(table.getByRole('row').filter({ hasText: 'Versé' }).first()).toContainText('22,60 €');
    await expect(balance).toContainText('En attente : 25 €');
  });

  test('MR6-E5 each person reads only their own: Camille\'s paid months, the donor none of hers', async ({ page }) => {
    await login(page, CAMILLE);
    await page.goto('/revenus/versements');
    await expect(page.getByRole('region', { name: 'Méthode de versement' })).toContainText('IBAN ····4471');
    await expect(page.getByRole('table', { name: 'Historique des versements' }).getByText('Versé').first()).toBeVisible();
    const camilles = (await (await page.request.get(`${API}/payouts`)).json()).items.map((r: { id: string }) => r.id);
    expect(camilles.length).toBeGreaterThan(0);

    await page.context().clearCookies();
    await login(page, FAN);
    const fans = (await (await page.request.get(`${API}/payouts`)).json()).items.map((r: { id: string }) => r.id);
    expect(fans.filter((id: string) => camilles.includes(id))).toEqual([]);
  });

  for (const [label, width, height] of [['375 (mobile)', 375, 812], ['768 (tablet)', 768, 1024], ['1280 (desktop)', 1280, 900]] as const) {
    test(`MR6-E6 no horizontal overflow, 44px tap targets at ${label}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await login(page, CAMILLE);
      await page.goto('/revenus/versements');
      await expect(page.getByRole('table', { name: 'Historique des versements' })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      for (const name of ['Retirer maintenant', 'Calendrier', 'Modifier']) {
        const box = await page.getByRole('button', { name }).boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
    });
  }
});
