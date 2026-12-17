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

test('the brief carries the house banner, an existing announcement article and the jury (PE-6)', async ({ page }) => {
  await asEditor(page);
  let created: Record<string, unknown> | null = null;
  const jurors: string[] = [];
  await page.route(`${API}/editeur/contests`, (route) => {
    if (route.request().method() === 'POST') {
      created = route.request().postDataJSON();
      return route.fulfill({ json: CONTEST });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.route(`${API}/admin/articles?**`, (route) =>
    route.fulfill({ json: { items: [{ id: 'a1a1a1a1-1111-4111-8111-111111111111', title: 'Le prix est lancé', category: 'concours', status: 'pending_review', rejected: false, author: { id: 'e1', displayName: 'Kana' }, contest: null, publishedAt: null, scheduledAt: null, updatedAt: new Date().toISOString() }], total: 1, page: 1, size: 100 } }),
  );
  await page.route(`${API}/people/search?**`, (route) => route.fulfill({ json: { items: [{ userId: 'b2b2b2b2-2222-4222-8222-222222222222', slug: 'mina', name: 'Mina Sato', avatarUrl: null, role: null, location: null, connectionState: 'none' }] } }));
  await page.route(`${API}/contests/${CONTEST.id}/reviewers`, (route) => {
    // The detail page reads the jury (GET) too; only an appointment (POST) is recorded.
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [], entryCount: 0, owner: null, canManage: true } });
    jurors.push((route.request().postDataJSON() as { accountId: string }).accountId);
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route(`${API}/editeur/contests/${CONTEST.id}`, (route) => route.fulfill({ json: CONTEST }));
  await page.route(`${API}/editeur/contests/${CONTEST.id}/entries**`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));

  await page.goto('/espace-editeur/concours');
  await page.getByRole('button', { name: 'Lancer un concours' }).click();
  await page.getByLabel('Titre').fill('Prix du jeune mangaka');
  await page.getByLabel('Thème').fill('Premiers pas');
  await page.getByLabel('Date limite').fill('2027-03-01');
  await page.getByLabel('Récompense, 1re place').fill('une rencontre éditoriale');
  await page.getByText('Présenter le concours sous la bannière de ma maison').click();
  await page.getByRole('combobox', { name: "Article d'annonce" }).click();
  await page.getByRole('option', { name: 'Lier un article existant' }).click();
  await page.getByRole('combobox', { name: 'Article à lier' }).click();
  await page.getByRole('option', { name: 'Le prix est lancé' }).click();
  await page.getByLabel('Ajouter une personne au jury').fill('Mina');
  await page.getByRole('button', { name: 'Ajouter Mina Sato au jury' }).click();
  await page.getByRole('button', { name: 'Créer le brouillon' }).click();

  await expect(page.getByRole('heading', { name: 'Prix du jeune mangaka' })).toBeVisible();
  expect(created).toMatchObject({ branded: true, articleId: 'a1a1a1a1-1111-4111-8111-111111111111' });
  expect(jurors).toEqual(['b2b2b2b2-2222-4222-8222-222222222222']);
});
