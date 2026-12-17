/**
 * MC-10 « Signaler ce message », plus the two « Signaler » entries that were stubs (MC-8 contact row,
 * PUB-6 / DR-3 work sidebar). The member flows run on the real backend and seeded fixtures; the staff
 * jump-in (AD-2 → AD-11) is mocked like the other admin specs. Written but not run by the stream.
 *
 * Fixtures: MC10_B reads the seeded DM « Salut, on garde le contact ! » sent by MC10_A (e2e-seed.js);
 * reporting it changes no state another spec reads (a repeat returns the open report). The contact row
 * uses the MC-8 seed account (Camille R.) and her accepted contact Hugo D., never removed by mc8-contacts.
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
  await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
}

async function sendReport(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Signaler' });
  await dialog.getByRole('radio', { name: 'Spam' }).click();
  await dialog.getByRole('button', { name: 'Envoyer le signalement' }).click();
  await expect(page.getByText('Signalement envoyé')).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Bientôt disponible')).toHaveCount(0);
}

test('MC10-R1: a participant reports a message from the messaging widget', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_B'].email);
  await page.getByRole('button', { name: /^Messages/ }).click();
  const panel = page.getByRole('dialog', { name: 'Messages' });
  await panel.getByText('E2E MC10_A').first().click();
  await expect(panel.getByText('Salut, on garde le contact !')).toBeVisible({ timeout: 10_000 });
  await panel.getByRole('button', { name: 'Actions du message de E2E MC10_A' }).click();
  await page.getByRole('menuitem', { name: 'Signaler ce message' }).click();
  await sendReport(page);
});

test('MC10-R2: POST /reports refuses a message the caller cannot read (same 404 as unknown)', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  const res = await page.request.post(`${API}/reports`, {
    data: { targetType: 'message', targetId: '00000000-0000-7000-8000-000000000000', reason: 'spam' },
  });
  expect(res.status()).toBe(404);
});

test('MC8-R1: « Signaler » on a contact row reports that person', async ({ page }) => {
  await login(page, 'contacts.mc8@seed.encre-et-plume.local');
  await page.goto('/contacts');
  await page.getByRole('button', { name: /actions pour hugo d\./i }).click();
  await page.getByRole('menuitem', { name: 'Signaler' }).click();
  await sendReport(page);
});

test('PUB6-R1: the work sidebar « Signaler » opens the report modal', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('complementary').getByRole('button', { name: 'Signaler' }).click();
  await sendReport(page);
});

test('AD2-R1: a message report opens its conversation through the oversight view, the report as the purpose', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role: 'maintainer', verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  const report = { id: 'r7', targetType: 'message', targetTitle: null, targetOwnerName: 'Yuki Moreau', reason: 'spam', status: 'queued', createdAt: '2026-12-14T08:00:00.000Z' };
  await page.route(`${API}/admin/reports/counts**`, (route) => route.fulfill({ json: { a_traiter: 1, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/reports?**`, (route) => route.fulfill({ json: { items: [report], total: 1, page: 1, size: 25 } }));
  await page.route(`${API}/admin/reports/r7`, (route) =>
    route.fulfill({
      json: { ...report, targetId: 'm1', targetPath: '/admin/messages/c-dm', details: null, reporterName: 'Léa Martin', resolvedByName: null, resolvedAt: null, resolutionNote: null, targetStatus: null, targetBanned: false, history: [] },
    }),
  );
  const seen: URL[] = [];
  await page.route(`${API}/admin/conversations/c-dm/messages**`, (route) => {
    seen.push(new URL(route.request().url()));
    return route.fulfill({
      json: {
        conversation: { id: 'c-dm', type: 'dm', name: null, participants: [{ id: 'u9', displayName: 'Yuki Moreau' }, { id: 'u7', displayName: 'Léa Martin' }], participantCount: 2, project: null, lastMessageAt: '2026-12-14T10:00:00.000Z', messageCount: 1 },
        items: [{ id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', body: 'Message insistant', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: null, replyTo: null, share: null }],
        page: 1, pageSize: 50, total: 1,
      },
    });
  });

  await page.goto('/admin/signalements');
  // The row names who wrote it (the cell's accessible name is its « Examiner » button's).
  await expect(page.getByRole('cell').filter({ hasText: /Message de Yuki Moreau/ })).toBeVisible();
  await expect(page.getByText('Message insistant')).toHaveCount(0); // the queue never shows the text
  await page.getByRole('button', { name: 'Examiner, Message privé, Spam' }).click();
  const dialog = page.getByRole('dialog', { name: 'Examiner le signalement' });
  await expect(dialog.getByRole('button', { name: 'Masquer le contenu' })).toHaveCount(0);
  await dialog.getByRole('link', { name: 'Lire la conversation' }).click();
  await expect(page).toHaveURL(/\/admin\/messages\/c-dm\?motif=signalement&signalement=r7$/);
  await expect(page.getByRole('log', { name: 'Messages de la conversation' })).toContainText('Message insistant');
  expect(seen.at(-1)?.searchParams.get('reportId')).toBe('r7');
  expect(seen.at(-1)?.searchParams.get('motive')).toBe('signalement');
});

// ── fix round 1: staff remove a reported message (AD-5 way), participants read a tombstone, staff can put it back ──
// Real backend. MC-8 seed contacts: Léa B. writes to Camille R., Camille reports it, the seeded maintainer removes it
// through the report, then restores it (the test leaves the message as it found it).
test('MC10-R3: a removed message reads « Message retiré par la modération » for its participants, and a restore brings it back', async ({ page, browser }) => {
  const lea = await browser.newContext();
  const leaPage = await lea.newPage();
  await login(leaPage, 'lea.b@seed.encre-et-plume.local');
  const camilleId = (await (await leaPage.request.get(`${API}/profiles/mc8-contacts-fixture`)).json()).userId as string;
  const conv = await (await leaPage.request.post(`${API}/conversations`, { data: { participantId: camilleId } })).json();
  const text = `Message à retirer ${Date.now()}`;
  const sent = await (await leaPage.request.post(`${API}/conversations/${conv.id}/messages`, { data: { body: text } })).json();

  await login(page, 'contacts.mc8@seed.encre-et-plume.local');
  const report = await (await page.request.post(`${API}/reports`, { data: { targetType: 'message', targetId: sent.id, reason: 'spam' } })).json();

  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await login(staff, 'redaction@seed.encre-et-plume.local');
  expect((await staff.request.patch(`${API}/admin/reports/${report.reportId}`, { data: { action: 'remove', note: 'Message abusif' } })).ok()).toBe(true);

  const items = (await (await page.request.get(`${API}/conversations/${conv.id}/messages`)).json()).items as { id: string; body: string; removed?: boolean }[];
  expect(items.find((m) => m.id === sent.id)).toMatchObject({ body: 'Message retiré par la modération', removed: true });
  expect(JSON.stringify(items)).not.toContain(text);
  // The sender keeps the record: no edit, no delete.
  expect((await leaPage.request.delete(`${API}/messages/${sent.id}`)).status()).toBe(403);

  // Staff still read the original through AD-11, marked removed.
  const thread = await (await staff.request.get(`${API}/admin/conversations/${conv.id}/messages?motive=signalement&reportId=${report.reportId}`)).json();
  expect(thread.items.find((m: { id: string }) => m.id === sent.id)).toMatchObject({ body: text, removedAt: expect.any(String) });

  expect((await staff.request.patch(`${API}/admin/reports/${report.reportId}`, { data: { action: 'restore' } })).ok()).toBe(true);
  const after = (await (await page.request.get(`${API}/conversations/${conv.id}/messages`)).json()).items as { id: string; body: string }[];
  expect(after.find((m) => m.id === sent.id)?.body).toBe(text);
  await staffContext.close();
  await lea.close();
});

test('AD2-R2: « Retirer le message » in the report panel asks first, then removes it with the note as motif', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role: 'maintainer', verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  const report = { id: 'r8', targetType: 'message', targetTitle: null, targetOwnerName: 'Yuki Moreau', reason: 'spam', status: 'queued', createdAt: '2026-12-14T08:00:00.000Z' };
  const detail = { ...report, targetId: 'm1', targetPath: '/admin/messages/c-dm', details: null, reporterName: 'Léa Martin', resolvedByName: null, resolvedAt: null, resolutionNote: null, targetStatus: 'visible', targetBanned: false, history: [] };
  let patched: unknown = null;
  await page.route(`${API}/admin/reports/counts**`, (route) => route.fulfill({ json: { a_traiter: 1, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/reports?**`, (route) => route.fulfill({ json: { items: [report], total: 1, page: 1, size: 25 } }));
  await page.route(`${API}/admin/reports/r8`, (route) => {
    if (route.request().method() === 'PATCH') {
      patched = route.request().postDataJSON();
      return route.fulfill({ json: { ...detail, status: 'resolved', targetStatus: 'deleted' } });
    }
    return route.fulfill({ json: detail });
  });
  await page.goto('/admin/signalements');
  await page.getByRole('button', { name: 'Examiner, Message privé, Spam' }).click();
  const dialog = page.getByRole('dialog', { name: 'Examiner le signalement' });
  await expect(dialog.getByRole('button', { name: 'Masquer le contenu' })).toHaveCount(0);
  await dialog.getByLabel('Note interne').fill('Message abusif');
  await dialog.getByRole('button', { name: 'Retirer le message' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Retirer ce message ?' });
  await expect(confirm).toContainText('Message retiré par la modération');
  await confirm.getByRole('button', { name: 'Retirer' }).click();
  await expect.poll(() => patched).toMatchObject({ action: 'remove', note: 'Message abusif' });
  await expect(dialog.getByRole('button', { name: 'Rétablir le message' })).toBeVisible();
});
