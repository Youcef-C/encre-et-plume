/**
 * PUB-7 — Contest participation. Real backend + seeded dev DB (apps/api/prisma/seed.js): the open
 * « Prix du jeune mangaka 2026 » with public voting, an entry by Yuki (illustration « Pluie de Néons »)
 * that carries one jury comment visible to her and one internal note. The vote test ends by removing
 * its vote so the suite leaves the seed state unchanged. Nothing here submits a new entry (one per
 * account, and the seed accounts already hold the entries); the closed and results states are covered
 * by the unit tests.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const PASSWORD = 'password123';
const YUKI_EMAIL = 'yuki.moreau@seed.encre-et-plume.local';
const HUGO_EMAIL = 'hugo.d@seed.encre-et-plume.local';
const CONTEST = '00000000-0000-7000-8000-000000000101';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

test.describe('PUB-7 contest participation', () => {
  test('the list links to the contest, which shows deadline, entry count, prizes and entries to a visitor', async ({ page }) => {
    await page.goto('/concours');
    await expect(page.getByRole('heading', { level: 1, name: 'Concours' })).toBeVisible();
    await page.getByRole('link', { name: /Participer au concours Prix du jeune mangaka 2026/ }).click();
    await expect(page).toHaveURL(new RegExp(`/concours/${CONTEST}$`));
    await expect(page.getByRole('heading', { level: 1, name: /Prix du jeune mangaka 2026/ })).toBeVisible();
    await expect(page.getByText(/Clôture dans \d+ j/).first()).toBeVisible();
    await expect(page.getByText(/participations? reçues?/).first()).toBeVisible();
    await expect(page.getByText('Récompenses')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Participations' }).getByText('Pluie de Néons')).toBeVisible();
    // Visitor: sign-in prompt, and a vote click goes to sign in.
    await expect(page.getByRole('link', { name: /Se connecter pour participer/ })).toBeVisible();
    await page.getByRole('button', { name: /Voter pour/ }).first().click();
    await expect(page).toHaveURL(/\/connexion/);
  });

  test('the feedback endpoint needs a session', async ({ request }) => {
    const res = await request.get(`${API}/contests/${CONTEST}/entries/00000000-0000-7000-8000-0000000000ff/feedback`);
    expect(res.status()).toBe(401);
  });

  test('an entrant votes for nobody on their own entry and reads only the released feedback', async ({ page }) => {
    await login(page, YUKI_EMAIL);
    await page.goto(`/concours/${CONTEST}`);
    await expect(page.getByText('Votre participation est enregistrée')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Voter pour Pluie de Néons' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Mes retours' }).click();
    await expect(page.getByText(/contraste très maîtrisé/)).toBeVisible();
    await expect(page.getByText(/Note interne/)).toHaveCount(0);
  });

  test('AD-9 (owner 2026-12-15): an entrant withdraws their entry in two steps (the DELETE is mocked: the seed keeps it)', async ({ page }) => {
    await login(page, YUKI_EMAIL);
    let withdrawn = false;
    await page.route(`${API}/contests/${CONTEST}/entries/*`, (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      withdrawn = true;
      return route.fulfill({ status: 204, body: '' });
    });
    await page.goto(`/concours/${CONTEST}`);
    await page.getByRole('button', { name: 'Retirer la participation, Pluie de Néons' }).click();
    await expect(page.getByText('La participation, ses votes et les retours du jury seront supprimés.')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmer le retrait' }).click();
    await expect(page.getByText('Participation retirée.')).toBeVisible();
    expect(withdrawn).toBe(true);
  });

  test("F-14 (owner 2026-12-15): an erased participant's entry stays, under « Utilisateur supprimé » with no profile link (entries mocked)", async ({ page }) => {
    await page.route(`${API}/contests/${CONTEST}/entries`, (route) =>
      route.fulfill({
        json: {
          items: [{
            id: '00000000-0000-7000-8000-0000000000e1', participant: { id: '00000000-0000-7000-8000-0000000000a1', name: 'Utilisateur supprimé', slug: null, avatar: null },
            submission: { type: 'work', id: 'w', title: 'Ciel de cendre', image: null, href: '/oeuvre/ciel-de-cendre', likes: 2 },
            votes: 1, hasVoted: false, isOwn: false, canWithdraw: false, rank: null,
          }],
          nextCursor: null,
        },
      }),
    );
    await page.goto(`/concours/${CONTEST}`);
    const entries = page.getByRole('list', { name: 'Participations' });
    await expect(entries.getByText('Utilisateur supprimé')).toBeVisible();
    await expect(entries.getByRole('link', { name: 'Utilisateur supprimé' })).toHaveCount(0);
  });

  test('a member votes and removes the vote, the tally follows', async ({ page }) => {
    await login(page, HUGO_EMAIL);
    await page.goto(`/concours/${CONTEST}`);
    const vote = page.getByRole('button', { name: 'Voter pour Pluie de Néons' });
    await expect(vote).toHaveAttribute('aria-pressed', 'false');
    await vote.click();
    const voted = page.getByRole('button', { name: 'Retirer mon vote pour Pluie de Néons' });
    await expect(voted).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Retirer mon vote pour Pluie de Néons' })).toBeVisible();
    await page.getByRole('button', { name: 'Retirer mon vote pour Pluie de Néons' }).click();
    await expect(page.getByRole('button', { name: 'Voter pour Pluie de Néons' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('a member who has not entered sees the participation form or what to publish first; an unknown contest is a 404 page', async ({ page }) => {
    await login(page, HUGO_EMAIL);
    await page.goto(`/concours/${CONTEST}`);
    await expect(
      page.getByText('Publiez une œuvre ou une illustration pour pouvoir participer.').or(page.getByRole('button', { name: /Participer au concours/ })),
    ).toBeVisible();
    await page.goto('/concours/00000000-0000-7000-8000-0000000000ff');
    await expect(page.getByRole('heading', { name: 'Concours introuvable' })).toBeVisible();
  });
});
