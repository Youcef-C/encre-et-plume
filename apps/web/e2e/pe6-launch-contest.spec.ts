/**
 * PE-6 · Lancer un concours. API mocked (page.route), like pe5-trends.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const CONTEST = {
  id: '11111111-1111-4111-8111-111111111111', title: 'Prix du jeune mangaka', theme: 'Premiers pas', description: null, rules: null,
  contentTypes: ['manga'], lengthTypes: ['oneshot'], genres: [], level: 'ouvert', participation: 'solo', maxTeamSize: null, startAt: null,
  deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1, prizes: ['1re place : une rencontre éditoriale'],
  judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, state: 'draft', publishedAt: null, resultsPublishedAt: null, entryCount: 0,
};

async function asEditor(page: Page) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'kana@example.com', displayName: 'Kana', role: 'editor', verified: true,
        createdAt: new Date().toISOString(), slug: 'kana', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('launches a contest as a draft, then submits it for the staff\'s approval (AD-9)', async ({ page }) => {
  await asEditor(page);
  let created: Record<string, unknown> | null = null;
  await page.route(`${API}/editeur/contests`, (route) => {
    if (route.request().method() === 'POST') {
      created = route.request().postDataJSON();
      return route.fulfill({ json: CONTEST });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.route(`${API}/editeur/contests/${CONTEST.id}`, (route) => route.fulfill({ json: CONTEST }));
  await page.route(`${API}/editeur/contests/${CONTEST.id}/entries**`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(`${API}/editeur/contests/${CONTEST.id}/publish`, (route) =>
    route.fulfill({ json: { ...CONTEST, state: 'pending', submittedAt: new Date().toISOString() } }),
  );

  await page.goto('/espace-editeur/concours');
  await expect(page.getByText("Vous n'avez pas encore lancé de concours.")).toBeVisible();
  await page.getByRole('button', { name: 'Lancer un concours' }).click();
  await page.getByLabel('Titre').fill('Prix du jeune mangaka');
  await page.getByLabel('Thème').fill('Premiers pas');
  await page.getByLabel('Date limite').fill('2027-03-01');
  await page.getByLabel('Récompense, 1re place').fill('une rencontre éditoriale');
  await page.getByRole('button', { name: 'Créer le brouillon' }).click();

  await expect(page.getByRole('heading', { name: 'Prix du jeune mangaka' })).toBeVisible();
  expect(created).toMatchObject({ title: 'Prix du jeune mangaka', prizes: ['1re place : une rencontre éditoriale'] });
  await expect(page.getByText("Aucune participation pour l'instant.")).toBeVisible();
  await page.getByRole('button', { name: "Soumettre à l'approbation" }).click();
  await expect(page.getByText(/En attente d'approbation/)).toBeVisible();
});
