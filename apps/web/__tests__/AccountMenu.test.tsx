// Account menu: « Mes appels à projets » is for people who start calls, never for editor accounts (owner rule 2026-12-16).
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const unread = vi.hoisted(() => ({ count: 0 }));
vi.mock('../lib/unread', () => ({
  useUnreadCount: () => unread.count,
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

  it('shows unread notifications as a red square with the number in white', async () => {
    unread.count = 3;
    try {
      await openMenu(account);
      const badge = within(screen.getByRole('menuitem', { name: /Notifications/ })).getByRole('img', { name: '3 notifications non lues' });
      expect(badge).toHaveTextContent(/^3$/);
      expect(badge).toHaveStyle({ background: 'var(--accent)', color: '#fff', borderRadius: '4px' });
    } finally {
      unread.count = 0;
    }
  });
});

// Admins now pass every gate, so the menu gains the staff links and can outgrow a laptop window (1280×720):
// it must stay inside the viewport and scroll instead of hiding its last items (« Membre », « Modération »).
describe('AccountMenu height', () => {
  it('caps its height to the viewport and scrolls', async () => {
    await openMenu(account);
    const menu = screen.getByRole('menu', { name: 'Menu utilisateur' });
    expect(menu.style.overflowY).toBe('auto');
    expect(menu.style.maxHeight).toMatch(/^calc\(100dvh - \d+px\)$/);
  });
});
