/**
 * AD-2 · the person who filed a report hears the decision once staff close it (in-app, the decision only).
 * Real backend: MC10_FRESH reports the seeded « lames-de-brume », the seeded maintainer (redaction@…) dismisses
 * it through the API, then the reporter reads the notice in the inbox. Written but not run by the stream.
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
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

test('AD2-N1: a dismissed report tells its reporter, without the internal note', async ({ page, browser }) => {
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  const work = await (await page.request.get(`${API}/works/lames-de-brume`)).json();
  const created = await page.request.post(`${API}/reports`, { data: { targetType: 'work', targetId: work.id, reason: 'autre', details: 'Vérification AD-2.' } });
  expect(created.ok()).toBe(true);
  const { reportId } = await created.json();

  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await login(staff, 'redaction@seed.encre-et-plume.local');
  const decided = await staff.request.patch(`${API}/admin/reports/${reportId}`, { data: { action: 'dismiss', note: 'Note interne, jamais montrée' } });
  expect(decided.ok()).toBe(true);
  await staffContext.close();

  await page.goto('/notifications');
  await expect(page.getByText(/Votre signalement sur « .+ » a été examiné : l'équipe éditoriale n'a pas relevé de manquement aux règles\./).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Note interne, jamais montrée')).toHaveCount(0);
});
