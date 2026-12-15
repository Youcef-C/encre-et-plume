import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ONBOARDING_GENRE_TAGS, type AccountSummary, type PartnersResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

// Stable router reference
const mockReplace = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, completeOnboarding: vi.fn(), getPartners: vi.fn(), updateMyProfile: vi.fn(), setAvatar: vi.fn() };
});

vi.mock('../components/UploadControl', () => ({
  default: ({ label }: { label: string }) => <div>{label}</div>,
}));

import * as api from '../lib/api';
import OnboardingClient from '../app/onboarding/OnboardingClient';

// Not-yet-onboarded account
const baseAccount: AccountSummary = {
  id: 'u1',
  displayName: 'Yuki Moreau',
  email: 'yuki@example.com',
  role: 'utilisateur',
  verified: true,
  emailVerified: true,
  slug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: false,
  isAdult: true,
};

const onboardedAccount: AccountSummary = { ...baseAccount, onboarded: true };

const mockRefresh = vi.fn();

const partners: PartnersResponse = {
  items: [
    { userId: 'u2', slug: 'ines', name: 'Inès Khelifi', avatarUrl: null, role: 'scenariste', location: null, styleTags: [], genreTags: ['Seinen'], portfolioThumbs: [], availability: 'disponible' },
    { userId: 'u3', slug: 'theo', name: 'Théo Lambert', avatarUrl: null, role: 'scenariste', location: null, styleTags: [], genreTags: [], portfolioThumbs: [], availability: 'ouvert' },
  ],
  page: 1,
  pageSize: 4,
  total: 2,
};

const cont = () => screen.getByRole('button', { name: /^continuer$/i });

function renderWizard(account: AccountSummary | null = baseAccount, loading = false) {
  return render(
    <SessionContext.Provider
      value={{ account, loading, refresh: mockRefresh, logout: vi.fn() }}
    >
      <OnboardingClient />
    </SessionContext.Provider>,
  );
}

describe('OnboardingClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.completeOnboarding).mockResolvedValue(onboardedAccount);
    vi.mocked(api.getPartners).mockResolvedValue(partners);
    vi.mocked(api.updateMyProfile).mockResolvedValue({} as Awaited<ReturnType<typeof api.updateMyProfile>>);
    mockRefresh.mockResolvedValue(undefined);
  });

  // ── Guard redirects ──────────────────────────────────────────────────────────

  it('redirects to /connexion when not logged in', async () => {
    renderWizard(null);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/connexion'));
  });

  it('redirects to / when already onboarded', async () => {
    renderWizard(onboardedAccount);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
  });

  it('shows loading state while session loads', () => {
    renderWizard(null, true);
    expect(screen.getByText(/chargement/i)).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // ── Redesign P24: the four question cards ────────────────────────────────────

  it('greets the user and shows the question cards (three until a creator role is picked)', () => {
    renderWizard();
    expect(screen.getByRole('heading', { level: 1, name: /bienvenue, yuki/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Vous êtes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Vos genres' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Votre profil' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Votre disponibilité' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Étape 1 sur 3');
  });

  it('renders "Lecture", "Dessin", "Scénario" chips', () => {
    renderWizard();
    expect(screen.getByRole('button', { name: 'Lecture' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dessin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scénario' })).toBeInTheDocument();
  });

  it('creator roles toggle independently; picking one adds « Votre disponibilité » (four questions)', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    await user.click(screen.getByRole('button', { name: 'Dessin' }));
    expect(screen.getByRole('button', { name: 'Scénario' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Dessin' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Votre disponibilité' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Étape 1 sur 4');
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    expect(screen.getByRole('button', { name: 'Scénario' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('"Lecture" deselects creator roles, and a creator role deselects it', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    await user.click(screen.getByRole('button', { name: 'Lecture' }));
    expect(screen.getByRole('button', { name: 'Scénario' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Lecture' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Dessin' }));
    expect(screen.getByRole('button', { name: 'Lecture' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('"Continuer" moves the current card forward and "‹ Retour" moves it back', async () => {
    const user = userEvent.setup();
    renderWizard();
    expect(screen.queryByRole('button', { name: /retour/i })).not.toBeInTheDocument();
    await user.click(cont());
    expect(screen.getByRole('status')).toHaveTextContent('Étape 2 sur 3');
    const dialog = screen.getByRole('dialog');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Vos genres');
    await user.click(screen.getByRole('button', { name: /retour/i }));
    expect(screen.getByRole('status')).toHaveTextContent('Étape 1 sur 3');
  });

  // ── Vos genres ──────────────────────────────────────────────────────────────────

  it('shows every ONBOARDING_GENRE_TAGS chip as a multi-select toggle', async () => {
    const user = userEvent.setup();
    renderWizard();
    for (const tag of ONBOARDING_GENRE_TAGS) {
      expect(screen.getByRole('button', { name: tag })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('button', { name: 'Seinen' }));
    await user.click(screen.getByRole('button', { name: 'Thriller' }));
    expect(screen.getByRole('button', { name: 'Seinen' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Thriller' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Seinen' }));
    expect(screen.getByRole('button', { name: 'Seinen' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('caps the genres at five (« 5 / 5 »): the other chips are disabled', async () => {
    const user = userEvent.setup();
    renderWizard();
    const five = ONBOARDING_GENRE_TAGS.slice(0, 5);
    for (const tag of five) await user.click(screen.getByRole('button', { name: tag }));
    expect(screen.getByText('5 / 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: ONBOARDING_GENRE_TAGS[5] })).toBeDisabled();
    expect(screen.getByRole('button', { name: five[0] })).not.toBeDisabled();
  });

  // ── Votre disponibilité (creators) ──────────────────────────────────────────────

  it('offers the 4 French looking-for statuses as single-select radios', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    for (const label of ['Je cherche quelqu’un au dessin', 'Je cherche quelqu’un au scénario', "À l'écoute des propositions", 'Je regarde seulement']) {
      expect(screen.getByRole('radio', { name: label })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('radio', { name: /je cherche quelqu’un au dessin/i }));
    await user.click(screen.getByRole('radio', { name: /à l'écoute des propositions/i }));
    expect(screen.getByRole('radio', { name: /je cherche quelqu’un au dessin/i })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: /à l'écoute des propositions/i })).toHaveAttribute('aria-checked', 'true');
  });

  // ── Submission ──────────────────────────────────────────────────────────────────

  it('reader path: three questions, "C\'est parti !" submits the tags (no role, no looking-for) and goes home', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Lecture' }));
    await user.click(screen.getByRole('button', { name: 'Seinen' }));
    await user.click(cont()); // → Vos genres
    await user.click(cont()); // → Votre profil (last)
    expect(screen.getByRole('status')).toHaveTextContent('Étape 3 sur 3');
    await user.click(screen.getByRole('button', { name: /c'est parti/i }));
    await waitFor(() => expect(api.completeOnboarding).toHaveBeenCalledWith({ tags: ['Seinen'] }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
    expect(api.getPartners).not.toHaveBeenCalled();
  });

  it('creator path: submits every answer, then shows « C\'est prêt » with the first matches', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Dessin' }));
    await user.click(screen.getByRole('button', { name: 'Thriller' }));
    await user.click(screen.getByRole('radio', { name: /je cherche quelqu’un au scénario/i }));
    await user.type(screen.getByLabelText('Une phrase sur vous'), 'Encre et néons.');
    for (let i = 0; i < 3; i++) await user.click(cont());
    expect(screen.getByRole('status')).toHaveTextContent('Étape 4 sur 4');
    await user.click(screen.getByRole('button', { name: /c'est parti/i }));
    await waitFor(() =>
      expect(api.completeOnboarding).toHaveBeenCalledWith({
        creatorRoles: ['dessinateur'],
        tags: ['Thriller'],
        lookingFor: 'cherche_scenariste',
      }),
    );
    expect(api.updateMyProfile).toHaveBeenCalledWith({ bio: 'Encre et néons.' });
    expect(await screen.findByText(/deux personnes vous correspondent/i)).toBeInTheDocument();
    expect(screen.getByText('Inès Khelifi et Théo Lambert')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Voir les profils' })).toHaveAttribute('href', '/trouver');
    // The partners query asks for the looked-for role.
    expect(vi.mocked(api.getPartners).mock.calls[0][0].get('role')).toBe('scenariste');
    expect(mockReplace).not.toHaveBeenCalledWith('/');
  });

  it('"Passer" skips the whole flow: empty body, then home', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Scénario' }));
    await user.click(screen.getByRole('button', { name: /passer/i }));
    await waitFor(() => expect(api.completeOnboarding).toHaveBeenCalledWith({}));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
  });

  // ── Error state ────────────────────────────────────────────────────────────────

  it('shows error message on failed submit and preserves selections', async () => {
    vi.mocked(api.completeOnboarding).mockRejectedValueOnce({ statusCode: 500, message: 'Erreur' });
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole('button', { name: 'Seinen' }));
    await user.click(cont());
    await user.click(cont());
    await user.click(screen.getByRole('button', { name: /c'est parti/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mockReplace).not.toHaveBeenCalledWith('/');
    expect(screen.getByRole('button', { name: 'Seinen' })).toHaveAttribute('aria-pressed', 'true');
  });

  // ── A11y ──────────────────────────────────────────────────────────────────────

  it('has a role="status" aria-live region announcing step progress', () => {
    renderWizard();
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('status')).toHaveTextContent(/Étape 1/);
  });

  it('wizard root has role="dialog" with aria-labelledby pointing to the current card heading', () => {
    renderWizard();
    const dialog = screen.getByRole('dialog');
    const labelId = dialog.getAttribute('aria-labelledby');
    expect(labelId).toBeTruthy();
    const heading = document.getElementById(labelId!);
    expect(heading).toBeTruthy();
    expect(heading!.textContent).toBe('Vous êtes');
  });
});
