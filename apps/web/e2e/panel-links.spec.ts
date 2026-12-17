/**
 * AD-1 · click-through sweep: no link inside a staff panel lands on a missing page.
 * Real backend, the seeded staff accounts (apps/api/prisma/seed.js). For each role the sweep visits every
 * panel page it can reach, opens each tab and menu (row « Actions » included), collects every same-origin
 * link and visits it. A target that answers 404/5xx, shows an « … introuvable » screen or the error screen fails the test,
 * listed as source → target.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';

const PASSWORD = 'password123'; // the seed's shared password (apps/api/prisma/seed.js)
const ORIGIN = 'http://localhost:3000';
const PANEL = /^\/(admin|espace-redaction|espace-editeur)(\/|$)/;
const SKIP = /\/deconnexion|\/desabonnement|token=|\/export/;
// ponytail: a list's rows all share one shape, so two pages per route pattern are explored (their links
// are still all visited). Raise it if a broken link ever hides behind a third row of the same kind.
const EXPLORE_PER_PATTERN = 2;

// The two filtered user lists come first so their rows are among the user pages explored: a banned account (no
// public profile) and the admin (unpublished works) carry the non-public targets a panel must not link to.
const ADMIN_PAGES = [
  '/admin/utilisateurs?status=banned', '/admin/utilisateurs?role=admin', '/admin', '/admin/signalements', '/admin/assistance', '/admin/appels', '/admin/contenus', '/admin/concours',
  '/admin/articles', '/admin/articles/nouveau', '/admin/journal', '/admin/messages', '/admin/comptes-editeurs',
  '/admin/utilisateurs', '/admin/statistiques', '/admin/finances', '/admin/finances/versements',
  '/admin/finances/remboursements', '/admin/finances/litiges', '/admin/finances/ajustements',
  '/admin/finances/utilisateurs', '/admin/queues',
];
const MODERATION_PAGES = [
  '/admin', '/admin/signalements', '/admin/assistance', '/admin/appels', '/admin/contenus', '/admin/concours',
  '/admin/articles', '/admin/articles/nouveau', '/admin/journal', '/admin/messages', '/espace-redaction',
];
const PUBLISHER_PAGES = [
  '/espace-editeur', '/espace-editeur/actualites', '/espace-editeur/actualites/nouveau', '/espace-editeur/concours',
  '/espace-editeur/contrats', '/espace-editeur/shortlist', '/espace-editeur/talents', '/espace-editeur/tendances',
];

/** Waits for the data of `scope` (no busy or « Chargement » state left), then clears the reconsent window and the cookie banner. */
async function settle(page: Page, scope = 'body') {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page
    .waitForFunction((sel) => {
      const root = document.querySelector(sel);
      if (!root) return true;
      const loading = [...root.querySelectorAll('[role="status"]')].some((e) => /^\s*Chargement/.test(e.textContent ?? ''));
      return !loading && !root.querySelector('[aria-busy="true"]');
    }, scope, { timeout: 8_000 })
    .catch(() => {});
  for (const name of ["J'accepte", 'Tout refuser']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    }
  }
}

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await settle(page);
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/connexion'), { timeout: 15_000 });
  await settle(page);
}

/**
 * The broken state the page shows, if any: any short visible text of the page body ending with « introuvable » (a
 * heading, « Compte introuvable. », the studio's « Projet introuvable » block) or the error screen (« Une erreur est
 * survenue »). A widget's `role="status"` notice is not the page's state.
 */
async function brokenText(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    for (const el of document.querySelectorAll('main *')) {
      if (el.children.length > 0 || el.closest('[role="status"]') || el.getClientRects().length === 0) continue;
      const text = (el.textContent ?? '').trim();
      if ((text.length < 60 && /introuvable\.?$/i.test(text)) || text === 'Une erreur est survenue') return text;
    }
    return undefined;
  });
}

/** A route's shape: ids folded, query values dropped (`/admin/utilisateurs/:id`, `/admin/signalements?target`). */
function routePattern(url: URL) {
  const keys = [...url.searchParams.keys()].sort().join('&');
  return url.pathname.replace(/\/(?:[0-9a-f]{8}-[0-9a-f-]{27}|\d+)(?=\/|$)/gi, '/:id') + (keys ? `?${keys}` : '');
}

/** Read-only detail panels a row opens (« Examiner », « Ouvrir le ticket… », « Détails »): their links count too. */
const DETAIL = /^(Examiner|Ouvrir l|Détails)/;

async function closeLayers(page: Page) {
  await page.keyboard.press('Escape');
  const dialog = page.getByRole('dialog');
  if (await dialog.first().isVisible().catch(() => false)) {
    await dialog.first().getByRole('button', { name: /^(Fermer|Annuler)/ }).first().click({ timeout: 2_000 }).catch(() => {});
  }
}

/** Every same-origin link of the page, after opening each tab, each menu outside the site header and each detail panel. */
async function harvest(page: Page): Promise<string[]> {
  const found = new Set<string>();
  const collect = async (scope: string) => {
    const hrefs = await page.locator(`${scope} a[href]`).evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    for (const raw of hrefs) {
      const url = new URL(raw);
      if (url.origin !== ORIGIN || SKIP.test(url.pathname + url.search)) continue;
      found.add(url.pathname + url.search);
    }
  };
  const openDetail = async (opener: Locator) => {
    await opener.click();
    await page.getByRole('dialog').first().waitFor({ timeout: 3_000 }).catch(() => {});
    await settle(page, '[role="dialog"]');
    await collect('[role="dialog"]');
    await closeLayers(page);
  };
  const scan = async () => {
    await collect('body');
    const triggers = page.locator('button[aria-haspopup="menu"]:not(header *)');
    for (let i = 0, n = await triggers.count(); i < n; i += 1) {
      const trigger = triggers.nth(i);
      if (!(await trigger.isVisible().catch(() => false))) continue;
      await trigger.click();
      await collect('[role="menu"]');
      const detail = page.getByRole('menu').getByRole('menuitem', { name: DETAIL });
      if (await detail.first().isVisible().catch(() => false)) await openDetail(detail.first());
      else await closeLayers(page);
    }
    const openers = page.locator('main').getByRole('button', { name: DETAIL });
    for (let i = 0, n = await openers.count(); i < n; i += 1) {
      if (await openers.nth(i).isVisible().catch(() => false)) await openDetail(openers.nth(i));
    }
  };
  await scan();
  const tabs = page.getByRole('tab');
  for (let i = 0, n = await tabs.count(); i < n; i += 1) {
    const tab = tabs.nth(i);
    if (!(await tab.isVisible().catch(() => false))) continue;
    await tab.click();
    await settle(page);
    await scan();
  }
  return [...found];
}

async function sweep(page: Page, roots: string[]): Promise<{ broken: string[]; visited: number }> {
  const source = new Map<string, string>(roots.map((r) => [r, '(page du panneau)']));
  const queue = [...roots];
  const explored = new Map<string, number>();
  const broken: string[] = [];
  while (queue.length > 0) {
    const target = queue.shift()!;
    const response = await page.goto(target);
    await settle(page);
    const status = response?.status() ?? 0;
    const missing = await brokenText(page);
    if (status === 404 || status >= 500 || missing) {
      broken.push(`${source.get(target)} → ${target} (${missing ?? `HTTP ${status}`})`);
      continue;
    }
    const url = new URL(page.url());
    if (!PANEL.test(url.pathname)) continue;
    const key = routePattern(url);
    const done = explored.get(key) ?? 0;
    if (done >= EXPLORE_PER_PATTERN) continue;
    explored.set(key, done + 1);
    for (const href of await harvest(page)) {
      if (source.has(href)) continue;
      source.set(href, page.url().replace(ORIGIN, ''));
      queue.push(href);
    }
  }
  return { broken, visited: source.size };
}

const ROLES: Array<[string, string, string[]]> = [
  ['admin', 'camille.roux@seed.encre-et-plume.local', ADMIN_PAGES],
  ['rédaction', 'redaction@seed.encre-et-plume.local', MODERATION_PAGES],
  ['éditeur vérifié', 'maison.tsubaki@seed.encre-et-plume.local', PUBLISHER_PAGES],
];

for (const [role, email, roots] of ROLES) {
  test(`no panel link lands on a missing page (${role})`, async ({ page }) => {
    test.setTimeout(20 * 60_000);
    await login(page, email);
    const { broken, visited } = await sweep(page, roots);
    expect(broken, `Liens cassés :\n${broken.join('\n')}`).toEqual([]);
    // The panels rendered their links: a sweep that only saw its own start pages proves nothing.
    expect(visited).toBeGreaterThan(roots.length);
  });
}
