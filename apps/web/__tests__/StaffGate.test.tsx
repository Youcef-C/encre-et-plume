import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SessionContext } from '../lib/session';
import type { AccountSummary, UserRole } from '@encre-et-plume/shared';
import { RoleSimulationProvider } from '../lib/role';
import StaffGate from '../components/StaffGate';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/espace-editeur' }));

const base: AccountSummary = {
  id: 'a1',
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

function wrap(role: UserRole | UserRole[], account: AccountSummary | null, loading = false) {
  return render(
    <SessionContext.Provider value={{ account, loading, refresh: vi.fn(), logout: vi.fn() }}>
      <RoleSimulationProvider>
        <StaffGate role={role}>
          <p>staff content</p>
        </StaffGate>
      </RoleSimulationProvider>
    </SessionContext.Provider>,
  );
}

describe('StaffGate (F-2)', () => {
  it('renders nothing gated while the session loads', () => {
    wrap('editor', null, true);
    expect(screen.queryByText('staff content')).not.toBeInTheDocument();
  });

  it('asks a signed-out visitor to sign in, coming back to this page', () => {
    wrap('editor', null);
    expect(screen.queryByText('staff content')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=%2Fespace-editeur');
  });

  it('shows the 404 block to a signed-in account without the role', () => {
    wrap('admin', { ...base, role: 'maintainer' });
    expect(screen.queryByText('staff content')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /page introuvable/i })).toBeInTheDocument();
  });

  it('shows the 404 block to an unverified editor', () => {
    wrap('editor', { ...base, role: 'editor', verified: false });
    expect(screen.queryByText('staff content')).not.toBeInTheDocument();
  });

  it('renders the page for the right role', () => {
    wrap('editor', { ...base, role: 'editor', verified: true });
    expect(screen.getByText('staff content')).toBeInTheDocument();
  });

  it('accepts any role of a list and still refuses the others', () => {
    wrap(['admin', 'maintainer'], { ...base, role: 'maintainer' });
    expect(screen.getByText('staff content')).toBeInTheDocument();
  });

  it('refuses a role outside the list', () => {
    wrap(['admin', 'maintainer'], base);
    expect(screen.queryByText('staff content')).not.toBeInTheDocument();
  });
});
