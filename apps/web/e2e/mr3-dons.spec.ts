/**
 * MR-3 — Donations « Soutien libre » + the creator's « Revenus » › « Dons » — scoped e2e acceptance suite.
 *
 * Real backend, no payment key: the API's fake provider sends the one-off checkout to the local « paiement
 * simulé » page, whose confirm walks the REAL money path (signed checkout.session.completed → PaymentEvent →
 * stripe-events queue → worker transaction: donation paid + its Earning). So the e2e worker webServer must
 * be running for the donation to show on the « Dons » tab.
 *
 * Fixtures: e2e-seed.js gives MR3_FAN (a donor) and MR3_OWNER (a creator receiving donations on their
 * profile); the teardown sweeps their donations and test earnings. seed.js gives « Lames de Brume » (owner
 * Camille Roux) for the work-page chooser.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const FAN = 'qa_e2e_mr3_fan@test.com';
const OWNER = 'qa_e2e_mr3_owner@test.com';
const OWNER_SLUG = 'e2e-mr3-owner';
const FAN_NAME = 'E2E MR3_FAN';
const WORK = 'lames-de-brume';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const LIBRE = 'Soutien libre, une fois, du montant que vous voulez';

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

test.describe('MR-3 « Soutien libre » and « Dons »', () => {
  test('MR3-E1 a visitor: the chooser offers « Soutien libre », sign-in comes before payment', async ({ page }) => {
    await page.goto(`/oeuvre/${WORK}`);
    await page.getByRole('button', { name: 'Soutenir', exact: true }).first().click();
    const chooser = page.getByRole('dialog', { name: 'Soutenir Lames de Brume' });
    await chooser.getByRole('button', { name: LIBRE }).click();
    await expect(chooser.getByRole('button', { name: LIBRE })).toHaveAttribute('aria-pressed', 'true');
    await chooser.getByLabel('Montant en euros').fill('5');
    await chooser.getByRole('button', { name: 'Soutenir', exact: true }).click();
    await expect(page).toHaveURL(`/connexion?redirect=${encodeURIComponent(`/oeuvre/${WORK}`)}`);
  });

  test('MR3-E2 a reader gives once on a creator page: validation, cancel at the payment step, then pay', async ({ page }) => {
    await login(page, FAN);
    await page.goto(`/soutenir/profil/${OWNER_SLUG}`);
    const libre = page.getByRole('region', { name: 'Soutien libre' });

    // Server-side bounds, mirrored in the form.
    await libre.getByLabel('Montant en euros').fill('600');
    await libre.getByRole('button', { name: 'Faire un don' }).click();
    await expect(libre.getByRole('alert')).toHaveText('Le don ne peut pas dépasser 500 €.');
    const tooBig = await page.request.post(`${API}/donations`, {
      data: { scope: 'profile', scopeId: (await (await page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json()).userId, amountCents: 60_000 },
    });
    expect(tooBig.status()).toBe(400);

    await libre.getByLabel('Montant en euros').fill('15');
    await libre.getByLabel('Message (facultatif)').fill('Merci pour les coulisses, elles me donnent envie de dessiner.');
    await libre.getByRole('button', { name: 'Faire un don' }).click();
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    await expect(page.getByText(/aucun paiement réel/)).toBeVisible();
    await expect(page.getByText('15 €, paiement unique')).toBeVisible(); // one-off, never « par mois »
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page).toHaveURL(`/soutenir/profil/${OWNER_SLUG}?don=annule`);
    await expect(page.getByText("Paiement annulé : aucun montant n'a été prélevé.")).toBeVisible();

    await libre.getByLabel('Montant en euros').fill('15');
    await libre.getByLabel('Message (facultatif)').fill('Merci pour les coulisses, elles me donnent envie de dessiner.');
    await libre.getByRole('button', { name: 'Faire un don' }).click();
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    await page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(page).toHaveURL(`/soutenir/profil/${OWNER_SLUG}?don=ok`);
    await expect(page.getByText('Merci pour votre don !')).toBeVisible();

    // Only the owner reads the donations.
    const owner = (await (await page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json()).userId;
    expect((await page.request.get(`${API}/donations?scope=profile&id=${owner}`)).status()).toBe(403);
  });

  test('MR3-E3 the creator sees it on « Revenus » › « Dons » and thanks the donor once', async ({ page }) => {
    await login(page, OWNER);
    // The account menu leads there.
    await page.getByRole('button', { name: /Menu de E2E MR3_OWNER/ }).click();
    await page.getByRole('menuitem', { name: 'Revenus' }).click();
    await expect(page).toHaveURL('/revenus'); // MR-5: « Aperçu » first, « Dons » one tab away
    await page.getByRole('navigation', { name: 'Revenus' }).getByRole('link', { name: 'Dons' }).click();
    await expect(page).toHaveURL('/revenus/dons');
    await expect(page.getByRole('heading', { level: 1, name: 'Revenus' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Dons' })).toHaveAttribute('aria-current', 'page');

    // Paid asynchronously (webhook → queue → worker): reload until it lands.
    const list = page.getByRole('list', { name: 'Derniers dons' });
    await expect(async () => {
      await page.reload();
      await expect(list.getByRole('listitem').filter({ hasText: FAN_NAME })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });

    const stats = page.getByRole('list', { name: 'Dons du mois' });
    await expect(stats.getByRole('listitem', { name: 'Dons ce mois' })).toContainText('15 €');
    await expect(stats.getByRole('listitem', { name: 'Nombre de dons' })).toContainText('1');
    await expect(stats.getByRole('listitem', { name: 'Plus gros don' })).toContainText('15 €');

    const row = list.getByRole('listitem').filter({ hasText: FAN_NAME });
    await expect(row).toContainText('15 €');
    await expect(row).toContainText('Merci pour les coulisses');
    await row.focus(); // rows are keyboard-reachable
    await row.getByRole('button', { name: `Remercier ${FAN_NAME}` }).click();
    const composer = page.getByRole('dialog', { name: `Remercier ${FAN_NAME}` });
    await composer.getByLabel('Votre message').fill('Merci infiniment, la suite arrive bientôt !');
    await composer.getByRole('button', { name: 'Envoyer' }).click();
    await expect(composer).toBeHidden();
    await expect(row.getByText('Merci envoyé')).toBeVisible();
    await expect(row.getByRole('button', { name: `Remercier ${FAN_NAME}` })).toHaveCount(0);

    // Once per donation, server-side; and no donation to oneself.
    const { items } = await (await page.request.get(`${API}/donations`)).json();
    const again = await page.request.post(`${API}/donations/${items[0].id}/thank`, { data: { message: 'Encore merci' } });
    expect(again.status()).toBe(409);
    const me = (await (await page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json()).userId;
    const self = await page.request.post(`${API}/donations`, { data: { scope: 'profile', scopeId: me, amountCents: 500 } });
    expect(self.status()).toBe(403);
  });

  test('MR3-E4 the donor received the thanks as a message (a « Demande » unless they accept messages from anyone)', async ({ page }) => {
    await login(page, FAN);
    const lists = await Promise.all(['', '?filter=requests'].map(async (q) => (await page.request.get(`${API}/conversations${q}`)).json()));
    const dm = lists.flatMap((l) => l.items).find((c: { name: string }) => c.name === 'E2E MR3_OWNER');
    expect(dm).toBeTruthy();
    const messages = await (await page.request.get(`${API}/conversations/${dm.id}/messages`)).json();
    expect(messages.items.some((m: { body: string }) => m.body === 'Merci infiniment, la suite arrive bientôt !')).toBe(true);
  });

  test('MR3-E5 a work donation through the drawn chooser', async ({ page }) => {
    await login(page, FAN);
    await page.goto(`/oeuvre/${WORK}`);
    await page.getByRole('button', { name: 'Soutenir', exact: true }).first().click();
    const chooser = page.getByRole('dialog', { name: 'Soutenir Lames de Brume' });
    await chooser.getByRole('button', { name: LIBRE }).click();
    await chooser.getByLabel('Montant en euros').fill('12,50');
    await chooser.getByRole('button', { name: 'Soutenir', exact: true }).click();
    await expect(chooser.getByRole('alert')).toHaveText('Le don se fait en euros entiers.');
    await chooser.getByLabel('Montant en euros').fill('8');
    await chooser.getByRole('button', { name: 'Soutenir', exact: true }).click();
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    await page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(page).toHaveURL(`/soutenir/oeuvre/${WORK}?don=ok`);
    await expect(page.getByText('Merci pour votre don !')).toBeVisible();
  });

  test('MR3-E6 « Dons » works on mobile, tablet and desktop', async ({ page }) => {
    await login(page, OWNER);
    for (const [width, height] of [
      [375, 812],
      [768, 1024],
      [1280, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto('/revenus/dons');
      await expect(page.getByRole('list', { name: 'Dons du mois' })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
  });
});
