import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminEditorAccountItem, AdminListResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import EditorAccountsAdmin from '../components/admin/EditorAccountsAdmin';
import { EDITOR_ACCOUNTS_CHANGED } from '../components/admin/editorAccountsEvents';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ adminList: vi.fn(), adminBulk: vi.fn(), adminExportUrl: vi.fn(() => '/export'),  getAdminEditorAccountCounts: vi.fn(), decideEditorAccount: vi.fn(), startViewAs: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
let search = '';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/admin/comptes-editeurs', useSearchParams: () => new URLSearchParams(search) }));

const item: AdminEditorAccountItem = {
  id: 'q1', accountId: 'a1', accountName: 'Mathilde Vasseur', accountEmail: 'm@kodama.fr', houseName: 'Éditions Kodama',
  website: 'https://kodama.example.fr', message: 'Collection seinen.', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z',
  decidedAt: null, decidedByName: null, decisionNote: null,
};
const page = (items: AdminEditorAccountItem[]): AdminListResponse<AdminEditorAccountItem> => ({ items, total: items.length, page: 1, size: 25 });

beforeEach(() => {
  search = '';
  api.adminBulk.mockReset().mockResolvedValue({ done: 2, failed: [] });
  api.adminList.mockReset().mockResolvedValue(page([item, { ...item, id: 'q2', accountName: 'Antoine Lefèvre', houseName: 'Atelier Hoshi', website: null, message: null }]));
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
  api.decideEditorAccount.mockReset().mockResolvedValue({ ...item, status: 'approved' });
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
});
