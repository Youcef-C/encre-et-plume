/**
 * AD-11 · « Surveillance des messages » (admin + maintainer, read-only). The API is mocked (page.route), like the
 * other admin specs; the role gate, the participants-only bypass and the action-log write are the API's (jest).
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const account = (role: string) => ({
  id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
  createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
  needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
});
const as = (page: Page, role: string) => page.route('**/auth/me', (route) => route.fulfill({ json: account(role) }));

const conv = (over: Record<string, unknown> = {}) => ({
  id: 'c-dm', type: 'dm', name: null,
  participants: [{ id: 'u9', displayName: 'Yuki Moreau' }, { id: 'u7', displayName: 'Léa Martin' }],
  participantCount: 2, project: null, lastMessageAt: '2026-12-14T10:00:00.000Z', messageCount: 2, ...over,
});
const SALON = conv({ id: 'c-salon', type: 'salon', name: 'Le Comptoir', participants: [], participantCount: 312, messageCount: 900 });
const THREAD = {
  conversation: conv(),
  items: [
    { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', body: 'Tu as vu la planche ?', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: null },
    { id: 'm2', senderId: 'u7', senderName: 'Léa Martin', body: 'Oui, la voici.', attachments: [{ mediaId: 'med-2', name: 'script.pdf', kind: 'document', url: 'https://cdn.example.test/signed/script.pdf' }], createdAt: '2026-12-14T10:00:00.000Z', editedAt: null },
  ],
  page: 1, pageSize: 50, total: 2,
};

async function mockOversight(page: Page) {
  await page.route(`${API}/admin/conversations?**`, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: url.searchParams.get('type') === 'salon'
        ? { items: [SALON], page: 1, pageSize: 20, total: 1, person: null }
        : { items: [conv(), conv({ id: 'c-proj', type: 'group', project: { id: 'p1', title: 'Lames de Brume' }, messageCount: 40 })], page: 1, pageSize: 20, total: 2, person: { id: 'u9', displayName: 'Yuki Moreau' } },
    });
  });
  await page.route(`${API}/admin/conversations/c-dm/messages**`, (route) => route.fulfill({ json: THREAD }));
  await page.route(`${API}/admin/action-log/people**`, (route) => route.fulfill({ json: { items: [{ id: 'u9', displayName: 'Yuki Moreau', slug: 'yuki', role: 'utilisateur' }] } }));
}

test('a maintainer finds a person, opens one of their conversations and reads it, read-only', async ({ page }) => {
  await as(page, 'maintainer');
  await mockOversight(page);
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Surveillance des messages' }).click();
  await expect(page).toHaveURL(/\/admin\/messages$/);
  await expect(page.getByRole('link', { name: /Le Comptoir/ })).toHaveAttribute('href', '/admin/messages/c-salon');

  await page.getByLabel('Rechercher une personne').fill('Yuki');
  await page.getByRole('link', { name: /Yuki Moreau/ }).click();
  await expect(page).toHaveURL(/\/admin\/messages\/personne\/u9$/);
  await expect(page.getByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Conversations' })).toContainText('Projet : Lames de Brume');

  await page.getByRole('link', { name: /Yuki Moreau, Léa Martin.*Privé/ }).click();
  await expect(page).toHaveURL(/\/admin\/messages\/c-dm$/);
  await expect(page.getByRole('note')).toContainText('Lecture seule');
  const log = page.getByRole('log', { name: 'Messages de la conversation' });
  await expect(log.getByRole('listitem').first()).toContainText('Tu as vu la planche ?');
  await expect(log.getByRole('link', { name: 'script.pdf' })).toHaveAttribute('href', 'https://cdn.example.test/signed/script.pdf');
  await expect(page.getByRole('textbox')).toHaveCount(0); // no composer
});

test('a profile report jumps to the reported person’s conversations', async ({ page }) => {
  await as(page, 'maintainer');
  await mockOversight(page);
  const report = { id: 'r2', targetType: 'profile', targetTitle: 'Yuki Moreau', targetOwnerName: null, reason: 'autre', status: 'queued', createdAt: '2026-12-14T08:00:00.000Z' };
  await page.route(`${API}/admin/reports/counts**`, (route) => route.fulfill({ json: { a_traiter: 1, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/reports?**`, (route) => route.fulfill({ json: { items: [report], total: 1, page: 1, pageSize: 20 } }));
  await page.route(`${API}/admin/reports/r2`, (route) =>
    route.fulfill({
      json: { ...report, targetId: 'u9', targetPath: '/yuki', details: 'Messages insistants', reporterName: 'Léa Martin', resolvedByName: null, resolvedAt: null, resolutionNote: null, targetStatus: null, targetBanned: false, history: [] },
    }),
  );
  await page.goto('/admin/signalements');
  await page.getByRole('button', { name: /Examiner, Profil/ }).click();
  await page.getByRole('dialog', { name: 'Examiner le signalement' }).getByRole('link', { name: 'Lire ses conversations' }).click();
  await expect(page).toHaveURL(/\/admin\/messages\/personne\/u9$/);
  await expect(page.getByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeVisible();
});

test('a member never reaches the section (the console gate; the API answers 403 anyway)', async ({ page }) => {
  await as(page, 'utilisateur');
  await page.goto('/admin/messages');
  await expect(page.getByRole('heading', { name: 'Surveillance des messages' })).toHaveCount(0);
});

for (const width of [375, 768]) {
  test(`the thread reflows without horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await as(page, 'admin');
    await mockOversight(page);
    await page.goto('/admin/messages/c-dm');
    await expect(page.getByRole('log', { name: 'Messages de la conversation' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
