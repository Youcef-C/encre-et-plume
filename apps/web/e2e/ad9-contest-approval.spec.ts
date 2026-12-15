/**
 * AD-9 « Approuver »: an editor's contest waits in « En attente » until the staff approve it (it goes live) or refuse it
 * with a reason (back to the editor's draft). API mocked (page.route), like ad9-contest-administration.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ID = '55555555-5555-4555-8555-555555555555';
const CONTEST = {
  id: ID, title: 'Prix Tsubaki du premier chapitre', theme: 'Premier chapitre', description: null, rules: null, contentTypes: ['manga'], lengthTypes: [], genres: [],
  level: 'ouvert', participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ["1re place : un contrat d'édition"], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, publicWeight: 0,
  state: 'pending', submittedAt: '2026-12-14T09:00:00Z', rejectionReason: null, publishedAt: null, resultsPublishedAt: null, entryCount: 0, owner: 'Maison Tsubaki',
};

async function as(page: Page, role: 'admin' | 'maintainer' | 'editor') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 's1', email: 'staff@example.com', displayName: 'Sam', role, verified: role === 'editor',
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/admin/contests/counts`, (r) => r.fulfill({ json: { pending: 1 } }));
  await page.route(`${API}/contests/${ID}/judging/entries**`, (r) => r.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(`${API}/contests/${ID}/reviewers`, (r) => r.fulfill({ json: { items: [], entryCount: 0, owner: { name: 'Maison Tsubaki', scored: 0 }, canManage: true } }));
}

test('the Concours tab counts the queue; « En attente » lists it', async ({ page }) => {
  await as(page, 'maintainer');
  const queries: string[] = [];
  await page.route(`${API}/admin/contests**`, (route) => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { items: [CONTEST], nextCursor: null } });
  });
  await page.goto('/admin/concours');
  await expect(page.getByRole('link', { name: 'Concours 1 à traiter' })).toBeVisible();
  await page.getByRole('button', { name: 'En attente' }).click();
  await expect.poll(() => queries.at(-1)).toBe('?status=pending');
  await expect(page.getByRole('link', { name: 'Prix Tsubaki du premier chapitre' })).toBeVisible();
});

test('staff approve a pending contest, or refuse it with a reason', async ({ page }) => {
  await as(page, 'admin');
  const sent: unknown[] = [];
  let state = 'pending';
  await page.route(`${API}/admin/contests/${ID}`, (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as { status: string };
      sent.push(body);
      state = body.status === 'approve' ? 'live' : 'draft';
    }
    return route.fulfill({ json: { ...CONTEST, state, ...(state === 'live' ? { publishedAt: new Date().toISOString() } : {}) } });
  });
  await page.goto(`/admin/concours/${ID}`);
  await expect(page.getByText("En attente de l'approbation de l'équipe.")).toBeVisible();
  await page.getByRole('button', { name: 'Refuser' }).click();
  await expect(page.getByRole('button', { name: 'Confirmer le refus' })).toBeDisabled();
  await page.getByLabel('Motif du refus').fill('Les dates se chevauchent avec un autre prix.');
  await page.getByRole('button', { name: 'Confirmer le refus' }).click();
  await expect.poll(() => sent).toEqual([{ status: 'reject', reason: 'Les dates se chevauchent avec un autre prix.' }]);

  state = 'pending';
  await page.reload();
  await page.getByRole('button', { name: 'Approuver' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ status: 'approve', submittedAt: '2026-12-14T09:00:00Z' }); // the submission reviewed
  await expect(page.getByText('En cours')).toBeVisible();
});

test('a pending contest is frozen for its editor while the staff review it', async ({ page }) => {
  await as(page, 'editor');
  await page.route(`${API}/editeur/contests/${ID}`, (r) => r.fulfill({ json: { ...CONTEST, owner: undefined } }));
  await page.route(`${API}/editeur/contests/${ID}/entries**`, (r) => r.fulfill({ json: { items: [], nextCursor: null } }));
  await page.goto(`/espace-editeur/concours/${ID}`);
  await expect(page.getByText(/Il ne se modifie plus pendant l'examen/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Modifier' })).toHaveCount(0);
});

test('the editor sees the refusal reason on the draft and can submit again', async ({ page }) => {
  await as(page, 'editor');
  await page.route(`${API}/editeur/contests/${ID}`, (r) => r.fulfill({ json: { ...CONTEST, state: 'draft', submittedAt: null, rejectionReason: 'Les dates se chevauchent avec un autre prix.' } }));
  await page.route(`${API}/editeur/contests/${ID}/entries**`, (r) => r.fulfill({ json: { items: [], nextCursor: null } }));
  await page.goto(`/espace-editeur/concours/${ID}`);
  await expect(page.getByText("Refusé par l'équipe")).toBeVisible();
  await expect(page.getByText('Les dates se chevauchent avec un autre prix.')).toBeVisible();
  await expect(page.getByRole('button', { name: "Soumettre à l'approbation" })).toBeVisible();
});
