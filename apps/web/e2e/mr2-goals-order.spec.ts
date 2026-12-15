/**
 * MR-2 « Objectifs de financement »: the owner reorders goals with « Monter » / « Descendre » (the backend `order`).
 * Fixture: e2e-seed.js MR1_OWNER, a creator with no goal, writes goals on their own profile (as mr2-objectifs.spec.ts).
 * The goal-reached notice is covered by the API unit suites (it needs a paid provider event).
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER = 'qa_e2e_mr1_owner@test.com';
const OWNER_SLUG = 'e2e-mr1-owner';
const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

test('MR2-O1 the owner moves a goal up and down; the order survives a reload', async ({ page }) => {
  await login(page, OWNER);
  const me = (await (await page.context().request.get(`${API}/auth/me`)).json()) as { id: string };
  const tag = Date.now();
  const titles = [`Atelier ${tag}`, `Salon ${tag}`];
  for (const title of titles) {
    const res = await page.context().request.post(`${API}/support/goals`, { data: { scope: 'profile', scopeId: me.id, title, description: '', targetCents: 9000 } });
    expect(res.ok()).toBe(true);
  }
  await page.goto(`/soutenir/profil/${OWNER_SLUG}`);
  const section = page.getByRole('region', { name: 'Objectifs de financement' });
  const order = () => section.getByRole('heading', { level: 3 }).allTextContents();
  await expect.poll(async () => (await order()).filter((t) => t.endsWith(String(tag)))).toEqual(titles);

  await section.getByRole('button', { name: `Monter l'objectif ${titles[1]}` }).click();
  await expect.poll(async () => (await order()).filter((t) => t.endsWith(String(tag)))).toEqual([titles[1], titles[0]]);
  await page.reload();
  await expect.poll(async () => (await order()).filter((t) => t.endsWith(String(tag)))).toEqual([titles[1], titles[0]]);
  await section.getByRole('button', { name: `Descendre l'objectif ${titles[1]}` }).click();
  await expect.poll(async () => (await order()).filter((t) => t.endsWith(String(tag)))).toEqual(titles);

  // Clean up: the profile's goal list is bounded.
  for (const title of titles) {
    const card = section.getByRole('article').filter({ hasText: title });
    await card.getByRole('button', { name: `Supprimer l'objectif ${title}` }).click();
    await card.getByRole('button', { name: "Supprimer l'objectif" }).click();
    await expect(section.getByText(title)).toHaveCount(0);
  }
});
