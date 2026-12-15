/**
 * MR-4 — Subscriptions management: the supporter's « Mes abonnements » (change tier, cancel, resume) and
 * the owner's roster « Abonnements à votre profil » (segments, « À risque », per-tier distribution).
 *
 * Real backend, no payment key: the API's fake provider. Subscribing goes through the « paiement simulé »
 * page, whose confirm walks the REAL money path (signed event → PaymentEvent → stripe-events queue →
 * worker transaction), so the e2e worker webServer must be running for the subscription to activate (as
 * in mr1-soutien.spec.ts). An upgrade's prorated charge walks the same path.
 *
 * Fixtures: e2e-seed.js gives MR4_FAN (subscribes) and MR4_OWNER (a creator whose profile tiers this spec
 * creates). The teardown sweeps their subscriptions, test earnings and profile tiers, so every run starts
 * from scratch. The tests depend on each other: serial.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const FAN = 'qa_e2e_mr4_fan@test.com';
const OWNER = 'qa_e2e_mr4_owner@test.com';
const OWNER_SLUG = 'e2e-mr4-owner';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function as(browser: Browser, email: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, email);
  return { page, close: () => context.close() };
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

test.describe.configure({ mode: 'serial' });

test.describe('MR-4 subscriptions management', () => {
  test('MR4-E1 the supporter subscribes, upgrades, cancels (access kept to the period end) and resumes; the owner sees it in the roster', async ({ browser }) => {
    // The owner offers two profile tiers (MR-1's API).
    const owner = await as(browser, OWNER);
    const me = await (await owner.page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json();
    for (const [name, priceCents] of [['Soutien', 300], ['Mécène', 1200]] as const) {
      const res = await owner.page.request.post(`${API}/support/tiers`, {
        data: { scope: 'profile', scopeId: me.userId, name, priceCents, perks: [`Récompense ${name}`], popular: false },
      });
      expect(res.ok()).toBe(true);
    }

    // The supporter: nothing yet, then subscribes to « Soutien » through the simulated checkout.
    const fan = await as(browser, FAN);
    await fan.page.goto('/mes-abonnements');
    await expect(fan.page.getByText("Vous ne soutenez personne pour l'instant")).toBeVisible();
    await fan.page.goto(`/soutenir/profil/${OWNER_SLUG}`);
    await fan.page.getByRole('button', { name: /Choisir le palier Soutien/ }).click();
    await fan.page.getByRole('button', { name: "S'abonner" }).click();
    const confirm = fan.page.getByRole('dialog', { name: 'Confirmer votre soutien' });
    await confirm.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }).check(); // MR-7 fix round 1 (L221-28 13°)
    await confirm.getByRole('button', { name: 'Continuer vers le paiement' }).click();
    await expect(fan.page).toHaveURL(/\/soutenir\/paiement-simule/);
    await fan.page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(fan.page.getByText('Merci pour votre soutien !')).toBeVisible({ timeout: 20_000 });

    // « Mes abonnements »: the row, then an upgrade charged pro rata now.
    await fan.page.goto('/mes-abonnements');
    const row = fan.page.getByRole('list', { name: 'Abonnements' }).getByRole('listitem').first(); // the one subscription
    await expect(row.getByText('3 € / mois')).toBeVisible();
    await expect(row.getByText(/^Prochain prélèvement le /)).toBeVisible();
    await row.getByRole('button', { name: 'Changer de palier' }).click();
    const change = fan.page.getByRole('dialog', { name: 'Changer de palier' });
    await expect(change.getByText('Votre palier')).toBeVisible();
    await change.getByRole('button', { name: /^Mécène, 12 € \/ mois/ }).click();
    // The price is stated BEFORE commitment, and the button names the payment obligation.
    await expect(change.getByText(/pour la période en cours, prélevés maintenant/)).toBeVisible();
    await change.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }).check(); // MR-7 fix round 2: the upgrade's waiver
    await change.getByRole('button', { name: /^Payer [\d,]+ € et changer de palier$/ }).click();
    await expect(change).toBeHidden();
    await expect(row.getByText('12 € / mois')).toBeVisible();

    // A downgrade waits for the period end (perks kept), and can be cancelled meanwhile.
    await row.getByRole('button', { name: 'Changer de palier' }).click();
    await change.getByRole('button', { name: /^Soutien, 3 € \/ mois/ }).click();
    await expect(change.getByText(/Vous gardez le palier Mécène et ses récompenses jusqu'au/)).toBeVisible();
    await change.getByRole('button', { name: /^Changer de palier le / }).click();
    await expect(change).toBeHidden();
    await expect(row.getByText(/^Palier Soutien à partir du /)).toBeVisible();
    await expect(row.getByText('12 € / mois')).toBeVisible();
    await row.getByRole('button', { name: 'Changer de palier' }).click();
    await expect(change.getByText(/^Passage au palier Soutien prévu le /)).toBeVisible();
    await change.getByRole('button', { name: /^Mécène, 12 € \/ mois/ }).click();
    await change.getByRole('button', { name: 'Garder le palier Mécène' }).click();
    await expect(change).toBeHidden();
    await expect(row.getByText(/à partir du/)).toHaveCount(0);

    // Cancel: the dialog says access runs to the period end; the cancelled state; no second subscription.
    await row.getByRole('button', { name: "Annuler l'abonnement" }).click();
    const cancel = fan.page.getByRole('dialog', { name: "Annuler l'abonnement" });
    await expect(cancel.getByText(/Vos récompenses restent actives jusqu'au/)).toBeVisible();
    await expect(cancel.getByText(/rien n'est remboursé/)).toBeVisible();
    await cancel.getByRole('button', { name: "Confirmer l'annulation" }).click();
    await expect(cancel).toBeHidden();
    await expect(row.getByText('Annulé')).toBeVisible();
    await expect(row.getByText(/^Accès jusqu'au .*, sans nouveau prélèvement$/)).toBeVisible();
    const tiers = await (await fan.page.request.get(`${API}/support/tiers?scope=profile&id=${me.userId}`)).json();
    expect(tiers.mySubscription.status).toBe('cancelled');
    const again = await fan.page.request.post(`${API}/subscriptions`, { data: { scope: 'profile', scopeId: me.userId, tierId: tiers.tiers[0].id, withdrawalWaiver: true } });
    expect(again.status()).toBe(409);

    // The owner's roster: the supporter on « Mécène », flagged « À risque » with a text label, never the reason.
    await owner.page.goto(`/soutenir/profil/${OWNER_SLUG}`);
    await expect(owner.page.getByRole('heading', { name: 'Abonnements à votre profil' })).toBeVisible();
    const table = owner.page.getByRole('table', { name: 'Abonnements à votre profil' });
    const fanRow = table.getByRole('row').filter({ hasText: 'Mécène' });
    await expect(fanRow).toContainText('À risque');
    await expect(fanRow).not.toContainText('annulation');
    await expect(fanRow).toContainText('12 €');
    await expect(table.getByRole('columnheader', { name: '€ / mois' })).toHaveAttribute('aria-sort', 'descending');
    const segments = owner.page.getByRole('group', { name: 'Segments' });
    await segments.getByRole('button', { name: /^À risque/ }).click();
    await expect(segments.getByRole('button', { name: /^À risque/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(table.getByRole('row')).toHaveCount(2);
    await segments.getByRole('button', { name: /^Nouveaux/ }).click();
    await expect(table.getByRole('row')).toHaveCount(2);
    const dist = owner.page.getByRole('region', { name: 'Par palier' });
    await expect(dist.getByRole('listitem').filter({ hasText: 'Mécène' })).toContainText('1');

    // Resume: renewing again, the flag goes.
    await row.getByRole('button', { name: "Reprendre l'abonnement" }).click();
    await expect(row.getByRole('button', { name: "Annuler l'abonnement" })).toBeVisible();
    await owner.page.reload();
    await expect(owner.page.getByRole('table').getByRole('row').filter({ hasText: 'Mécène' })).not.toContainText('À risque');

    await owner.close();
    await fan.close();
  });

  test('MR4-E2 authorization is server-side: the roster is the owner\'s, a subscription its supporter\'s', async ({ browser }) => {
    const fan = await as(browser, FAN);
    const me = await (await fan.page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json();
    expect((await fan.page.request.get(`${API}/subscribers?scope=profile&id=${me.userId}`)).status()).toBe(403);
    expect((await fan.page.request.get(`${API}/subscribers/metrics?scope=profile&id=${me.userId}`)).status()).toBe(403);
    const mine = await (await fan.page.request.get(`${API}/me/subscriptions`)).json();
    const subId = mine.items[0].id;
    await fan.close();

    const owner = await as(browser, OWNER);
    expect((await owner.page.request.post(`${API}/subscriptions/${subId}/cancel`)).status()).toBe(404);
    expect((await owner.page.request.patch(`${API}/subscriptions/${subId}`, { data: { tierId: mine.items[0].tier.id, prorationDate: Math.floor(Date.now() / 1000), expectedAmountCents: 0, expectedPriceCents: 0 } })).status()).toBe(404);
    expect((await owner.page.request.get(`${API}/subscribers?scope=profile&id=${me.userId}&filter=vip`)).status()).toBe(400);
    await owner.close();
  });

  test('MR4-E3 responsive: « Mes abonnements » and the roster have no horizontal overflow at 375 / 768 / 1280', async ({ browser }) => {
    const fan = await as(browser, FAN);
    const owner = await as(browser, OWNER);
    for (const width of [375, 768, 1280]) {
      await fan.page.setViewportSize({ width, height: 900 });
      await fan.page.goto('/mes-abonnements');
      await expect(fan.page.getByRole('button', { name: "Annuler l'abonnement" })).toBeVisible();
      expect(await noHorizontalOverflow(fan.page)).toBe(true);

      await owner.page.setViewportSize({ width, height: 900 });
      await owner.page.goto(`/soutenir/profil/${OWNER_SLUG}`);
      await expect(owner.page.getByRole('table')).toBeVisible();
      expect(await noHorizontalOverflow(owner.page)).toBe(true);
    }
    await fan.close();
    await owner.close();
  });
});
