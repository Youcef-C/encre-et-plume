/**
 * PUB-2 — comments on an illustration. Real backend and the seeded gallery; MC10_FRESH posts (a fixture no
 * other spec shares). Written but not run by the stream (ports are shared).
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'),
);

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function firstIllustrationId(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const res = await request.get('http://localhost:3001/illustrations');
  const body = (await res.json()) as { items: { id: string }[] };
  return body.items[0].id;
}

test('PUB2-E0: reading is public, posting needs a session', async ({ request }) => {
  const id = await firstIllustrationId(request);
  expect((await request.get(`http://localhost:3001/comments?targetType=illustration&targetId=${id}`)).status()).toBe(200);
  expect((await request.post('http://localhost:3001/comments', { data: {} })).status()).toBe(401);
});

test('PUB2-E1: a visitor reads the thread and is invited to sign in', async ({ page, request }) => {
  const id = await firstIllustrationId(request);
  await page.goto(`/illustration/${id}`);
  await expect(page.getByRole('heading', { name: /Commentaires/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connectez-vous' })).toBeVisible();
});

test('PUB2-E2: a member comments, replies, hearts and reaches the report flow', async ({ page, request }) => {
  const id = await firstIllustrationId(request);
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  await page.goto(`/illustration/${id}`);

  const text = `Magnifique travail ${Date.now()}`;
  await page.getByLabel('Ajouter un commentaire').fill('   ');
  await expect(page.getByRole('button', { name: 'Publier' })).toBeDisabled();
  await page.getByLabel('Ajouter un commentaire').fill(text);
  await page.getByRole('button', { name: 'Publier' }).click();
  await expect(page.getByText(text)).toBeVisible();

  const item = page.getByRole('listitem').filter({ hasText: text });
  await item.getByRole('button', { name: 'Répondre' }).click();
  await item.getByLabel(/Répondre à/).fill('Merci à moi-même');
  await item.getByRole('button', { name: 'Publier' }).click();
  await expect(page.getByText('Merci à moi-même')).toBeVisible();

  const heart = item.getByRole('button', { name: /Aimer le commentaire/ }).first();
  await heart.click();
  await expect(item.getByRole('button', { name: /Retirer le j'aime/ }).first()).toHaveAttribute('aria-pressed', 'true');

  // Someone else's comment (the seeded thread) can be reported.
  await page.getByRole('button', { name: /Actions sur le commentaire de/ }).first().click();
  await page.getByRole('menuitem', { name: 'Signaler' }).click();
  await expect(page.getByRole('dialog', { name: 'Signaler' })).toBeVisible();
});

test('PUB2-E3 (F-14): replies under an erased author stay, under a « Commentaire supprimé » placeholder', async ({ page, request }) => {
  const id = await firstIllustrationId(request);
  const reply = { id: 'r1', authorId: 'u2', authorName: 'Léa Martin', authorSlug: 'lea-martin', authorAvatar: null, body: 'Merci pour ce partage', hidden: false, heartCount: 1, viewerHearted: false, createdAt: new Date().toISOString(), replies: [] };
  const gone = { ...reply, id: 'c1', authorId: '', authorName: 'Utilisateur supprimé', authorSlug: '', body: '', heartCount: 0, deleted: true, replies: [reply] };
  await page.route('http://localhost:3001/comments?**', (route) =>
    route.fulfill({ json: { items: [gone], total: 1, nextCursor: null, allowComments: true, canModerate: false } }),
  );
  await page.goto(`/illustration/${id}`);
  await expect(page.getByText('Commentaire supprimé')).toBeVisible();
  await expect(page.getByText('Merci pour ce partage')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Utilisateur supprimé' })).toHaveCount(0);
});
