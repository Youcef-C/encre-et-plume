/**
 * AD-5 · Comment and review moderation from the Signalements panel. API mocked (page.route), like ad2-reports.spec.ts.
 * The per-item controls on comments and reviews are covered by the CommentThread / ReviewsSection unit specs.
 */
import { test, expect } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const ITEM = { id: 'r1', targetType: 'comment', targetTitle: 'Commentaire de Aya', targetOwnerName: 'Aya', reason: 'autre', status: 'queued', createdAt: '2026-12-01T10:00:00.000Z' };
const DETAIL = { ...ITEM, targetId: 'c1', targetPath: '/illustration/i1', details: 'Insultes', reporterName: 'Sam', resolvedByName: null, resolvedAt: null, resolutionNote: null, targetStatus: 'visible', history: [] };

test('staff hide a reported comment, then restore it', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role: 'maintainer', verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/admin/reports/counts`, (route) => route.fulfill({ json: { a_traiter: 1, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/reports?**`, (route) => route.fulfill({ json: { items: [ITEM], total: 1, page: 1, pageSize: 20 } }));
  const sent: unknown[] = [];
  let current = DETAIL;
  await page.route(`${API}/admin/reports/r1`, async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      sent.push(body);
      current = body.action === 'restore' ? { ...current, targetStatus: 'visible' } : { ...current, status: 'resolved', targetStatus: 'hidden' };
    }
    return route.fulfill({ json: current });
  });

  await page.goto('/admin/signalements');
  await page.getByRole('button', { name: /Examiner, Commentaire/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Examiner le signalement' });
  await dialog.getByRole('button', { name: 'Masquer le contenu' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible(); // a note is required
  await dialog.getByLabel('Note interne').fill('Insultes');
  await dialog.getByRole('button', { name: 'Masquer le contenu' }).click();
  await expect(dialog.getByRole('button', { name: 'Rétablir le contenu' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Rétablir le contenu' }).click();
  await expect.poll(() => sent).toEqual([{ action: 'hide', note: 'Insultes' }, { action: 'restore' }]);
});
