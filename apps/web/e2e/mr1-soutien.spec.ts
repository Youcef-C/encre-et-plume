/**
 * MR-1 — Support a work or a creator « Paliers & récompenses » — scoped e2e acceptance suite.
 *
 * Real backend, no payment key: the API's fake provider sends checkout to the local « paiement simulé »
 * page, whose confirm walks the REAL money path (signed event → PaymentEvent → stripe-events queue →
 * worker transaction). So the e2e worker webServer must be running for the subscription to activate.
 *
 * Fixtures: seed.js gives « Lames de Brume » (owner Camille Roux) four tiers (Lecture 3 €, Apprentissage
 * 6 €, Mécène 12 € POPULAIRE, Atelier 25 €) and premium chapters 4..12; e2e-seed.js gives MR1_FAN (a
 * supporter, unsubscribed at the start of every run: the teardown sweeps qa_* subscriptions) and
 * MR1_OWNER (a creator with no profile tier yet).
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const FAN = 'qa_e2e_mr1_fan@test.com';
const OWNER = 'qa_e2e_mr1_owner@test.com';
const OWNER_SLUG = 'e2e-mr1-owner';
const WORK = 'lames-de-brume';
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

test.describe('MR-1 « Paliers & récompenses »', () => {
  test('MR1-E1 a visitor: the work page opens the drawn chooser, the support page lists the tiers, sign-in comes before payment', async ({ page }) => {
    await page.goto(`/oeuvre/${WORK}`);
    // The hero « Soutenir » opens the redesign's chooser modal.
    await page.getByRole('button', { name: 'Soutenir', exact: true }).first().click();
    const chooser = page.getByRole('dialog', { name: 'Soutenir Lames de Brume' });
    await expect(chooser.getByRole('button', { name: 'Mécène, 12 € / mois, populaire' })).toHaveAttribute('aria-pressed', 'true');
    await expect(chooser.getByRole('button', { name: 'Lecture, 3 € / mois' })).toBeVisible();
    await expect(chooser.getByRole('button', { name: /^Soutien libre/ })).toBeVisible(); // MR-3, see mr3-dons.spec.ts
    await chooser.getByRole('button', { name: 'Soutenir', exact: true }).click();
    await expect(page).toHaveURL(`/connexion?redirect=${encodeURIComponent(`/oeuvre/${WORK}`)}`);

    await page.goto(`/soutenir/oeuvre/${WORK}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Lames de Brume' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Paliers & récompenses' })).toBeVisible();
    const mecene = page.getByRole('article', { name: 'Mécène' });
    await expect(mecene.getByText('POPULAIRE')).toBeVisible();
    await expect(mecene.getByText('12 €')).toBeVisible();
    await expect(mecene.getByRole('list', { name: 'Récompenses du palier Mécène' }).getByRole('listitem')).toHaveCount(3);
    await mecene.getByRole('button', { name: /Choisir le palier Mécène/ }).click();
    await page.getByRole('button', { name: "S'abonner" }).click();
    await expect(page).toHaveURL(`/connexion?redirect=${encodeURIComponent(`/soutenir/oeuvre/${WORK}`)}`);
  });

  test('MR1-E2 subscribe: cancel at the payment step, then pay; the premium chapters open', async ({ page }) => {
    await login(page, FAN);

    // Premium chapter 4 is locked before supporting.
    const locked = await page.request.get(`${API}/works/${WORK}/chapters/4/pages`);
    expect(locked.status()).toBe(403);

    // First attempt from the work page's chooser (the drawn path).
    await page.goto(`/oeuvre/${WORK}`);
    await page.getByRole('button', { name: 'Soutenir', exact: true }).first().click();
    const chooser = page.getByRole('dialog', { name: 'Soutenir Lames de Brume' });
    const option = chooser.getByRole('button', { name: 'Mécène, 12 € / mois, populaire' });
    await option.focus();
    await page.keyboard.press('Enter'); // keyboard-selectable
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    // MR-7 fix round 1 (L221-28 13°): the express request for immediate access comes first.
    await expect(chooser.getByRole('button', { name: 'Soutenir', exact: true })).toBeDisabled();
    await chooser.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }).check();
    await chooser.getByRole('button', { name: 'Soutenir', exact: true }).click();

    // No payment key: the clearly-marked local stand-in for the provider's page.
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    await expect(page.getByRole('heading', { level: 1, name: 'Paiement simulé' })).toBeVisible();
    await expect(page.getByText(/aucun paiement réel/)).toBeVisible();
    const firstCheckout = page.url();
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page).toHaveURL(`/soutenir/oeuvre/${WORK}?paiement=annule`);
    await expect(page.getByText("Paiement annulé : aucun montant n'a été prélevé.")).toBeVisible();

    // Again from the support page (the page's own confirm), and pay this time. The pending row is
    // reused: its previous checkout is retired, so the old « paiement simulé » page can no longer pay.
    const choose = page.getByRole('button', { name: 'Choisir le palier Mécène, 12 € par mois, populaire' });
    await choose.click();
    await expect(choose).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: "S'abonner" }).click();
    const confirm = page.getByRole('dialog', { name: 'Confirmer votre soutien' });
    await confirm.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }).check();
    await confirm.getByRole('button', { name: 'Continuer vers le paiement' }).click();
    await expect(page).toHaveURL(/\/soutenir\/paiement-simule/);
    const secondCheckout = page.url();
    expect(secondCheckout).not.toBe(firstCheckout);
    await page.goto(firstCheckout); // the retired page
    await page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveText('Paiement introuvable ou expiré.');
    await page.goto(secondCheckout);
    await page.getByRole('button', { name: 'Simuler le paiement' }).click();
    await expect(page).toHaveURL(`/soutenir/oeuvre/${WORK}?paiement=ok`);

    // Activation is asynchronous (webhook → queue → worker): the page waits for it.
    await expect(page.getByText('Merci pour votre soutien !')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('list', { name: 'Vos récompenses' }).getByRole('listitem')).toHaveCount(3);
    await expect(page.getByRole('article', { name: 'Mécène' }).getByText('Votre palier')).toBeVisible();

    // The active subscription unlocks the premium chapters, in the list and in the reader.
    const pages = await page.request.get(`${API}/works/${WORK}/chapters/4/pages`);
    expect(pages.status()).toBe(200);
    const chapters = await (await page.request.get(`${API}/works/${WORK}/chapters`)).json();
    expect(chapters.items.every((c: { locked: boolean }) => !c.locked)).toBe(true);

    // Already subscribed: the current tier, and no second subscription (server-side too).
    await page.goto(`/soutenir/oeuvre/${WORK}`);
    await expect(page.getByText(/Vous soutenez Lames de Brume/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Choisir le palier/ })).toHaveCount(0);
    const work = await (await page.request.get(`${API}/works/${WORK}`)).json();
    const tiers = await (await page.request.get(`${API}/support/tiers?scope=project&id=${work.id}`)).json();
    expect(tiers.mySubscription.status).toBe('active');
    const second = await page.request.post(`${API}/subscriptions`, {
      data: { scope: 'project', scopeId: work.id, tierId: tiers.tiers[0].id, withdrawalWaiver: true },
    });
    expect(second.status()).toBe(409);
    // Without the waiver the server refuses it whatever the page shows (MR-7 fix round 1).
    expect((await page.request.post(`${API}/subscriptions`, { data: { scope: 'project', scopeId: work.id, tierId: tiers.tiers[0].id } })).status()).toBe(400);
  });

  test('MR1-E3 the owner manages their profile tiers (create, validate, edit, delete) and cannot subscribe to themselves', async ({ page }) => {
    await login(page, OWNER);
    await page.goto(`/${OWNER_SLUG}`);
    await page.getByRole('link', { name: 'Mes paliers' }).click();
    await expect(page).toHaveURL(`/soutenir/profil/${OWNER_SLUG}`);
    await expect(page.getByText("Aucun palier proposé pour l'instant.")).toBeVisible();

    await page.getByRole('button', { name: 'Ajouter un palier' }).click();
    const editor = page.getByRole('dialog', { name: 'Nouveau palier' });
    await editor.getByLabel('Nom du palier').fill('Atelier');
    await editor.getByLabel('Prix (€ par mois)').fill('0');
    await editor.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(editor.getByRole('alert')).toHaveText('Le prix doit être supérieur à 0 €.');

    await editor.getByLabel('Prix (€ par mois)').fill('8');
    await editor.getByLabel('Récompenses (une par ligne)').fill('Le croquis du mois\nUn vote sur les prochains dessins');
    await editor.getByText('Palier populaire').click();
    await editor.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(editor).toBeHidden();

    const card = page.getByRole('article', { name: 'Atelier' });
    await expect(card.getByText('POPULAIRE')).toBeVisible();
    await expect(card.getByText('8 €')).toBeVisible();
    await expect(page.getByRole('button', { name: /Choisir le palier/ })).toHaveCount(0); // the owner edits, never subscribes

    await page.getByRole('button', { name: 'Modifier le palier Atelier' }).click();
    const edit = page.getByRole('dialog', { name: 'Modifier le palier' });
    await edit.getByLabel('Nom du palier').fill('Atelier plus');
    await edit.getByRole('button', { name: 'Enregistrer' }).click();
    const renamed = page.getByRole('article', { name: 'Atelier plus' });
    await expect(renamed).toBeVisible();

    // Self-subscription is refused by the server too.
    const me = await (await page.request.get(`${API}/profiles/${OWNER_SLUG}`)).json();
    const own = await (await page.request.get(`${API}/support/tiers?scope=profile&id=${me.userId}`)).json();
    expect(own.canEdit).toBe(true);
    const self = await page.request.post(`${API}/subscriptions`, { data: { scope: 'profile', scopeId: me.userId, tierId: own.tiers[0].id, withdrawalWaiver: true } });
    expect(self.status()).toBe(403);

    // Two-step delete.
    await renamed.getByRole('button', { name: 'Supprimer' }).click();
    await renamed.getByRole('button', { name: 'Supprimer le palier' }).click();
    await expect(page.getByText("Aucun palier proposé pour l'instant.")).toBeVisible();
  });

  test('MR1-E4 a non-owner cannot edit tiers (server-side)', async ({ page }) => {
    await login(page, FAN);
    const work = await (await page.request.get(`${API}/works/${WORK}`)).json();
    const res = await page.request.post(`${API}/support/tiers`, {
      data: { scope: 'project', scopeId: work.id, name: 'Pirate', priceCents: 100, perks: [], popular: false },
    });
    expect(res.status()).toBe(403);
  });

  test('MR1-E5 responsive: no horizontal overflow at 375 / 768 / 1280', async ({ page }) => {
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/soutenir/oeuvre/${WORK}`);
      await expect(page.getByRole('article', { name: 'Mécène' })).toBeVisible();
      expect(await noHorizontalOverflow(page)).toBe(true);
    }
  });
});
