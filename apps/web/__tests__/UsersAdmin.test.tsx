import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminUsersResponse, UserRole } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import UsersAdmin from '../components/admin/UsersAdmin';
import AdminNav from '../components/admin/AdminNav';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminUsers: vi.fn(), changeUserRole: vi.fn(), getAdminReportCounts: vi.fn(), getAdminEditorAccountCounts: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/utilisateurs' }));

const PAGE: AdminUsersResponse = {
  items: [
    { id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'u2', displayName: 'Sam Roche', email: 'sam@example.com', role: 'admin', slug: 'sam', createdAt: '2026-01-02T00:00:00.000Z' },
  ],
  page: 1,
  pageSize: 20,
  total: 2,
};

beforeEach(() => {
  api.getAdminUsers.mockReset().mockResolvedValue(PAGE);
  api.changeUserRole.mockReset();
  api.getAdminReportCounts.mockReset().mockResolvedValue({ a_traiter: 3, en_cours: 0, resolu: 0 });
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
});

const navAs = (role: UserRole) =>
  render(
    <SessionContext.Provider value={{ account: { id: 'a', role } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <RoleSimulationProvider>
        <AdminNav />
      </RoleSimulationProvider>
    </SessionContext.Provider>,
  );

describe('AdminNav', () => {
  it('admin sees every section from the single list, marks the active one and the open-reports badge', async () => {
    navAs('admin');
    for (const s of ADMIN_SECTIONS) expect(screen.getByRole('link', { name: new RegExp(s.label) })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Utilisateurs' })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('link', { name: 'Signalements 3 à traiter' })).toBeInTheDocument();
  });

  it('maintainer only sees the moderation sections', async () => {
    navAs('maintainer');
    await screen.findByText('à traiter');
    expect(screen.getByRole('link', { name: /Signalements/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: "Files d'attente" })).not.toBeInTheDocument();
  });
});

describe('UsersAdmin (AD-1)', () => {
  it('lists users with a labelled role switcher per row', async () => {
    render(<UsersAdmin />);
    expect(await screen.findByText('Yuki Moreau')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rôle de Sam Roche' })).toBeInTheDocument();
  });

  it('asks for confirmation before changing a role, then persists it', async () => {
    api.changeUserRole.mockResolvedValue({});
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');

    await user.click(screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' }));
    await user.click(await screen.findByRole('option', { name: 'Rédaction' }));

    const dialog = await screen.findByRole('dialog');
    expect(api.changeUserRole).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));

    await waitFor(() => expect(api.changeUserRole).toHaveBeenCalledWith('u1', 'maintainer'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('cancelling the confirmation changes nothing', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' }));
    await user.click(await screen.findByRole('option', { name: 'Admin' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler' }));
    expect(api.changeUserRole).not.toHaveBeenCalled();
  });

  it('a failed change toasts the server message and keeps the previous role', async () => {
    api.changeUserRole.mockRejectedValue({ statusCode: 409, message: 'Impossible de retirer le dernier compte admin.' });
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Sam Roche');
    await user.click(screen.getByRole('combobox', { name: 'Rôle de Sam Roche' }));
    await user.click(await screen.findByRole('option', { name: 'Membre' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' }));

    expect(await screen.findByText('Impossible de retirer le dernier compte admin.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rôle de Sam Roche' })).toHaveTextContent('Admin');
  });

  it('starts focus on Annuler, closes on Escape, and returns focus to the switcher', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    const trigger = screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' });
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: 'Admin' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Annuler' })).toHaveFocus();
    await user.keyboard('{Tab}{Tab}'); // wraps inside the dialog
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.changeUserRole).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
  });

  it('confirm intent follows the privilege change: granting is primary, lowering is danger', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' }));
    await user.click(await screen.findByRole('option', { name: 'Admin' }));
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' })).toHaveClass('ep-btn-primary');
    await user.click(screen.getByRole('button', { name: 'Annuler' }));

    await user.click(screen.getByRole('combobox', { name: 'Rôle de Sam Roche' }));
    await user.click(await screen.findByRole('option', { name: 'Rédaction' }));
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' })).toHaveClass('ep-btn-danger');
  });

  it('shows an empty state when nothing matches', async () => {
    api.getAdminUsers.mockResolvedValue({ ...PAGE, items: [], total: 0 });
    render(<UsersAdmin />);
    expect(await screen.findByText('Aucun compte ne correspond.')).toBeInTheDocument();
  });
});
