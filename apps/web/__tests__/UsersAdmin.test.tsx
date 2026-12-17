import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminUsersResponse, UserRole } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import UsersAdmin from '../components/admin/UsersAdmin';
import StaffSpaceShell from '../components/staff/StaffSpaceShell';

// Task 23: the admin sections now live in the shared staff panel.
const AdminNav = () => <StaffSpaceShell space="admin">{null}</StaffSpaceShell>;
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminExportUrl: (path: string) => `http://api.test${path}/export?`, changeUserRole: vi.fn(), bulkUsers: vi.fn(), getUserSanctions: vi.fn(), liftSanction: vi.fn(), resendUserVerificationEmail: vi.fn(), getAdminReportCounts: vi.fn(), getAdminEditorAccountCounts: vi.fn(), getAdminContestCounts: vi.fn(), startViewAs: vi.fn() }));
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
  api.bulkUsers.mockReset().mockResolvedValue({ done: 1, failed: [] });
  api.liftSanction.mockReset().mockResolvedValue(undefined);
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
    await screen.findAllByRole('img', { name: /à traiter/ }); // the panel counts are CountBadges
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

describe('Task 25: « Voir en tant que » from the users table', () => {
  const asAdmin = () =>
    render(
      <SessionContext.Provider value={{ account: { id: 'a', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <UsersAdmin />
      </SessionContext.Provider>,
    );
  const realLocation = window.location;
  const assign = vi.fn();
  beforeEach(() => {
    api.startViewAs.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
  });
  afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: realLocation }));

  it('an admin starts it on a member from the row menu, then lands on the home page as that member', async () => {
    const user = userEvent.setup();
    asAdmin();
    await screen.findByText('Yuki Moreau');
    await menu(user, 0);
    await user.click(screen.getByRole('menuitem', { name: 'Voir en tant que Yuki Moreau' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(api.startViewAs).toHaveBeenCalledWith('u1');
  });

  it('is never offered on an admin account', async () => {
    const user = userEvent.setup();
    asAdmin();
    await screen.findByText('Sam Roche');
    await menu(user, 1);
    expect(screen.queryByRole('menuitem', { name: /Voir en tant que/ })).not.toBeInTheDocument();
  });

  it('is admin only', async () => {
    const user = userEvent.setup();
    render(
      <SessionContext.Provider value={{ account: { id: 'm', role: 'maintainer' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <UsersAdmin />
      </SessionContext.Provider>,
    );
    await screen.findByText('Yuki Moreau');
    await menu(user, 0);
    expect(screen.queryByRole('menuitem', { name: /Voir en tant que/ })).not.toBeInTheDocument();
  });
});

describe('UsersAdmin (AD-1)', () => {
  it('lists users on the shared table: sortable headers, counts, export, link to the user page', async () => {
    render(<UsersAdmin />);
    expect(await screen.findByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/admin/utilisateurs/u1');
    expect(api.adminList).toHaveBeenCalledWith('/admin/users', expect.objectContaining({ page: 1, size: 25, filters: {} }));
    for (const name of ['Nom', 'E-mail', 'Rôle', 'Inscription']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    for (const name of ['Statut', 'E-mail vérifié', 'Maison vérifiée', 'Œuvres publiées', 'Signalements reçus']) {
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

  it('a banned account has no public profile (it 404s), so its row menu offers none', async () => {
    api.adminList.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z', sanctionTypes: ['ban'] }] });
    const user = userEvent.setup();
    render(<UsersAdmin />);
    await screen.findByText('Yuki Moreau');
    await menu(user);
    expect(screen.getByRole('menuitem', { name: 'Voir la fiche de Yuki Moreau' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Voir le profil public de Yuki Moreau' })).not.toBeInTheDocument();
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
    await pickRole(user, dialog, 'Yuki Moreau', 'Modération');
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
    await pickRole(user, dialog, 'Sam Roche', 'Modération');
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

  it('requires a reason, then bans one person through the AD-6 dialog', async () => {
    const user = userEvent.setup();
    renderAs();
    await screen.findByText('Yuki Moreau');
    await menu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Bannir Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bannir' });
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez un motif');
    expect(api.bulkUsers).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Harcèlement répété');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1'], action: 'ban', reason: 'Harcèlement répété' }));
    expect(await screen.findByText('1 compte traité')).toBeInTheDocument();
  });

  it('the table never sanctions oneself nor an admin account (an admin ban stays on the profile bar)', async () => {
    const user = userEvent.setup();
    renderAs('u1');
    await screen.findByText('Sam Roche');
    await menu(user, 0);
    expect(screen.queryByRole('menuitem', { name: 'Bannir Yuki Moreau' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menu(user, 1);
    expect(screen.queryByRole('menuitem', { name: 'Bannir Sam Roche' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Avertir Sam Roche' })).not.toBeInTheDocument();
  });

  it('flags a banned account with its reason and offers « Lever la sanction », which warns about the restored content', async () => {
    api.adminList.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z', sanctionTypes: ['ban'] }] });
    api.getUserSanctions.mockResolvedValue({ nextCursor: null, items: [{ id: 's-ban', level: 'ban', reason: 'Harcèlement', startsAt: '2026-12-01T00:00:00.000Z', endsAt: null, active: true, liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null, actorName: 'Admin', liftedByName: null }] });
    const user = userEvent.setup();
    renderAs();
    expect(await screen.findByRole('button', { name: 'Motif : Harcèlement' })).toBeInTheDocument();
    expect(screen.getByText('Banni')).toBeInTheDocument();
    await menu(user);
    expect(screen.queryByRole('menuitem', { name: 'Bannir Yuki Moreau' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Lever la sanction de Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lever la sanction' });
    expect(await within(dialog).findByText('Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif de la levée'), 'Erreur');
    await user.click(within(dialog).getByRole('button', { name: 'Lever' }));
    await waitFor(() => expect(api.liftSanction).toHaveBeenCalledWith('s-ban', 'Erreur'));
  });

  describe('status reasons', () => {
    const banned = () =>
      api.adminList.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z', sanctionTypes: ['ban'] }] });

    it('keeps the status cell to its label and hides the reason until the icon is hovered, focused or Escaped', async () => {
      banned();
      const user = userEvent.setup();
      renderAs();
      const icon = await screen.findByRole('button', { name: 'Motif : Harcèlement' });
      expect(icon.closest('td')).toHaveTextContent(/^Banni$/);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      await user.hover(icon);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Motif : Harcèlement');
      await user.unhover(icon);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      await user.tab();
      icon.focus();
      expect(await screen.findByRole('tooltip')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    it('puts the end date of a suspension in the tooltip', async () => {
      api.adminList.mockResolvedValue({ ...PAGE, items: [{ ...PAGE.items[0], status: 'suspended', banReason: null, suspendedUntil: '2026-12-22T21:21:00.000Z', sanctionTypes: ['suspension'] }] });
      const user = userEvent.setup();
      renderAs();
      const icon = await screen.findByRole('button', { name: /^Suspension jusqu'au 22 décembre 2026/ });
      expect(icon.closest('td')).toHaveTextContent(/^Suspendu$/);
      await user.hover(icon);
      expect(screen.getByRole('tooltip')).toHaveTextContent(/Suspension jusqu'au 22 décembre 2026/);
    });

    it('shows no icon on an active row', async () => {
      renderAs();
      await screen.findByText('Yuki Moreau');
      expect(screen.queryByRole('button', { name: /^Motif|^Suspension jusqu/ })).not.toBeInTheDocument();
    });
  });
});
