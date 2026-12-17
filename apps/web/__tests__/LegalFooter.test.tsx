import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CookieConsentProvider } from '../lib/cookie-consent';
import LegalFooter from '../components/LegalFooter';
import CookieBanner from '../components/CookieBanner';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import type { AccountSummary } from '@encre-et-plume/shared';

const STORAGE_KEY = 'ep_cookie_consent';

describe('LegalFooter', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function renderFooter() {
    return render(
      <CookieConsentProvider>
        <LegalFooter />
      </CookieConsentProvider>,
    );
  }

  it('renders CGU link pointing to /cgu', () => {
    renderFooter();
    const link = screen.getByRole('link', { name: /^cgu$/i });
    expect(link).toHaveAttribute('href', '/cgu');
  });

  it('renders "Politique de confidentialité" link pointing to /confidentialite', () => {
    renderFooter();
    const link = screen.getByRole('link', { name: /politique de confidentialité/i });
    expect(link).toHaveAttribute('href', '/confidentialite');
  });

  // The Charte is an integral part of the CGU (CGU art. 2 & 3), so it must be reachable.
  it('renders "Charte de la communauté" link pointing to /charte', () => {
    renderFooter();
    const link = screen.getByRole('link', { name: /charte de la communauté/i });
    expect(link).toHaveAttribute('href', '/charte');
  });

  it('renders "Mentions légales" link pointing to /mentions-legales', () => {
    renderFooter();
    const link = screen.getByRole('link', { name: /mentions légales/i });
    expect(link).toHaveAttribute('href', '/mentions-legales');
  });

  it('renders "Aide & contact" link pointing to /contact', () => {
    renderFooter();
    const link = screen.getByRole('link', { name: /aide & contact/i });
    expect(link).toHaveAttribute('href', '/contact');
  });

  it('Task 26: « Maisons d\'édition » links to the publisher space (members ask for it there)', () => {
    renderFooter();
    expect(screen.getByRole('link', { name: "Maisons d'édition" })).toHaveAttribute('href', '/espace-editeur');
  });

  it('renders the redesign brand + tagline', () => {
    renderFooter();
    expect(screen.getByText(/^encre & plume$/i)).toBeInTheDocument();
    expect(screen.getByText(/plateforme française de collaboration manga/i)).toBeInTheDocument();
  });

  it('"Gérer les cookies" reopens the banner after it was dismissed', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, audience: false, thirdParty: false }));
    const user = userEvent.setup();
    render(
      <CookieConsentProvider>
        <LegalFooter />
        <CookieBanner />
      </CookieConsentProvider>,
    );
    // Banner not shown initially (consent stored)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Click "Gérer les cookies"
    await user.click(screen.getByRole('button', { name: /gérer les cookies/i }));
    // Banner now shows
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

// E2 (panel-links e2e, the moderation account): the footer's /espace-editeur door must lead somewhere, exactly as
// EditorGate decides: a visitor (login), a member or an unverified publisher (the request form), a verified publisher
// or an admin (the space). The moderation would land on « Page introuvable », so it gets no link.
describe('LegalFooter « Maisons d\'édition »', () => {
  const as = (account: Partial<AccountSummary> | null) =>
    render(
      <SessionContext.Provider value={{ account: account as AccountSummary | null, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <RoleSimulationProvider>
          <CookieConsentProvider>
            <LegalFooter />
          </CookieConsentProvider>
        </RoleSimulationProvider>
      </SessionContext.Provider>,
    );
  const door = () => screen.queryByRole('link', { name: "Maisons d'édition" });

  it('shows for a visitor, a member, a publisher (verified or not) and an admin', () => {
    for (const account of [null, { role: 'utilisateur' }, { role: 'editor', verified: false }, { role: 'editor', verified: true }, { role: 'admin' }] as const) {
      const { unmount } = as(account);
      expect(door()).toHaveAttribute('href', '/espace-editeur');
      unmount();
    }
  });

  it('is hidden for the moderation, whom the space answers with a 404', () => {
    as({ role: 'maintainer' });
    expect(door()).toBeNull();
  });
});
