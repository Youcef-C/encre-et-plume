/**
 * CS-2 assignees after the Studio rework — scoped e2e acceptance suite.
 *
 * The kanban card modal (description, labels, checklist, due date, comments, ASSIGNÉ À) is gone: owner
 * decision D2 in .claude/pipeline/REDESIGN/studio.md replaced the kanban with the chemin de fer and the
 * Atelier. Labels and checklists are not drawn any more; comments became Atelier corrections
 * (cs5-revision.spec.ts); a planche is deleted from the chemin de fer (cs7-chapter-management.spec.ts);
 * a non-member's read-only Studio is cs2-espace-projet.spec.ts. The assignee survives as « la main »:
 * passing it notifies the new holder, taking it back notifies them of the removal. That is checked here.
 *
 * Real backend + seeded e2e DB: the two-member `e2e-cs2-multi` project (CS-12 owner + collaborator).
 * Each run adds its own chapter, so its planche is always « 01 ».
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';
const COLLAB_EMAIL = 'qa_e2e_cs12_collab@test.com';
const MULTI_SLUG = 'e2e-cs2-multi';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

async function login(page: Page, email: string) {
  // An authenticated visit to /connexion redirects home, so clear first: the context ends up signed in as
  // this user even if it already carried someone else's session.
  await page.context().clearCookies();
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

const strip = (page: Page) => page.getByRole('region', { name: 'Chemin de fer' });

test.describe('CS-2 « Passer la main » — multi-member project (e2e-cs2-multi)', () => {
  test.describe.configure({ mode: 'serial' });
  let chapterNo = 0;
  let pageId = '';
  const title = `Main ${Date.now()}`;

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, OWNER_EMAIL);
    const ch = await page.request.post(`${API}/projects/${MULTI_SLUG}/chapters`, { data: {} });
    expect(ch.ok()).toBe(true);
    const chapter = (await ch.json()) as { id: string; number: number };
    chapterNo = chapter.number;
    const created = await page.request.post(`${API}/projects/${MULTI_SLUG}/pages`, { data: { chapterId: chapter.id, title } });
    expect(created.ok()).toBe(true);
    pageId = ((await created.json()) as { id: string }).id;
    await page.close();
  });

  async function openPlancheMenu(page: Page) {
    await page.goto(`/projet/${MULTI_SLUG}`);
    await page.getByRole('complementary', { name: 'Chapitres' }).getByRole('button', { name: new RegExp(`^Ch\\. ${chapterNo} `) }).click();
    const planche = strip(page).getByRole('link', { name: /^Planche 01 : / });
    await expect(planche).toBeVisible({ timeout: 10_000 });
    await planche.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Passer la main/ }).click();
  }

  async function holder(page: Page): Promise<string | null> {
    const ws = (await (await page.request.get(`${API}/projects/${MULTI_SLUG}`)).json()) as {
      pages: { id: string; assignees: { displayName: string }[] }[];
    };
    return ws.pages.find((p) => p.id === pageId)?.assignees[0]?.displayName ?? null;
  }

  test('PM-E1: « Passer la main » lists both members; handing it to the collaborator sets the holder', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openPlancheMenu(page);
    await expect(page.getByRole('menuitem', { name: /E2E CS12_OWNER/ })).toBeVisible();
    await page.getByRole('menuitem', { name: /E2E CS12_COLLAB/ }).click();
    await expect.poll(() => holder(page), { timeout: 8_000 }).toBe('E2E CS12_COLLAB');
  });

  test('PM-E2: the collaborator receives an assignment notification', async ({ page }) => {
    await login(page, COLLAB_EMAIL);
    await page.goto('/notifications');
    await expect(page.getByText(`Nouvelle assignation : « ${title} »`)).toBeVisible({ timeout: 10_000 });
  });

  test('PM-E3: « Laisser sans main » notifies the collaborator of the removal', async ({ page }) => {
    await login(page, OWNER_EMAIL);
    await openPlancheMenu(page);
    await page.getByRole('menuitem', { name: 'Laisser sans main' }).click();
    await expect.poll(() => holder(page), { timeout: 8_000 }).toBeNull();

    await login(page, COLLAB_EMAIL);
    await page.goto('/notifications');
    await expect(page.getByText(`Assignation retirée : « ${title} »`)).toBeVisible({ timeout: 10_000 });
  });
});
