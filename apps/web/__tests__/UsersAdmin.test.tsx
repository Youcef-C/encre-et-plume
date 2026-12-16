import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminUsersResponse, UserRole } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import UsersAdmin from '../components/admin/UsersAdmin';
import AdminNav from '../components/admin/AdminNav';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminExportUrl: (path: string) => `http://api.test${path}/export?`, changeUserRole: vi.fn(), banUser: vi.fn(), unbanUser: vi.fn(), getAdminReportCounts: vi.fn(), getAdminEditorAccountCounts: vi.fn(), getAdminContestCounts: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
let sp = new URLSearchParams();
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/utilisateurs', useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => sp }));

const PAGE: AdminUsersResponse = {
  items: [
    { id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 3, reportsOpen: 2, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null },
    { id: 'u2', displayName: 'Sam Roche', email: 'sam@example.com', role: 'admin', slug: 'sam', avatarUrl: null, createdAt: '2026-01-02T00:00:00.000Z', status: 'active', emailVerified: false, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null },
  ],
  page: 1,
  size: 25,
  total: 2,
};

beforeEach(() => {
  sp = new URLSearchParams();
  api.adminList.mockReset().mockResolvedValue(PAGE);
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

// Every row has its own « Actions » menu; the items carry the person's name.
const menu = async (user: ReturnType<typeof userEvent.setup>, row = 0) => {
  await user.click(screen.getAllByRole('button', { name: 'Actions' })[row]);
};
const pickRole = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, who: string, label: string) => {
  await user.click(within(dialog).getByRole('combobox', { name: `Nouveau rôle de ${who}` }));
  await user.click(await screen.findByRole('option', { name: label }));
};

describe('UsersAdmin (AD-1)', () => {
  it('lists users on the shared table: sortable headers, counts, export, link to the user page', async () => {
    render(<UsersAdmin />);
    expect(await screen.findByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/admin/utilisateurs/u1');
    expect(api.adminList).toHaveBeenCalledWith('/admin/users', expect.objectContaining({ page: 1, size: 25, filters: {} }));
    for (const name of ['Nom', 'E-mail', 'Rôle', 'Inscription']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    for (const name of ['Statut', 'E-mail vérifié', 'Éditeur vérifié', 'Œuvres publiées', 'Signalements reçus']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('2 comptes')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Exporter' })).toHaveAttribute('href', expect.stringContaining('/admin/users/export?'));
    expect(screen.getByText('3')).toBeInTheDocument(); // works published
  });

  it('sends the URL filters to the API', async () => {
    sp = new URLSearchParams('role=admin,editor&status=banned&emailVerified=yes&createdFrom=2026-01-01');
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    expect(api.adminList).toHaveBeenCalledWith('/admin/users', expect.objectContaining({
      filters: { role: ['admin', 'editor'], status: ['banned'], emailVerified: ['yes'], createdFrom: ['2026-01-01'] },
    }));
  });

  it('opens the fiche, the public profile, the journal, the conversations and the finances from the row menu', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    expect(screen.getByRole('menuitem', { name: 'Voir la fiche de Yuki Moreau' })).toHaveAttribute('href', '/admin/utilisateurs/u1');
    expect(screen.getByRole('menuitem', { name: 'Voir le profil public de Yuki Moreau' })).toHaveAttribute('href', '/yuki');
    expect(screen.getByRole('menuitem', { name: "Journal d'activité de Yuki Moreau" })).toHaveAttribute('href', '/admin/journal/u1');
    expect(screen.getByRole('menuitem', { name: 'Conversations de Yuki Moreau' })).toHaveAttribute('href', '/admin/messages/personne/u1'); // AD-11
    expect(screen.getByRole('menuitem', { name: 'Finances de Yuki Moreau' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u1'); // AD-12
  });

  it('asks for confirmation before changing a role, then persists it', async () => {
    api.changeUserRole.mockResolvedValue({});
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Yuki Moreau' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toBeDisabled(); // same role
    await pickRole(user, dialog, 'Yuki Moreau', 'Rédaction');
    expect(api.changeUserRole).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));

    await waitFor(() => expect(api.changeUserRole).toHaveBeenCalledWith('u1', 'maintainer'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(api.adminList.mock.calls.length).toBeGreaterThan(1)); // the table reloads
  });

  it('cancelling the confirmation changes nothing', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog');
    await pickRole(user, dialog, 'Yuki Moreau', 'Admin');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(api.changeUserRole).not.toHaveBeenCalled();
  });

  it('a failed change toasts the server message', async () => {
    api.changeUserRole.mockRejectedValue({ statusCode: 409, message: 'Impossible de retirer le dernier compte admin.' });
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Sam Roche');
    await menu(user, 1);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Sam Roche' }));
    const dialog = await screen.findByRole('dialog');
    await pickRole(user, dialog, 'Sam Roche', 'Membre');
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText('Impossible de retirer le dernier compte admin.')).toBeInTheDocument();
  });

  it('starts focus on Annuler and closes on Escape without changing anything', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Annuler' })).toHaveFocus();
    await user.keyboard('{Tab}{Tab}{Tab}'); // wraps inside the dialog
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.changeUserRole).not.toHaveBeenCalled();
  });

  it('confirm intent follows the privilege change: granting is primary, lowering is danger', async () => {
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Yuki Moreau' }));
    let dialog = await screen.findByRole('dialog');
    await pickRole(user, dialog, 'Yuki Moreau', 'Admin');
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toHaveClass('ep-btn-primary');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));

    await menu(user, 1);
    await user.click(screen.getByRole('menuitem', { name: 'Changer le rôle de Sam Roche' }));
    dialog = await screen.findByRole('dialog');
    await pickRole(user, dialog, 'Sam Roche', 'Rédaction');
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toHaveClass('ep-btn-danger');
  });

  it('shows an empty state when nothing matches', async () => {
    api.adminList.mockResolvedValue({ ...PAGE, items: [], total: 0 });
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

  it('shows the status of each account', async () => {
    renderAs();
    await screen.findByText('Yuki Moreau');
    expect(screen.getAllByText('Actif')).toHaveLength(2);
  });

  it('requires a reason, then bans with the profile context', async () => {
    const user = userEvent.setup();
    renderAs();
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Sanctionner Yuki Moreau' }));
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
    await menu(user, 0);
    expect(screen.queryByRole('menuitem', { name: 'Sanctionner Yuki Moreau' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menu(user, 1);
    await user.click(screen.getByRole('menuitem', { name: 'Sanctionner Sam Roche' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Abus');
    expect(within(dialog).getByRole('button', { name: 'Bannir' })).toBeDisabled();
    await user.click(within(dialog).getByLabelText('Je confirme vouloir bannir un compte admin'));
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenCalledWith('u2', expect.objectContaining({ confirmAdmin: true })));
  });

  it('flags a banned account with its reason and offers Débannir after a confirmation', async () => {
    api.adminList.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z' }] });
    const user = userEvent.setup();
    renderAs();
    expect(await screen.findByText('Harcèlement')).toBeInTheDocument();
    expect(screen.getByText('Banni')).toBeInTheDocument();
    await menu(user);
    expect(screen.queryByRole('menuitem', { name: 'Sanctionner Yuki Moreau' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Débannir Yuki Moreau' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Débannir' }));
    await waitFor(() => expect(api.unbanUser).toHaveBeenCalledWith('u1'));
  });
});
