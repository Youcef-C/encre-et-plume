/**
 * PE-4 · Proposer un contrat. API mocked (page.route), like pe3-shortlist.spec.ts.
 * The editor proposes from the radar and tracks it; the talent negotiates and signs from Mes contrats.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const TALENT = {
  creatorId: 't1', slug: 'yuki-moreau', name: 'Yuki Moreau', avatar: null, role: 'dessinateur', city: 'Lyon',
  abonnes: 1240, growth30d: 38, completedWorks: 3, editorialCompatibility: 91, shortlisted: false,
};
const AT = '2026-12-01T10:00:00.000Z';
const CONTRACT = {
  id: 'c1', houseName: 'Maison Kodama',
  editor: { id: 'e1', name: 'Kana', slug: 'kana', avatar: null },
  talent: { id: 't1', name: 'Yuki Moreau', slug: 'yuki-moreau', avatar: null },
  terms: { scope: 'Les Marées, tomes 1 à 3', contractType: 'edition', amountCents: 300000, royaltyPct: 8.5, message: 'Votre trait nous parle.' },
  status: 'proposed', createdAt: AT, signedAt: null,
  history: [{ status: 'proposed', at: AT, side: 'editor' }],
  work: null, cosigners: [], // CS-11
};
const list = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

async function signedInAs(page: Page, role: 'editor' | 'utilisateur') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: role === 'editor' ? 'e1' : 't1', email: 'x@example.com', displayName: role === 'editor' ? 'Kana' : 'Yuki Moreau', role, verified: true,
        createdAt: new Date().toISOString(), slug: role === 'editor' ? 'kana' : 'yuki-moreau', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('the editor proposes a contract from the radar and sees it in the tracker', async ({ page }) => {
  await signedInAs(page, 'editor');
  await page.route(`${API}/editeur/talents?**`, (route) => route.fulfill({ json: list([TALENT]) }));
  let body: unknown = null;
  await page.route(`${API}/editeur/contracts`, (route) => {
    body = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { ...CONTRACT, conversationId: 'conv-1' } });
  });
  await page.route(`${API}/editeur/contracts?**`, (route) => route.fulfill({ json: list([CONTRACT]) }));

  await page.goto('/espace-editeur/talents');
  await page.getByRole('button', { name: 'Proposer un contrat, Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Proposition de contrat, Yuki Moreau' });
  await expect(dialog.getByRole('button', { name: 'Envoyer la proposition' })).toBeDisabled();
  await dialog.getByLabel('Objet du contrat').fill('Les Marées, tomes 1 à 3');
  await dialog.getByLabel('Montant garanti (€)').fill('3000');
  await dialog.getByLabel("Droits d'auteur (%)").fill('8,5');
  await dialog.getByLabel('Message').fill('Votre trait nous parle.');
  await dialog.getByRole('button', { name: 'Envoyer la proposition' }).click();
  await expect(dialog.getByText('Proposition envoyée à Yuki Moreau.')).toBeVisible();
  expect(body).toEqual({
    talentId: 't1',
    terms: { scope: 'Les Marées, tomes 1 à 3', contractType: 'edition', amountCents: 300000, royaltyPct: 8.5, message: 'Votre trait nous parle.' },
  });

  await dialog.getByRole('link', { name: 'Voir les contrats' }).click();
  await expect(page).toHaveURL(/\/espace-editeur\/contrats$/);
  await expect(page.getByRole('heading', { name: 'Contrats proposés' })).toBeVisible();
  await expect(page.getByText('Proposé', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Historique' })).toContainText('Proposé le 1 déc. 2026 par Maison Kodama');
  await expect(page.getByRole('button', { name: /Signer/ })).toHaveCount(0);
});

test('a failed send keeps the modal open with the inline error', async ({ page }) => {
  await signedInAs(page, 'editor');
  await page.route(`${API}/editeur/talents?**`, (route) => route.fulfill({ json: list([TALENT]) }));
  await page.route(`${API}/editeur/contracts`, (route) =>
    route.fulfill({ status: 409, json: { statusCode: 409, message: 'Une proposition est déjà en cours avec cette personne.' } }),
  );
  await page.goto('/espace-editeur/talents');
  await page.getByRole('button', { name: 'Proposer un contrat, Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Proposition de contrat, Yuki Moreau' });
  await dialog.getByLabel('Objet du contrat').fill('Les Marées');
  await dialog.getByLabel('Montant garanti (€)').fill('3000');
  await dialog.getByRole('button', { name: 'Envoyer la proposition' }).click();
  await expect(dialog.getByRole('alert')).toContainText("Échec de l'envoi de la proposition.");
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('the talent negotiates, then signs through the confirmation step', async ({ page }) => {
  await signedInAs(page, 'utilisateur');
  let current: Record<string, unknown> = CONTRACT;
  const moves: unknown[] = [];
  await page.route(`${API}/me/contracts?**`, (route) => route.fulfill({ json: list([current]) }));
  await page.route(`${API}/me/contracts/c1`, (route) => {
    const { status } = route.request().postDataJSON() as { status: string };
    moves.push(status);
    current = {
      ...current, status, signedAt: status === 'signed' ? AT : null,
      history: [...(current['history'] as unknown[]), { status, at: AT, side: 'talent' }],
    };
    return route.fulfill({ json: current });
  });

  await page.goto('/contrats');
  await expect(page.getByRole('heading', { name: 'Mes contrats' })).toBeVisible();
  await expect(page.getByText('Votre trait nous parle.')).toBeVisible();
  await page.getByRole('button', { name: 'Négocier' }).click();
  await expect(page.getByText('En négociation', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Signer' }).click();
  await expect(page.getByText('En signant, vous acceptez les termes ci-dessus.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmer la signature' }).click();
  await expect(page.getByText('Signé', { exact: true })).toBeVisible();
  expect(moves).toEqual(['negotiation', 'signed']);
});

test('the talent signs a fresh proposal directly, without negotiating first (owner 2026-12-15)', async ({ page }) => {
  await signedInAs(page, 'utilisateur');
  let current: Record<string, unknown> = CONTRACT;
  const moves: unknown[] = [];
  await page.route(`${API}/me/contracts?**`, (route) => route.fulfill({ json: list([current]) }));
  await page.route(`${API}/me/contracts/c1`, (route) => {
    const { status } = route.request().postDataJSON() as { status: string };
    moves.push(status);
    current = { ...current, status, signedAt: AT, history: [...(current['history'] as unknown[]), { status, at: AT, side: 'talent' }] };
    return route.fulfill({ json: current });
  });

  await page.goto('/contrats');
  await page.getByRole('button', { name: 'Signer' }).click();
  await page.getByRole('button', { name: 'Confirmer la signature' }).click();
  await expect(page.getByText('Signé', { exact: true })).toBeVisible();
  expect(moves).toEqual(['signed']);
});
