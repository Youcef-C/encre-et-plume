import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminUsersResponse, UserRole } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import UsersAdmin from '../components/admin/UsersAdmin';
import AdminNav from '../components/admin/AdminNav';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminUsers: vi.fn(), changeUserRole: vi.fn(), banUser: vi.fn(), unbanUser: vi.fn(), getAdminReportCounts: vi.fn(), getAdminEditorAccountCounts: vi.fn(), getAdminContestCounts: vi.fn() }));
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
    { id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', createdAt: '2026-01-01T00:00:00.000Z', status: 'active', banReason: null, bannedAt: null, suspendedUntil: null },
    { id: 'u2', displayName: 'Sam Roche', email: 'sam@example.com', role: 'admin', slug: 'sam', createdAt: '2026-01-02T00:00:00.000Z', status: 'active', banReason: null, bannedAt: null, suspendedUntil: null },
  ],
  page: 1,
  pageSize: 20,
  total: 2,
};

beforeEach(() => {
  api.getAdminUsers.mockReset().mockResolvedValue(PAGE);
  api.changeUserRole.mockReset();
  api.banUser.mockReset().mockResolvedValue(undefined);
  api.unbanUser.mockReset().mockResolvedValue(undefined);
  api.getAdminReportCounts.mockReset().mockResolvedValue({ a_traiter: 3, en_cours: 0, resolu: 0 });
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
  api.getAdminContestCounts.mockReset().mockResolvedValue({ pending: 1 });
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

  it('AD-9: the Concours tab counts the contests waiting for approval, for every staff member', async () => {
    navAs('maintainer');
    expect(await screen.findByRole('link', { name: 'Concours 1 à traiter' })).toBeInTheDocument();
  });

  it('maintainer only sees the moderation sections', async () => {
    navAs('maintainer');
    await screen.findAllByText('à traiter');
    expect(screen.getByRole('link', { name: /Signalements/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: "Files d'attente" })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Finances' })).not.toBeInTheDocument(); // AD-12: financial data is the admin's
  });
});

describe('UsersAdmin (AD-1)', () => {
  it('lists users with a labelled role switcher per row', async () => {
    render(<UsersAdmin />);
    expect(await screen.findByText('Yuki Moreau')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rôle de Yuki Moreau' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rôle de Sam Roche' })).toBeInTheDocument();
  });

  it("AD-11: each row opens the person's conversations in « Surveillance des messages »", async () => {
    render(<UsersAdmin />);
    expect(await screen.findByRole('link', { name: 'Conversations de Yuki Moreau' })).toHaveAttribute('href', '/admin/messages/personne/u1');
  });

  it("AD-12: each row opens the person's financial summary in « Finances »", async () => {
    render(<UsersAdmin />);
    expect(await screen.findByRole('link', { name: 'Finances de Yuki Moreau' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u1');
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

describe('UsersAdmin (AD-6 ban)', () => {
  const renderAs = (id = 'me') =>
    render(
      <SessionContext.Provider value={{ account: { id, role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <UsersAdmin />
      </SessionContext.Provider>,
    );

  it('shows the status column and filters by status', async () => {
    const user = userEvent.setup();
    renderAs();
    await screen.findByText('Yuki Moreau');
    expect(screen.getByRole('columnheader', { name: 'Statut' })).toBeInTheDocument();
    expect(screen.getAllByText('Actif')).toHaveLength(2);
    await user.click(screen.getByRole('combobox', { name: 'Filtrer par statut' }));
    await user.click(await screen.findByRole('option', { name: 'Banni' }));
    await waitFor(() => expect(api.getAdminUsers).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'banned' })));
  });

  it('requires a reason, then bans with the profile context', async () => {
    const user = userEvent.setup();
    renderAs();
    await user.click(await screen.findByRole('button', { name: 'Sanctionner Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctionner ce compte' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    expect(within(dialog).getByText('Contexte : profil')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif');
    expect(api.banUser).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Harcèlement répété');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenCalledWith('u1', { reason: 'Harcèlement répété', sourceContext: 'profil', sourceId: 'u1', confirmAdmin: undefined }));
    expect(await screen.findByText('Le compte de Yuki Moreau est banni.')).toBeInTheDocument();
  });

  it('banning an admin needs the explicit confirmation; one cannot ban oneself', async () => {
    const user = userEvent.setup();
    renderAs('u1');
    await screen.findByText('Sam Roche');
    expect(screen.queryByRole('button', { name: 'Sanctionner Yuki Moreau' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sanctionner Sam Roche' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Abus');
    expect(within(dialog).getByRole('button', { name: 'Bannir' })).toBeDisabled();
    await user.click(within(dialog).getByLabelText('Je confirme vouloir bannir un compte admin'));
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenCalledWith('u2', expect.objectContaining({ confirmAdmin: true })));
  });

  it('a failed ban toasts the server message and the user stays unchanged', async () => {
    api.banUser.mockRejectedValue({ message: 'Impossible de bannir le dernier compte admin.' });
    const user = userEvent.setup();
    renderAs('u1');
    await user.click(await screen.findByRole('button', { name: 'Sanctionner Sam Roche' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'x');
    await user.click(within(dialog).getByLabelText('Je confirme vouloir bannir un compte admin'));
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    expect(await screen.findByText('Impossible de bannir le dernier compte admin.')).toBeInTheDocument();
  });

  it('flags a banned account with its reason and offers Débannir after a confirmation', async () => {
    api.getAdminUsers.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z' }] });
    const user = userEvent.setup();
    renderAs();
    expect(await screen.findByText('Harcèlement')).toBeInTheDocument();
    expect(screen.getByText('Banni')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sanctionner Yuki Moreau' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Débannir Yuki Moreau' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Débannir' }));
    await waitFor(() => expect(api.unbanUser).toHaveBeenCalledWith('u1'));
  });
});
