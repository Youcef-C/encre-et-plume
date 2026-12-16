// Account menu: « Mes appels à projets » is for people who start calls, never for editor accounts (owner rule 2026-12-16).
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/unread', () => ({
  useUnreadCount: () => 0,
  useUnreadCounts: () => ({ counts: { demandes: 0, signalements: 0 } }),
}));

import AccountMenu from '../components/AccountMenu';

const account: AccountSummary = {
  id: 'u1',
  displayName: 'Camille R.',
  email: 'c@example.com',
  role: 'utilisateur',
  verified: false,
  slug: 'camille-roux',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

async function openMenu(acc: AccountSummary) {
  const user = userEvent.setup();
  render(
    <SessionContext.Provider value={{ account: acc, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <AccountMenu />
    </SessionContext.Provider>,
  );
  await user.click(screen.getByRole('button', { name: /menu|compte|Camille/i }));
}

describe('AccountMenu', () => {
  it('lists « Mes appels à projets » for a regular account', async () => {
    await openMenu(account);
    expect(screen.getByRole('menuitem', { name: /Mes appels à projets/ })).toBeInTheDocument();
  });

  it('hides « Mes appels à projets » for an editor account', async () => {
    await openMenu({ ...account, role: 'editor', verified: true });
    expect(screen.getByRole('menuitem', { name: /Mes candidatures/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Mes appels à projets/ })).not.toBeInTheDocument();
  });
});
