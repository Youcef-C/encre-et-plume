import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import type { AccountSummary } from '@encre-et-plume/shared';

const mockReplace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

// Session mock is mutable per test
const sessionState = vi.hoisted(() => ({ account: null as AccountSummary | null, loading: false }));
vi.mock('../lib/session', () => ({
  useSession: () => sessionState,
}));

// Net-new components under test via real ThemeContext/CookieConsentContext defaults (no network)
vi.mock('../components/PreferencesNotifications', () => ({
  default: () => <div>PreferencesNotifications stub</div>,
}));
vi.mock('../components/security/SecurityIdentifiants', () => ({
  default: () => <div>SecurityIdentifiants stub</div>,
}));
vi.mock('../components/security/SecuritySessions', () => ({
  default: () => <div>SecuritySessions stub</div>,
}));
vi.mock('../components/security/SecurityTwoFactor', () => ({
  default: () => <div>SecurityTwoFactor stub</div>,
}));
vi.mock('../components/MesDonnees', () => ({
  default: () => <div>MesDonnees stub</div>,
}));
vi.mock('../components/settings/AdultContentSettings', () => ({
  default: () => <div>AdultContentSettings stub</div>,
}));
vi.mock('../components/settings/BlockedAccounts', () => ({
  default: () => <div>BlockedAccounts stub</div>,
}));
vi.mock('../components/settings/ConfidentialiteSettings', () => ({
  default: () => <div>ConfidentialiteSettings stub</div>,
}));
vi.mock('../components/SupprimerCompteModal', () => ({
  default: () => <div>SupprimerCompteModal stub</div>,
}));
vi.mock('../components/settings/MaisonEditionSettings', () => ({
  default: () => <div>MaisonEditionSettings stub</div>,
}));

import ParametresPage from '../app/parametres/page';

const mockAccount: AccountSummary = {
  id: 'c1',
  displayName: 'Yuki Moreau',
  email: 'yuki@example.com',
  role: 'utilisateur',
  verified: false,
  emailVerified: true,
  slug: 'yuki-moreau',
  avatar: null,
  createdAt: new Date().toISOString(),
  preferences: { theme: 'system', dmPolicy: 'requests' },
  needsCguReconsent: false,
  onboarded: false,
  isAdult: true,
};

describe('ParametresPage', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    sessionState.account = mockAccount;
    sessionState.loading = false;
  });

  it('Task 25 fix round 2: in « Voir en tant que » the security data is replaced by one line (no sessions, IPs, pending e-mail)', () => {
    sessionState.account = { ...mockAccount, viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } };
    render(<ParametresPage />);
    const section = document.getElementById('securite')!;
    expect(within(section).getByText('Données de sécurité : non visibles en lecture seule.')).toBeInTheDocument();
    for (const stub of ['SecurityIdentifiants stub', 'SecurityTwoFactor stub', 'SecuritySessions stub']) expect(within(section).queryByText(stub)).not.toBeInTheDocument();
  });

  it('renders exactly one h1 "Paramètres"', () => {
    render(<ParametresPage />);
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('Paramètres');
  });

  it('renders the h2 section headings in order (Confidentialité between Notifications and Cookies)', () => {
    render(<ParametresPage />);
    const h2s = screen.getAllByRole('heading', { level: 2 });
    expect(h2s.map((h) => h.textContent)).toEqual([
      'Préférences de notification',
      'Confidentialité',
      'Cookies',
      'Sécurité',
      'Contenu 18+',
      'Comptes bloqués',
      "Maison d'édition",
      'Mes données',
    ]);
  });

  it('Task 26: « Maison d\'édition » is for members only (publishers and staff never ask)', () => {
    sessionState.account = { ...mockAccount, role: 'editor' };
    render(<ParametresPage />);
    expect(screen.queryByRole('heading', { level: 2, name: "Maison d'édition" })).not.toBeInTheDocument();
    expect(screen.queryByText('MaisonEditionSettings stub')).not.toBeInTheDocument();
  });

  it('renders the section nav with its label', () => {
    render(<ParametresPage />);
    expect(screen.getByRole('navigation', { name: 'Sections des paramètres' })).toBeInTheDocument();
  });

  it('renders the sections as collapsible <details>, expanded by default', () => {
    const { container } = render(<ParametresPage />);
    const sections = container.querySelectorAll('details.ep-set-card');
    expect(Array.from(sections).map((d) => d.id)).toEqual([
      'notifications',
      'confidentialite',
      'cookies',
      'securite',
      'contenu-adulte',
      'comptes-bloques',
      'maison-edition',
      'mes-donnees',
    ]);
    sections.forEach((d) => {
      expect(d).toHaveAttribute('open');
      expect(d.querySelector(':scope > summary h2')).not.toBeNull();
    });
  });

  it('AD-10: the Sécurité section links to « Mon activité »', () => {
    render(<ParametresPage />);
    const row = screen.getByRole('heading', { level: 3, name: 'Mon activité' }).closest('.ep-set-row') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Voir' })).toHaveAttribute('href', '/mon-activite');
  });

  it('MR-7: « Mes données » links to « Mes paiements » (receipts and refund requests)', () => {
    render(<ParametresPage />);
    const row = screen.getByRole('heading', { level: 3, name: 'Mes paiements' }).closest('.ep-set-row') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Voir' })).toHaveAttribute('href', '/mes-paiements');
  });

  it('omits the redesign header « Enregistrer » button — every setting saves on change', () => {
    render(<ParametresPage />);
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
  });

  it('redirects to /connexion when logged out', async () => {
    sessionState.account = null;
    sessionState.loading = false;
    render(<ParametresPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/connexion'));
  });

  it('renders nothing but a skeleton while loading', () => {
    sessionState.account = null;
    sessionState.loading = true;
    render(<ParametresPage />);
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});
