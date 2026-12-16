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
  participantCount: 2, project: null, createdAt: '2026-12-01T10:00:00.000Z', lastMessageAt: '2026-12-14T10:00:00.000Z', messageCount: 2, ...over,
});
const SALON = conv({ id: 'c-salon', type: 'salon', name: 'Le Comptoir', participants: [], participantCount: 312, messageCount: 900 });
const THREAD = {
  conversation: conv(),
  items: [
    { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', body: 'Tu as vu la planche ?', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: null, replyTo: null, share: null },
    {
      id: 'm2', senderId: 'u7', senderName: 'Léa Martin', body: 'Oui, la voici.', attachments: [{ mediaId: 'med-2', name: 'script.pdf', kind: 'document', url: 'https://cdn.example.test/signed/script.pdf' }],
      createdAt: '2026-12-14T10:00:00.000Z', editedAt: null, replyTo: { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', excerpt: 'Tu as vu la planche ?', deleted: false }, share: null,
    },
    { id: 'm3', senderId: 'u9', senderName: 'Yuki Moreau', body: '', attachments: [], createdAt: '2026-12-14T10:05:00.000Z', editedAt: null, replyTo: null, share: { targetType: 'work', targetId: 'w1', title: 'Lames de Brume', url: '/oeuvre/lames-de-brume', imageUrl: null } },
  ],
  page: 1, pageSize: 50, total: 2,
};

async function mockOversight(page: Page, seen: URL[] = []) {
  await page.route(`${API}/admin/conversations?**`, (route) => {
    seen.push(new URL(route.request().url()));
    const url = new URL(route.request().url());
    return route.fulfill({
      json: url.searchParams.get('type') === 'salon'
        ? { items: [SALON], page: 1, size: 25, total: 1, person: null }
        : { items: [conv(), conv({ id: 'c-proj', type: 'group', project: { id: 'p1', title: 'Lames de Brume' }, messageCount: 40 })], page: 1, size: 25, total: 2, person: { id: 'u9', displayName: 'Yuki Moreau' } },
    });
  });
  await page.route(`${API}/admin/conversations/c-dm/messages**`, (route) => (seen.push(new URL(route.request().url())), route.fulfill({ json: THREAD })));
  await page.route(`${API}/admin/action-log/people**`, (route) => route.fulfill({ json: { items: [{ id: 'u9', displayName: 'Yuki Moreau', slug: 'yuki', role: 'utilisateur' }] } }));
}

test('a maintainer finds a person, states the motive, opens one of their conversations and reads it, read-only', async ({ page }) => {
  await as(page, 'maintainer');
  const seen: URL[] = [];
  await mockOversight(page, seen);
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Surveillance des messages' }).click();
  await expect(page).toHaveURL(/\/admin\/messages$/);
  await expect(page.getByRole('link', { name: /Le Comptoir/ })).toHaveAttribute('href', '/admin/messages/c-salon');

  await page.getByLabel('Rechercher une personne').fill('Yuki');
  await page.getByRole('link', { name: /Yuki Moreau/ }).click();
  await expect(page).toHaveURL(/\/admin\/messages\/personne\/u9$/);
  // RGPD art. 5.2: nothing personal is read before a motive is chosen.
  expect(seen.filter((u) => u.searchParams.get('participantId'))).toHaveLength(0);
  await page.getByRole('combobox', { name: 'Motif de la consultation' }).click();
  await page.getByRole('option', { name: 'Sécurité des personnes' }).click();
  await expect(page.getByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeVisible();
  expect(seen.at(-1)?.searchParams.get('motive')).toBe('securite');
  await expect(page.getByRole('region', { name: 'Conversations', exact: true })).toContainText('Projet : Lames de Brume');

  await page.getByRole('link', { name: /Yuki Moreau, Léa Martin/ }).first().click();
  await expect(page).toHaveURL(/\/admin\/messages\/c-dm\?motif=securite$/);
  await expect(page.getByRole('note')).toContainText('Lecture seule');
  await expect(page.getByRole('note')).toContainText('Motif : Sécurité des personnes');
  expect(seen.at(-1)?.searchParams.get('motive')).toBe('securite');
  const log = page.getByRole('log', { name: 'Messages de la conversation' });
  await expect(log.getByRole('listitem').first()).toContainText('Tu as vu la planche ?');
  await expect(log.getByRole('link', { name: 'script.pdf' })).toHaveAttribute('href', 'https://cdn.example.test/signed/script.pdf');
  await expect(log.getByRole('link', { name: /Lames de Brume/ })).toHaveAttribute('href', '/oeuvre/lames-de-brume'); // PUB-5 share card
  await expect(page.getByRole('textbox')).toHaveCount(0); // no composer
});

test('a profile report jumps to the reported person’s conversations, the report as the purpose', async ({ page }) => {
  await as(page, 'maintainer');
  const seen: URL[] = [];
  await mockOversight(page, seen);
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
  await expect(page).toHaveURL(/\/admin\/messages\/personne\/u9\?motif=signalement&signalement=r2$/);
  await expect(page.getByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeVisible();
  expect(seen.at(-1)?.searchParams.get('reportId')).toBe('r2');
  await expect(page.getByRole('link', { name: /Yuki Moreau, Léa Martin/ }).first()).toHaveAttribute('href', '/admin/messages/c-dm?motif=signalement&signalement=r2');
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
    await page.goto('/admin/messages/c-dm?motif=securite');
    await expect(page.getByRole('log', { name: 'Messages de la conversation' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
