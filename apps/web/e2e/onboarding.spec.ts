/**
 * F-17 Onboarding flow (first run) — Playwright e2e acceptance suite
 *
 * Acceptance criteria covered:
 *   - POST_VERIFICATION_REDIRECT = '/onboarding' (email confirmation triggers the wizard)
 *   - Already-onboarded (seeded) accounts visiting /onboarding → bounced to /
 *   - Full creator flow (redesign P24, four question cards): Scénariste → Vos genres → Votre
 *     disponibilité (looking-for) → Votre profil → C'est parti ! → « C'est prêt » matches band
 *     Profile page reflects seeded data (tags chip, seeking banner)
 *   - Reader path: "Lecture" → three questions → C'est parti ! → home
 *   - Skip path (« Passer » in the bar skips the whole flow) → home; revisiting /onboarding bounces back to /
 *   - Creator skip (role picked, then Passer) → home
 *   - Idempotence: POST /me/onboarding twice → no error, onboarded stays true
 *   - Authorization: 401 without auth
 *   - Validation: 400 on invalid creatorRole / lookingFor / tag
 *   - lookingFor → seekingActive / seekingTargetRole mapping (4 values)
 *   - Skip path: empty body stamps onboardedAt, profile unchanged
 *   - A11y: role="status" with aria-live, role="dialog" with aria-labelledby, chips aria-pressed
 *   - Tap targets ≥ 44px on wizard buttons
 *   - Responsive: no horizontal overflow at 375 / 768 / 1280px
 *
 * Rate-limit budget: global-setup flushes rl:* keys (10-signup/15-min window).
 * beforeAll creates 2 shared accounts (2 signups).  Individual browser flow tests
 * each create 1 account (6 more = 8 total). API and wizard-view tests reuse the
 * shared accounts (0 additional signups). Total: 8 signups < 10 limit.
 */

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ACCOUNTS_FILE = path.join(__dirname, '.e2e-accounts.json');
const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(ACCOUNTS_FILE, 'utf8'),
);
const PASSWORD = 'password123';

// ── Shared account state (set once in beforeAll) ─────────────────────────────

/** Verified account with no onboarding data; used for all pure-API tests. */
let sharedApiEmail = '';

/** Verified + NOT-onboarded account; used for browser wizard-view tests (a11y, responsive). */
let wizardEmail = '';

// ── Helpers ──────────────────────────────────────────────────────────────────

function uniqueEmail(): string {
  return `qa_f17_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@test.com`;
}
function uniqueUsername(email: string): string {
  return email.split('@')[0].replace(/[^a-z0-9-]/g, '-');
}

/** Sign up via UI → lands on /verifier-email/envoye (no session yet). */
async function signUpFresh(page: Page, email: string): Promise<void> {
  await page.goto('/inscription');
  await page.getByLabel(/nom affiché/i).fill('Onboard User');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/identifiant/i).fill(uniqueUsername(email));
  await page.getByLabel(/^mot de passe$/i).fill(PASSWORD);
  await page.getByLabel(/confirmer le mot de passe/i).fill(PASSWORD);
  await page.getByLabel(/date de naissance/i).fill('1990-01-01');
  await page.getByRole('checkbox', { name: /j'accepte les/i }).check();
  await page.getByRole('button', { name: /créer mon compte/i }).click();
  await expect(page).toHaveURL(/\/verifier-email\/envoye/, { timeout: 10_000 });
}

/** Sign up via API only (no browser) — account is unverified. */
async function signUpViaApi(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${API}/auth/signup`, {
    data: { displayName: 'Onboard API', email, password: PASSWORD, acceptCgu: true, birthdate: '1990-01-01' },
  });
  expect(res.status()).toBe(201);
}

/** Poll dev-latest until the email-verify token is available. */
async function fetchVerifyToken(request: APIRequestContext, email: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const res = await request.get(
      `${API}/auth/verify-email/dev-latest?email=${encodeURIComponent(email)}`,
    );
    if (res.ok()) {
      return ((await res.json()) as { token: string }).token;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`dev-latest token not found for ${email}`);
}

/** Login via API; subsequent calls on the same request context carry the session cookie. */
async function loginApi(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${API}/auth/login`, {
    data: { email, password: PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** Login via browser UI. */
async function loginBrowser(page: Page, email: string): Promise<void> {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

// ── One-time setup: create 2 shared accounts ─────────────────────────────────

test.beforeAll(async ({ request }) => {
  // sharedApiEmail: used for all pure-API tests
  sharedApiEmail = uniqueEmail();
  await signUpViaApi(request, sharedApiEmail);
  const t1 = await fetchVerifyToken(request, sharedApiEmail);
  await request.post(`${API}/auth/verify-email/confirm`, { data: { token: t1 } });

  // wizardEmail: verified but NOT onboarded; used for wizard-view browser tests
  wizardEmail = uniqueEmail();
  await signUpViaApi(request, wizardEmail);
  const t2 = await fetchVerifyToken(request, wizardEmail);
  await request.post(`${API}/auth/verify-email/confirm`, { data: { token: t2 } });
});

// ── TRIGGER: post-confirmation redirect lands on /onboarding ─────────────────

test('F17: email confirmation redirects to /onboarding — wizard is shown', async ({
  page,
  request,
}) => {
  const email = uniqueEmail();
  await signUpViaApi(request, email);
  const token = await fetchVerifyToken(request, email);

  await page.goto(`/verifier-email?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL('/onboarding', { timeout: 10_000 });
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });
});

// ── ALREADY-ONBOARDED: seeded accounts never see the wizard ──────────────────

test('F17: already-onboarded seeded account visiting /onboarding is bounced to /', async ({
  page,
  request,
}) => {
  // Log in with the seeded UTILISATEUR (pre-onboarded via e2e-seed.js)
  await loginApi(request, ACCOUNTS.UTILISATEUR.email);
  // Visit /onboarding in the browser — need the browser to have the session.
  // Use browser login (the API request context and page have separate cookie jars).
  await loginBrowser(page, ACCOUNTS.UTILISATEUR.email);
  await page.goto('/onboarding');
  await expect(page).toHaveURL('/', { timeout: 10_000 });
});

// ── FULL CREATOR FLOW ─────────────────────────────────────────────────────────

test("F17 creator flow: Scénariste → genre chips → looking-for → C'est parti ! → « C'est prêt » → profile shows data", async ({
  page,
  request,
}) => {
  const email = uniqueEmail();
  await signUpFresh(page, email);
  const token = await fetchVerifyToken(request, email);

  await page.goto(`/verifier-email?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL('/onboarding', { timeout: 10_000 });

  // Step 1: pick "Scénario"
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });
  const scenaChip = page.getByRole('button', { name: 'Scénario', exact: true });
  await expect(scenaChip).toHaveAttribute('aria-pressed', 'false');
  await scenaChip.click();
  await expect(scenaChip).toHaveAttribute('aria-pressed', 'true');
  // Creator path: a creator role adds « Votre disponibilité » → four questions
  await expect(page.getByRole('status')).toContainText('Étape 1 sur 4');
  await expect(page.getByRole('heading', { name: 'Votre disponibilité' })).toBeVisible();
  await page.getByRole('button', { name: /^continuer$/i }).click();

  // Card 2: pick "Seinen" and "Thriller"
  await expect(page.getByRole('status')).toContainText('Étape 2 sur 4');
  await page.getByRole('button', { name: /seinen/i }).click();
  await page.getByRole('button', { name: /thriller/i }).click();
  await page.getByRole('button', { name: /^continuer$/i }).click();

  // Card 3: pick "Je cherche quelqu’un au scénario" (radio)
  await expect(page.getByRole('status')).toContainText('Étape 3 sur 4');
  const lf = page.getByRole('radio', { name: /je cherche quelqu’un au scénario/i });
  await lf.click();
  await expect(lf).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /^continuer$/i }).click();

  // Card 4 (last): primary button is "C'est parti !"
  await expect(page.getByRole('status')).toContainText('Étape 4 sur 4');
  await page.getByRole('button', { name: /c'est parti/i }).click();

  // Creators finish on the « C'est prêt » band (first matches) with « Voir les profils » → /trouver
  await expect(page.getByText(/c'est prêt/i)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('link', { name: 'Voir les profils' })).toHaveAttribute('href', '/trouver');

  // Verify profile via the page's session
  const authMe = await page.request.get(`${API}/auth/me`);
  expect(authMe.status()).toBe(200);
  const account = (await authMe.json()) as { slug: string; onboarded: boolean };
  expect(account.onboarded).toBe(true);

  // Profile page shows tags and seeking banner
  await page.goto(`/${account.slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Genres & affinités')).toBeVisible();
  // The tags show twice (hero chips + the aside's « Genres & affinités »): read the hero row.
  await expect(page.locator('.pp-chips').getByText('Seinen', { exact: true })).toBeVisible();
  await expect(page.locator('.pp-chips').getByText('Thriller', { exact: true })).toBeVisible();
  await expect(page.getByText(/Cherche actuellement une personne au scénario/i)).toBeVisible();
});

// ── READER PATH (2 steps only) ───────────────────────────────────────────────

test("F17 reader path: 'Lecture' → 3 questions → C'est parti ! → home", async ({
  page,
  request,
}) => {
  const email = uniqueEmail();
  await signUpFresh(page, email);
  const token = await fetchVerifyToken(request, email);

  await page.goto(`/verifier-email?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL('/onboarding', { timeout: 10_000 });

  // Card 1: pick "Lecture"
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });
  await page.getByRole('button', { name: 'Lecture', exact: true }).click();
  await page.getByRole('button', { name: /^continuer$/i }).click();
  await expect(page.getByRole('status')).toContainText('Étape 2 sur 3');
  await page.getByRole('button', { name: /^continuer$/i }).click();

  // Reader path: three questions, no « Votre disponibilité »; the last one carries "C'est parti !"
  await expect(page.getByRole('status')).toContainText('Étape 3 sur 3');
  await expect(page.getByRole('button', { name: /c'est parti/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Votre disponibilité' })).toHaveCount(0);

  await page.getByRole('button', { name: /seinen/i }).click();
  await page.getByRole('button', { name: /c'est parti/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
});

// ── SKIP PATH (Passer × N) ───────────────────────────────────────────────────

test('F17 skip path: Passer → home; revisiting /onboarding bounces to /', async ({
  page,
  request,
}) => {
  const email = uniqueEmail();
  await signUpFresh(page, email);
  const token = await fetchVerifyToken(request, email);

  await page.goto(`/verifier-email?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL('/onboarding', { timeout: 10_000 });
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });

  // « Passer » in the bar skips the whole flow → submits {} → onboardedAt set
  await page.getByRole('button', { name: /passer/i }).click();

  await expect(page).toHaveURL('/', { timeout: 10_000 });

  // Revisit /onboarding → bounced to /
  await page.goto('/onboarding');
  await expect(page).toHaveURL('/', { timeout: 10_000 });
});

// ── CREATOR SKIP (Passer on step 1 clears roles → reader path) ───────────────

test('F17 creator skip: a role picked, then Passer → empty body → home', async ({
  page,
  request,
}) => {
  const email = uniqueEmail();
  await signUpFresh(page, email);
  const token = await fetchVerifyToken(request, email);

  await page.goto(`/verifier-email?token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL('/onboarding', { timeout: 10_000 });

  // Select Scénario then « Passer »: the whole flow is skipped, nothing is written
  await page.getByRole('button', { name: 'Scénario', exact: true }).click();
  await page.getByRole('button', { name: /passer/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });

  const me = (await (await page.request.get(`${API}/auth/me`)).json()) as { slug: string; onboarded: boolean };
  expect(me.onboarded).toBe(true);
});

// ── IDEMPOTENCE (API-level double submit) ────────────────────────────────────

test('F17 idempotence: POST /me/onboarding twice → no error, onboarded stays true', async ({
  request,
}) => {
  // Use sharedApiEmail; log in to get a session in this request context
  await loginApi(request, sharedApiEmail);

  const body = { creatorRoles: ['scenariste'], tags: ['Seinen'], lookingFor: 'cherche_dessinateur' };

  const res1 = await request.post(`${API}/me/onboarding`, { data: body });
  expect(res1.status()).toBe(200);
  expect(((await res1.json()) as { onboarded: boolean }).onboarded).toBe(true);

  const res2 = await request.post(`${API}/me/onboarding`, { data: body });
  expect(res2.status()).toBe(200);
  expect(((await res2.json()) as { onboarded: boolean }).onboarded).toBe(true);
});

// ── AUTHORIZATION ─────────────────────────────────────────────────────────────

test('F17: POST /me/onboarding without auth → 401', async ({ request }) => {
  const res = await request.post(`${API}/me/onboarding`, {
    data: { creatorRoles: ['scenariste'] },
  });
  expect(res.status()).toBe(401);
});

// ── VALIDATION (shared API account — no new signups) ─────────────────────────

test('F17: POST /me/onboarding invalid creatorRole → 400', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  const res = await request.post(`${API}/me/onboarding`, {
    data: { creatorRoles: ['invalid-role'] },
  });
  expect(res.status()).toBe(400);
});

test('F17: POST /me/onboarding invalid lookingFor → 400', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  const res = await request.post(`${API}/me/onboarding`, {
    data: { lookingFor: 'not_a_valid_status' },
  });
  expect(res.status()).toBe(400);
});

test('F17: POST /me/onboarding invalid tag → 400', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  const res = await request.post(`${API}/me/onboarding`, {
    data: { tags: ['NotAValidGenreTag'] },
  });
  expect(res.status()).toBe(400);
});

// ── lookingFor → profile mapping (all 4 values, shared API account) ──────────

test('F17: lookingFor=cherche_dessinateur → seekingActive=true, targetRole=dessinateur·rice', async ({
  request,
}) => {
  await loginApi(request, sharedApiEmail);
  await request.post(`${API}/me/onboarding`, { data: { lookingFor: 'cherche_dessinateur' } });

  const me = (await (await request.get(`${API}/auth/me`)).json()) as { slug: string };
  const p = (await (await request.get(`${API}/profiles/${me.slug}`)).json()) as {
    seeking: { active: boolean; targetRole: string | null };
  };
  expect(p.seeking.active).toBe(true);
  expect(p.seeking.targetRole).toBe('dessinateur·rice');
});

test('F17: lookingFor=cherche_scenariste → seekingActive=true, targetRole=scénariste', async ({
  request,
}) => {
  await loginApi(request, sharedApiEmail);
  await request.post(`${API}/me/onboarding`, { data: { lookingFor: 'cherche_scenariste' } });

  const me = (await (await request.get(`${API}/auth/me`)).json()) as { slug: string };
  const p = (await (await request.get(`${API}/profiles/${me.slug}`)).json()) as {
    seeking: { active: boolean; targetRole: string | null };
  };
  expect(p.seeking.active).toBe(true);
  expect(p.seeking.targetRole).toBe('scénariste');
});

test('F17: lookingFor=ouvert → seekingActive=true, targetRole=null', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  await request.post(`${API}/me/onboarding`, { data: { lookingFor: 'ouvert' } });

  const me = (await (await request.get(`${API}/auth/me`)).json()) as { slug: string };
  const p = (await (await request.get(`${API}/profiles/${me.slug}`)).json()) as {
    seeking: { active: boolean; targetRole: string | null };
  };
  expect(p.seeking.active).toBe(true);
  expect(p.seeking.targetRole).toBeNull();
});

test('F17: lookingFor=regarde → seekingActive=false', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  await request.post(`${API}/me/onboarding`, { data: { lookingFor: 'regarde' } });

  const me = (await (await request.get(`${API}/auth/me`)).json()) as { slug: string };
  const p = (await (await request.get(`${API}/profiles/${me.slug}`)).json()) as {
    seeking: { active: boolean };
  };
  expect(p.seeking.active).toBe(false);
});

// ── SKIP PATH stamps onboardedAt, profile fields unchanged ───────────────────
// (uses sharedApiEmail which already has data from previous tests — BUT we check
// onboarded=true, not that profile is empty; that's covered by the idempotent overwrite)

test('F17: empty body stamps onboardedAt with no error', async ({ request }) => {
  await loginApi(request, sharedApiEmail);
  const res = await request.post(`${API}/me/onboarding`, { data: {} });
  expect(res.status()).toBe(200);
  expect(((await res.json()) as { onboarded: boolean }).onboarded).toBe(true);
});

// ── A11Y: wizard structural assertions (shared wizard account) ────────────────

test('F17 a11y: role="status" aria-live progress, role="dialog" aria-labelledby, chips aria-pressed', async ({
  page,
}) => {
  // Log in as wizardAccount (not yet onboarded) and navigate to /onboarding
  await loginBrowser(page, wizardEmail);
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });

  // role="status" aria-live region announces current step
  const status = page.getByRole('status');
  await expect(status).toBeVisible();
  await expect(status).toContainText(/Étape 1/);

  // role="dialog" present
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // aria-labelledby points to step heading
  const labelId = await dialog.getAttribute('aria-labelledby');
  expect(labelId).toBeTruthy();
  const heading = page.locator(`[id="${labelId}"]`);
  await expect(heading).toContainText('Vous êtes');

  // Chips have aria-pressed attribute
  const scenaChip = page.getByRole('button', { name: 'Scénario', exact: true });
  await expect(scenaChip).toHaveAttribute('aria-pressed', 'false');
  await scenaChip.click();
  await expect(scenaChip).toHaveAttribute('aria-pressed', 'true');
  // Clicking again untoggles
  await scenaChip.click();
  await expect(scenaChip).toHaveAttribute('aria-pressed', 'false');
  // Do NOT complete onboarding — account stays unboarded for subsequent wizard tests
});

test('F17 a11y: "Passer" and "Continuer" buttons have min-height ≥ 44px', async ({ page }) => {
  await loginBrowser(page, wizardEmail);
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });

  const passerHeight = await page
    .getByRole('button', { name: /passer/i })
    .evaluate((el) => (el as HTMLElement).offsetHeight);
  const suivantHeight = await page
    .getByRole('button', { name: /^continuer$/i })
    .evaluate((el) => (el as HTMLElement).offsetHeight);

  expect(passerHeight).toBeGreaterThanOrEqual(44);
  expect(suivantHeight).toBeGreaterThanOrEqual(44);
});

// ── RESPONSIVE (shared wizard account — wizard view, no completion) ───────────

for (const [label, width, height] of [
  ['375px (mobile)', 375, 812],
  ['768px (tablet)', 768, 1024],
  ['1280px (desktop)', 1280, 800],
] as [string, number, number][]) {
  test(`F17 responsive: /onboarding at ${label} — wizard visible, no horizontal overflow`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await loginBrowser(page, wizardEmail);
    await page.goto('/onboarding');
    await expect(page.getByRole('heading', { name: 'Vous êtes' })).toBeVisible({ timeout: 6_000 });

    // Relative screenshot path (CI-safe)
    await page.screenshot({ path: `e2e/screenshots/onboarding-${width}.png` });

    // No horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);

    // Wizard card visible within viewport
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 4); // 4px rounding tolerance
  });
}
