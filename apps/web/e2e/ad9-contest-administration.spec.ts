/**
 * AD-9 · Contest administration and judging. API mocked (page.route), like pe6-launch-contest.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ID = '22222222-2222-4222-8222-222222222222';

const CONTEST = {
  id: ID, title: 'Prix de la plateforme', theme: 'Regard neuf', description: null, rules: null, contentTypes: ['manga'], lengthTypes: [], genres: [],
  level: 'ouvert', participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ['1re place : une mise en avant'], judgingCriteria: ['Originalité'], scoreScale: 10, publicVoting: true, publicWeight: 30,
  state: 'live', publishedAt: '2026-12-01T00:00:00Z', resultsPublishedAt: null, entryCount: 1, owner: null,
};
const ENTRY = {
  id: '33333333-3333-4333-8333-333333333333', participant: { id: 'p1', name: 'Artiste', slug: 'artiste', avatar: null }, submission: { type: 'work', id: 'w1', title: 'Une ombre', href: '/oeuvre/une-ombre', image: null }, publicVotes: 2,
  accepted: true, rank: null, scores: null, myScores: null, comments: [], createdAt: '2026-12-02T00:00:00Z',
};

async function asStaff(page: Page, role: 'admin' | 'maintainer' = 'admin') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 's1', email: 'staff@example.com', displayName: 'Staff', role, verified: false,
        createdAt: new Date().toISOString(), slug: 'staff', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('staff list every contest, with the owner', async ({ page }) => {
  await asStaff(page, 'maintainer');
  await page.route(`${API}/admin/contests`, (route) =>
    route.fulfill({ json: { items: [CONTEST, { ...CONTEST, id: '44444444-4444-4444-8444-444444444444', title: 'Prix Tsubaki', owner: 'Maison Tsubaki' }], nextCursor: null } }),
  );
  await page.goto('/admin/concours');
  await expect(page.getByRole('link', { name: 'Prix de la plateforme' })).toBeVisible();
  await expect(page.getByText('Plateforme', { exact: true })).toBeVisible();
  await expect(page.getByText('Maison Tsubaki')).toBeVisible();
  await expect(page.getByRole('button', { name: '＋ Nouveau concours' })).toBeVisible();
});

test('staff close a contest, disqualify with a reason, appoint a juror and designate a winner', async ({ page }) => {
  await asStaff(page);
  let state = 'live';
  const calls: string[] = [];
  await page.route(`${API}/admin/contests/${ID}`, (route) => {
    if (route.request().method() === 'PATCH') { calls.push(JSON.stringify(route.request().postDataJSON())); state = 'closed'; }
    return route.fulfill({ json: { ...CONTEST, state } });
  });
  await page.route(`${API}/contests/${ID}/judging/entries**`, (route) => {
    if (route.request().method() === 'PATCH') { calls.push(JSON.stringify(route.request().postDataJSON())); return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ json: { items: [ENTRY], nextCursor: null } });
  });
  await page.route(`${API}/contests/${ID}/judging/ranking`, (route) => {
    if (route.request().method() === 'PUT') { calls.push(JSON.stringify(route.request().postDataJSON())); return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ json: { items: [{ entryId: ENTRY.id, participant: { id: 'p1', name: 'Artiste' }, title: 'Une ombre', juryScore: 80, publicVotes: 2, score: 71, rank: null }], publicWeight: 30, publicVoting: true, winnerCount: 1, truncated: false } });
  });
  await page.route(`${API}/contests/${ID}/reviewers`, (route) => {
    if (route.request().method() === 'POST') { calls.push(JSON.stringify(route.request().postDataJSON())); return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ json: { items: [], entryCount: 1, owner: { name: 'Staff', scored: 0 }, canManage: true } });
  });
  await page.route(`${API}/people/search**`, (route) =>
    route.fulfill({ json: { items: [{ userId: '55555555-5555-4555-8555-555555555555', slug: 'kenji', name: 'Kenji', avatarUrl: null, role: null, location: null, connectionState: 'none' }] } }),
  );

  await page.goto(`/admin/concours/${ID}`);
  await page.getByRole('button', { name: 'Clôturer' }).click();
  await expect(page.getByRole('button', { name: 'Publier les résultats' })).toBeVisible();
  expect(calls[0]).toBe('{"status":"close"}');

  await page.getByRole('button', { name: 'Disqualifier' }).click();
  await expect(page.getByRole('button', { name: 'Confirmer la disqualification' })).toBeDisabled();
  await page.getByLabel('Motif de la disqualification').fill('Hors sujet');
  await page.getByRole('button', { name: 'Confirmer la disqualification' }).click();
  await expect.poll(() => calls).toContain('{"accepted":false,"reason":"Hors sujet"}');

  // The jury panel can remount after the disqualification refetch and drop the typed text: retype until the result shows.
  await expect(async () => {
    await page.getByLabel('Désigner une personne du jury').fill('Ken');
    await expect(page.getByRole('button', { name: 'Ajouter Kenji au jury' })).toBeVisible({ timeout: 2000 });
  }).toPass();
  await page.getByRole('button', { name: 'Ajouter Kenji au jury' }).click();
  await expect.poll(() => calls).toContain('{"accountId":"55555555-5555-4555-8555-555555555555"}');

  await page.getByRole('button', { name: 'Attribuer une place à Une ombre' }).click();
  await expect.poll(() => calls).toContain('{"ranks":[{"entryId":"33333333-3333-4333-8333-333333333333","rank":1}]}');
});
