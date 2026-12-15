/**
 * MR-7 — « Mes paiements » (receipts and refund requests) — scoped e2e acceptance suite.
 *
 * Real backend, no payment key. Fixtures (e2e-seed.js, swept by the teardown with their payments, requests, donations
 * and test earnings): MR7_FAN gave MR7_OWNER's page 15 € two days ago (refundable), 8 € forty days ago (past the
 * 14 days) and had a 12 € payment refused yesterday (no receipt). The decision on a request is the staff's (AD-12):
 * this suite stops at « Remboursement demandé ». The refund money path (clawback against the recorded split version,
 * negative payout items) is refunds.integration.spec.ts's (real Postgres).
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const FAN = 'qa_e2e_mr7_fan@test.com';
const OWNER = 'qa_e2e_mr7_owner@test.com';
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

const rows = (page: Page) => page.getByRole('table', { name: 'Paiements' }).getByRole('row');

test.describe.configure({ mode: 'serial' });

test.describe('MR-7 « Mes paiements »', () => {
  test('MR7-E1 signed out: the page asks to sign in; every payments endpoint answers 401', async ({ page }) => {
    await page.goto('/mes-paiements');
    await expect(page.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/mes-paiements');
    expect((await page.request.get(`${API}/me/payments`)).status()).toBe(401);
    const id = '00000000-0000-7000-8000-000000000000';
    expect((await page.request.get(`${API}/me/payments/${id}/receipt`)).status()).toBe(401);
    expect((await page.request.post(`${API}/me/payments/${id}/refund-request`, { data: { reason: 'other' } })).status()).toBe(401);
  });

  test('MR7-E2 from the account menu: my payments newest first, status as text, a receipt per paid payment', async ({ page }) => {
    await login(page, FAN);
    await page.getByRole('button', { name: /^Menu de / }).click();
    await page.getByRole('menuitem', { name: 'Mes paiements' }).click();
    await expect(page).toHaveURL('/mes-paiements');
    await expect(page.getByRole('heading', { level: 1, name: 'Mes paiements' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Paiements' });
    await expect(table.getByRole('columnheader')).toHaveText(['Date', 'Description', 'Montant', 'Statut', 'Actions']);
    await expect(rows(page)).toHaveCount(4); // the header + three payments, newest first
    await expect(rows(page).nth(1)).toContainText('12 €'); // refused yesterday
    await expect(rows(page).nth(1)).toContainText('Échoué');
    await expect(rows(page).nth(1).getByRole('button', { name: /Reçu/ })).toHaveCount(0);
    await expect(rows(page).nth(2)).toContainText('15 €'); // two days ago
    await expect(rows(page).nth(2)).toContainText('Payé');
    await expect(rows(page).nth(3)).toContainText('8 €'); // forty days ago

    // The receipt: a PDF named after its number.
    const download = page.waitForEvent('download');
    await rows(page).nth(2).getByRole('button', { name: /^Reçu \(PDF\) du paiement du .*, 15 €$/ }).click();
    expect((await download).suggestedFilename()).toMatch(/^recu-EP-\d{6}\.pdf$/);
  });

  test('MR7-E3 a refund request on the recent payment only: reason, details, « Demande envoyée », then « Remboursement demandé »', async ({ page }) => {
    await login(page, FAN);
    await page.goto('/mes-paiements');
    // Refused, or past the 14 days: nothing to ask.
    await expect(rows(page).nth(1).getByRole('button', { name: /Demander un remboursement/ })).toHaveCount(0);
    await expect(rows(page).nth(3).getByRole('button', { name: /Demander un remboursement/ })).toHaveCount(0);

    await rows(page).nth(2).getByRole('button', { name: /Demander un remboursement/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Demander un remboursement' });
    await expect(dialog.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Motif' }).click();
    await page.getByRole('option', { name: 'Paiement par erreur' }).click();
    await dialog.getByLabel('Détails').fill("J'ai validé deux fois.");
    await dialog.getByRole('button', { name: 'Envoyer la demande' }).click();
    await expect(page.getByText('Demande envoyée : nous vous préviendrons de la décision.')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(rows(page).nth(2)).toContainText('Remboursement demandé');
    await expect(rows(page).nth(2).getByRole('button', { name: /Demander un remboursement/ })).toHaveCount(0);

    // Enforced on the server, whatever the page shows: one open request per payment.
    const list = await (await page.request.get(`${API}/me/payments`)).json();
    const recent = list.items.find((p: { amountCents: number }) => p.amountCents === 1500);
    const again = await page.request.post(`${API}/me/payments/${recent.id}/refund-request`, { data: { reason: 'other' } });
    expect(again.status()).toBe(409);
    // An amount is never the payer's to give; an unknown reason is refused.
    expect((await page.request.post(`${API}/me/payments/${recent.id}/refund-request`, { data: { reason: 'free_money' } })).status()).toBe(400);
  });

  test('MR7-E4 someone else\'s payment: 404 for its receipt and its refund request', async ({ page }) => {
    await login(page, FAN);
    const list = await (await page.request.get(`${API}/me/payments`)).json();
    const theirs = list.items[1].id as string; // the 15 € gift
    await page.context().clearCookies();
    await login(page, OWNER);
    expect((await page.request.get(`${API}/me/payments/${theirs}/receipt`)).status()).toBe(404);
    expect((await page.request.post(`${API}/me/payments/${theirs}/refund-request`, { data: { reason: 'other' } })).status()).toBe(404);
    await page.goto('/mes-paiements');
    await expect(page.getByText("Aucun paiement pour l'instant.")).toBeVisible();
  });

  for (const [name, width, height] of [
    ['mobile', 375, 812],
    ['tablet', 768, 1024],
    ['desktop', 1280, 900],
  ] as const) {
    test(`MR7-E5 ${name} (${width}px): no horizontal overflow, the table readable, tap targets of 44 px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await login(page, FAN);
      await page.goto('/mes-paiements');
      await expect(rows(page).nth(2)).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
      const receipt = rows(page).nth(2).getByRole('button', { name: /Reçu \(PDF\)/ });
      expect((await receipt.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    });
  }
});
