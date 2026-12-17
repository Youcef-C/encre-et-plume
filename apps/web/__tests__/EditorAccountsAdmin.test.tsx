import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminEditorAccountItem, AdminListResponse, AdminUserRow } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import EditorAccountsAdmin from '../components/admin/EditorAccountsAdmin';
import { EDITOR_ACCOUNTS_CHANGED } from '../components/admin/editorAccountsEvents';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminBulk: vi.fn(), adminExportUrl: vi.fn(() => '/export'),  getAdminEditorAccountCounts: vi.fn(), decideEditorAccount: vi.fn(), addEditorAccount: vi.fn(), decideHouseName: vi.fn(), startViewAs: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
let search = '';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/admin/comptes-editeurs', useSearchParams: () => new URLSearchParams(search) }));

const item: AdminEditorAccountItem = {
  id: 'q1', accountId: 'a1', accountName: 'Mathilde Vasseur', accountEmail: 'm@kodama.fr', houseName: 'Éditions Kodama',
  website: 'https://kodama.example.fr', message: 'Collection seinen.', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z',
  decidedAt: null, decidedByName: null, decisionNote: null, pendingHouseName: null,
};
const page = (items: AdminEditorAccountItem[]): AdminListResponse<AdminEditorAccountItem> => ({ items, total: items.length, page: 1, size: 25 });

beforeEach(() => {
  search = '';
  api.adminBulk.mockReset().mockResolvedValue({ done: 2, failed: [] });
  api.adminList.mockReset().mockResolvedValue(page([item, { ...item, id: 'q2', accountName: 'Antoine Lefèvre', houseName: 'Atelier Hoshi', website: null, message: null }]));
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
  api.decideEditorAccount.mockReset().mockResolvedValue({ ...item, status: 'approved' });
  api.addEditorAccount.mockReset().mockResolvedValue({ ...item, id: 'q9', status: 'approved' });
  api.decideHouseName.mockReset().mockResolvedValue({ house: null });
});

async function openMenu(user: ReturnType<typeof userEvent.setup>, row: number, item: RegExp) {
  await user.click((await screen.findAllByRole('button', { name: /Actions/ }))[row]);
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('Task 25: « Voir en tant que » from « Comptes éditeurs »', () => {
  it('an admin views the site as the publisher, landing in the publisher space; never as themself', async () => {
    const realLocation = window.location;
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
    try {
      api.startViewAs.mockReset().mockResolvedValue(undefined);
      api.adminList.mockResolvedValue(page([item, { ...item, id: 'q2', accountId: 'me', accountName: 'Moi Admin', status: 'approved' }]));
      const user = userEvent.setup();
      render(
        <SessionContext.Provider value={{ account: { id: 'me', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
          <EditorAccountsAdmin />
        </SessionContext.Provider>,
      );
      await openMenu(user, 0, /Voir en tant que Mathilde Vasseur/);
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/espace-editeur'));
      expect(api.startViewAs).toHaveBeenCalledWith('a1');
      await user.click(screen.getAllByRole('button', { name: /Actions/ })[1]);
      expect(screen.queryByRole('menuitem', { name: /Voir en tant que/ })).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
    }
  });
});

describe('EditorAccountsAdmin (AD-3)', () => {
  it('is an admin-only section with a pending badge', () => {
    const s = ADMIN_SECTIONS.find((x) => x.href === '/admin/comptes-editeurs');
    expect(s).toMatchObject({ label: 'Comptes éditeurs', roles: ['admin'], badge: 'editors' });
  });

  it('shows the callout count and the pending rows with named actions', async () => {
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Éditions Kodama')).toBeInTheDocument();
    expect(api.adminList).toHaveBeenCalledWith('/admin/editor-accounts', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: {} });
    expect(await screen.findByText(/2 comptes éditeurs en attente de vérification/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vérifier' })).toHaveAttribute('href', '/admin/comptes-editeurs?status=pending&sort=createdAt&dir=asc');
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('button', { name: /Actions/ })[0]);
    expect(await screen.findByRole('menuitem', { name: 'Vérifier, Mathilde Vasseur, Éditions Kodama' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Rejeter, Mathilde Vasseur, Éditions Kodama' })).toBeInTheDocument();
  });

  it('shows « Aucun compte en attente » and hides the callout when empty', async () => {
    api.adminList.mockResolvedValue(page([]));
    api.getAdminEditorAccountCounts.mockResolvedValue({ pending: 0 });
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Aucune demande dans cette liste')).toBeInTheDocument();
    expect(screen.queryByText(/en attente de vérification/)).not.toBeInTheDocument();
  });

  it('confirms before verifying, then refetches the queue and the count', async () => {
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await openMenu(user, 0, /Vérifier, Mathilde/);
    const dialog = await screen.findByRole('dialog', { name: 'Vérifier ce compte' });
    expect(api.decideEditorAccount).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la vérification' }));
    expect(api.decideEditorAccount).toHaveBeenCalledWith('q1', { decision: 'verify', reason: undefined });
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));
    expect(api.getAdminEditorAccountCounts).toHaveBeenCalledTimes(2);
  });

  it('requires a reason to reject', async () => {
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await openMenu(user, 0, /Rejeter, Mathilde/);
    const dialog = await screen.findByRole('dialog', { name: 'Rejeter cette demande' });
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter la demande' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif du rejet.');
    expect(api.decideEditorAccount).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif du rejet'), 'Site introuvable');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter la demande' }));
    expect(api.decideEditorAccount).toHaveBeenCalledWith('q1', { decision: 'reject', reason: 'Site introuvable' });
  });

  it('a failed decision toasts and the row stays (refetched from the server)', async () => {
    api.decideEditorAccount.mockRejectedValue(new Error('Cette demande a déjà été traitée.'));
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await openMenu(user, 0, /Vérifier, Mathilde/);
    await user.click(await screen.findByRole('button', { name: 'Confirmer la vérification' }));
    expect(await screen.findByText('Cette demande a déjà été traitée.')).toBeInTheDocument();
    expect(screen.getByText('Éditions Kodama')).toBeInTheDocument();
  });

  it('labels an approved account with text', async () => {
    api.adminList.mockResolvedValue(page([{ ...item, status: 'approved', decidedAt: '2026-12-02T10:00:00.000Z', decidedByName: 'Sam' }]));
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Compte vérifié')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Vérifier,/ })).not.toBeInTheDocument();
  });

  it('F-14: a decided request whose house name was erased with the account reads « Maison effacée »', async () => {
    api.adminList.mockResolvedValue(
      page([{ ...item, status: 'rejected', accountName: 'Utilisateur supprimé', houseName: '', website: null, message: null, decidedAt: '2026-12-02T10:00:00.000Z', decidedByName: 'Sam' }]),
    );
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Maison effacée')).toBeInTheDocument();
  });

  it('bulk verify confirms, calls the bulk endpoint, then refreshes the count and the nav badge', async () => {
    const user = userEvent.setup();
    const badge = vi.fn();
    window.addEventListener(EDITOR_ACCOUNTS_CHANGED, badge);
    render(<EditorAccountsAdmin />);
    await screen.findByText('Éditions Kodama');
    await user.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }));
    await user.click(within(screen.getByRole('region', { name: 'Actions groupées' })).getByRole('button', { name: 'Vérifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vérifier les comptes' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la vérification' }));
    expect(api.adminBulk).toHaveBeenCalledWith('/admin/editor-accounts', { decision: 'verify', reason: undefined, ids: ['q1', 'q2'] });
    await waitFor(() => expect(api.getAdminEditorAccountCounts).toHaveBeenCalledTimes(2));
    expect(badge).toHaveBeenCalled();
  });

  it('bulk refuse requires a reason', async () => {
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await screen.findByText('Éditions Kodama');
    await user.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }));
    await user.click(within(screen.getByRole('region', { name: 'Actions groupées' })).getByRole('button', { name: 'Refuser' }));
    const dialog = await screen.findByRole('dialog', { name: 'Refuser les demandes' });
    await user.click(within(dialog).getByRole('button', { name: 'Refuser les demandes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('obligatoire');
    expect(api.adminBulk).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Motif du refus/), 'Site introuvable');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser les demandes' }));
    expect(api.adminBulk).toHaveBeenCalledWith('/admin/editor-accounts', { decision: 'reject', reason: 'Site introuvable', ids: ['q1', 'q2'] });
  });

  describe('Task 26: « Ajouter un compte »', () => {
    const user = (over: Partial<AdminUserRow>): AdminUserRow => ({
      id: 'u1', displayName: 'Léa Moreau', email: 'lea@lotus.fr', role: 'utilisateur', slug: 'lea', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z',
      status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null, ...over,
    });
    const users = [user({}), user({ id: 'u2', displayName: 'Léon Petit', email: 'leon@x.fr', role: 'editor' }), user({ id: 'u3', displayName: 'Léna Vérifiée', email: 'lena@x.fr', role: 'editor', publisherVerified: true })];
    beforeEach(() => {
      api.adminList.mockImplementation((path: string) =>
        Promise.resolve(path === '/admin/users' ? { items: users, total: 3, page: 1, size: 25 } : page([item])),
      );
    });
    async function open(u: ReturnType<typeof userEvent.setup>) {
      render(<EditorAccountsAdmin />);
      await screen.findByText('Éditions Kodama');
      await u.click(screen.getByRole('button', { name: 'Ajouter un compte' }));
      return screen.findByRole('dialog', { name: 'Ajouter un compte éditeur' });
    }

    it('opens from the toolbar as a compact primary button, with the helper line', async () => {
      const u = userEvent.setup();
      render(<EditorAccountsAdmin />);
      const btn = await screen.findByRole('button', { name: 'Ajouter un compte' });
      expect(btn).toHaveClass('ep-btn-compact', 'ep-btn-compact--primary');
      expect(btn.closest('.adm-table-bar')).not.toBeNull();
      await u.click(btn);
      const dialog = await screen.findByRole('dialog', { name: 'Ajouter un compte éditeur' });
      expect(within(dialog).getByText('La personne doit d\'abord avoir un compte sur la plateforme.')).toBeInTheDocument();
    });

    it('validates before sending: an account, a house name, a full web address', async () => {
      const u = userEvent.setup();
      const dialog = await open(u);
      await u.click(within(dialog).getByRole('button', { name: 'Ajouter le compte' }));
      expect(within(dialog).getByText('Choisissez un compte.')).toBeInTheDocument();
      expect(within(dialog).getByText("Indiquez la maison d'édition.")).toBeInTheDocument();
      await u.type(within(dialog).getByLabelText(/Site web/), 'lotus');
      await u.click(within(dialog).getByRole('button', { name: 'Ajouter le compte' }));
      expect(within(dialog).getByText('Indiquez une adresse web complète, par exemple https://maison.fr.')).toBeInTheDocument();
      expect(api.addEditorAccount).not.toHaveBeenCalled();
      expect(within(dialog).getByLabelText(/Maison d'édition/)).toHaveAttribute('maxLength', '120');
    });

    it('searches members and unverified publishers by name or e-mail (debounced), picks one, submits, then refreshes the list', async () => {
      const u = userEvent.setup();
      const dialog = await open(u);
      await u.type(within(dialog).getByRole('combobox', { name: 'Compte' }), 'lé');
      const list = await within(dialog).findByRole('listbox', { name: 'Compte' });
      await within(list).findByRole('option', { name: /Léa Moreau/ });
      expect(api.adminList).toHaveBeenCalledWith('/admin/users', { q: 'lé', page: 1, size: 25, filters: { role: ['utilisateur', 'editor'] } });
      expect(api.adminList.mock.calls.filter(([p]) => p === '/admin/users')).toHaveLength(1); // one call for the two keystrokes
      expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Léa Moreaulea@lotus.fr', 'Léon Petitleon@x.fr']);
      // The keyboard-active option is lit like every listbox row (.ep-option + data-active, the --menu-hover tint).
      const [first, second] = within(list).getAllByRole('option');
      expect(first).toHaveClass('ep-option');
      expect(first).toHaveAttribute('data-active', 'true');
      expect(second).not.toHaveAttribute('data-active');
      await u.click(within(list).getByRole('option', { name: /Léa Moreau/ }));
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
      expect(within(dialog).getByText('lea@lotus.fr')).toBeInTheDocument();
      await u.type(within(dialog).getByLabelText(/Maison d'édition/), ' Éditions Lotus ');
      await u.type(within(dialog).getByLabelText(/Site web/), 'https://lotus.fr');
      await u.type(within(dialog).getByLabelText(/Note/), 'Rencontrée au salon');
      const listCalls = api.adminList.mock.calls.filter(([p]) => p === '/admin/editor-accounts').length;
      await u.click(within(dialog).getByRole('button', { name: 'Ajouter le compte' }));
      expect(api.addEditorAccount).toHaveBeenCalledWith({ accountId: 'u1', houseName: 'Éditions Lotus', website: 'https://lotus.fr', note: 'Rencontrée au salon' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ajouter un compte éditeur' })).not.toBeInTheDocument());
      expect(await screen.findByText('Compte éditeur ajouté.')).toBeInTheDocument();
      expect(api.adminList.mock.calls.filter(([p]) => p === '/admin/editor-accounts').length).toBeGreaterThan(listCalls);
    });

    it('keeps the dialog open with the server message on a refusal (a pending request, a verified account)', async () => {
      api.addEditorAccount.mockRejectedValue({ statusCode: 409, message: 'Une demande est déjà en attente : traitez-la dans la liste.' });
      const u = userEvent.setup();
      const dialog = await open(u);
      await u.type(within(dialog).getByRole('combobox', { name: 'Compte' }), 'léa');
      await u.click(await within(dialog).findByRole('option', { name: /Léa Moreau/ }));
      await u.type(within(dialog).getByLabelText(/Maison d'édition/), 'Éditions Lotus');
      await u.click(within(dialog).getByRole('button', { name: 'Ajouter le compte' }));
      expect(await within(dialog).findByText('Une demande est déjà en attente : traitez-la dans la liste.')).toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Ajouter un compte éditeur' })).toBeInTheDocument();
    });
  });
});

describe('EditorAccountsAdmin, house name changes (Task 35)', () => {
  const renamed: AdminEditorAccountItem = { ...item, status: 'approved', decidedAt: '2026-12-02T10:00:00.000Z', decidedByName: 'Sam', pendingHouseName: 'Kodama Manga' };

  it('offers the « Changement de nom en attente » filter, read from the URL', async () => {
    search = 'nameChange=yes';
    render(<EditorAccountsAdmin />);
    await waitFor(() => expect(api.adminList).toHaveBeenCalledWith('/admin/editor-accounts', expect.objectContaining({ filters: { nameChange: ['yes'] } })));
    expect(await screen.findByText(/Changement de nom en attente : Oui/)).toBeInTheDocument();
  });

  it('a callout counts the waiting names and links to that filter', async () => {
    api.getAdminEditorAccountCounts.mockResolvedValue({ pending: 0, pendingNames: 2 });
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('2 changements de nom en attente')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Examiner' })).toHaveAttribute('href', '/admin/comptes-editeurs?nameChange=yes');
  });

  it('the row shows the requested name; the decision dialog shows both names and « Valider » validates the one shown', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(page([renamed]));
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Nouveau nom demandé : Kodama Manga')).toBeInTheDocument();
    await openMenu(user, 0, /Changement de nom, Mathilde Vasseur/);
    const dialog = await screen.findByRole('dialog', { name: 'Changement de nom' });
    expect(within(dialog).getByText('Éditions Kodama')).toBeInTheDocument();
    expect(within(dialog).getByText('Kodama Manga')).toBeInTheDocument();
    const validate = within(dialog).getByRole('button', { name: 'Valider' });
    expect(validate).toHaveClass('ep-btn-success');
    await user.click(validate);
    expect(api.decideHouseName).toHaveBeenCalledWith('a1', { decision: 'approve', name: 'Kodama Manga' });
    expect(await screen.findByText('Nouveau nom validé.')).toBeInTheDocument();
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('« Refuser » needs a reason, then sends it', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(page([renamed]));
    render(<EditorAccountsAdmin />);
    await openMenu(user, 0, /Changement de nom, Mathilde Vasseur/);
    const dialog = await screen.findByRole('dialog', { name: 'Changement de nom' });
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif du refus.');
    expect(api.decideHouseName).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif du refus'), 'Nom déjà pris');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(api.decideHouseName).toHaveBeenCalledWith('a1', { decision: 'refuse', name: 'Kodama Manga', reason: 'Nom déjà pris' });
    expect(await screen.findByText('Nouveau nom refusé.')).toBeInTheDocument();
  });

  it('a stale decision (409) toasts the server message and the list is refetched', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(page([renamed]));
    api.decideHouseName.mockRejectedValue({ statusCode: 409, message: 'Cette demande de changement de nom a changé entre-temps. Rechargez la liste.' });
    render(<EditorAccountsAdmin />);
    await openMenu(user, 0, /Changement de nom, Mathilde Vasseur/);
    await user.click(within(await screen.findByRole('dialog', { name: 'Changement de nom' })).getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Cette demande de changement de nom a changé entre-temps. Rechargez la liste.')).toBeInTheDocument();
    await waitFor(() => expect(api.adminList).toHaveBeenCalledTimes(2));
  });

  it('an approved row without a waiting name keeps « Demande déjà traitée »', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(page([{ ...renamed, pendingHouseName: null }]));
    render(<EditorAccountsAdmin />);
    await user.click((await screen.findAllByRole('button', { name: /Actions/ }))[0]);
    expect(await screen.findByText('Demande déjà traitée')).toBeInTheDocument();
    expect(screen.queryByText(/Nouveau nom demandé/)).toBeNull();
  });
});
