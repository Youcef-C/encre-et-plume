import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminEditorAccountItem, AdminEditorAccountsResponse } from '@encre-et-plume/shared';
import EditorAccountsAdmin from '../components/admin/EditorAccountsAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminEditorAccounts: vi.fn(), getAdminEditorAccountCounts: vi.fn(), decideEditorAccount: vi.fn() }));
vi.mock('../lib/api', () => api);

const item: AdminEditorAccountItem = {
  id: 'q1', accountId: 'a1', accountName: 'Mathilde Vasseur', accountEmail: 'm@kodama.fr', houseName: 'Éditions Kodama',
  website: 'https://kodama.example.fr', message: 'Collection seinen.', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z',
  decidedAt: null, decidedByName: null, decisionNote: null,
};
const page = (items: AdminEditorAccountItem[]): AdminEditorAccountsResponse => ({ items, total: items.length, page: 1, pageSize: 20 });

beforeEach(() => {
  api.getAdminEditorAccounts.mockReset().mockResolvedValue(page([item, { ...item, id: 'q2', accountName: 'Antoine Lefèvre', houseName: 'Atelier Hoshi', website: null, message: null }]));
  api.getAdminEditorAccountCounts.mockReset().mockResolvedValue({ pending: 2 });
  api.decideEditorAccount.mockReset().mockResolvedValue({ ...item, status: 'approved' });
});

describe('EditorAccountsAdmin (AD-3)', () => {
  it('is an admin-only section with a pending badge', () => {
    const s = ADMIN_SECTIONS.find((x) => x.href === '/admin/comptes-editeurs');
    expect(s).toMatchObject({ label: 'Comptes éditeurs', roles: ['admin'], badge: 'editors' });
  });

  it('shows the callout count and the pending rows with named actions', async () => {
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Éditions Kodama')).toBeInTheDocument();
    expect(api.getAdminEditorAccounts).toHaveBeenCalledWith({ status: 'pending', page: 1 });
    expect(await screen.findByText(/2 comptes éditeurs en attente de vérification/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vérifier, Mathilde Vasseur, Éditions Kodama' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rejeter, Antoine Lefèvre, Atelier Hoshi' })).toBeInTheDocument();
  });

  it('shows « Aucun compte en attente » and hides the callout when empty', async () => {
    api.getAdminEditorAccounts.mockResolvedValue(page([]));
    api.getAdminEditorAccountCounts.mockResolvedValue({ pending: 0 });
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Aucun compte en attente')).toBeInTheDocument();
    expect(screen.queryByText(/en attente de vérification/)).not.toBeInTheDocument();
  });

  it('confirms before verifying, then refetches the queue and the count', async () => {
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Vérifier, Mathilde/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Vérifier ce compte' });
    expect(api.decideEditorAccount).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la vérification' }));
    expect(api.decideEditorAccount).toHaveBeenCalledWith('q1', { decision: 'verify', reason: undefined });
    await waitFor(() => expect(api.getAdminEditorAccounts).toHaveBeenCalledTimes(2));
    expect(api.getAdminEditorAccountCounts).toHaveBeenCalledTimes(2);
  });

  it('requires a reason to reject', async () => {
    const user = userEvent.setup();
    render(<EditorAccountsAdmin />);
    await user.click(await screen.findByRole('button', { name: /Rejeter, Mathilde/ }));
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
    await user.click(await screen.findByRole('button', { name: /Vérifier, Mathilde/ }));
    await user.click(await screen.findByRole('button', { name: 'Confirmer la vérification' }));
    expect(await screen.findByText('Cette demande a déjà été traitée.')).toBeInTheDocument();
    expect(screen.getByText('Éditions Kodama')).toBeInTheDocument();
  });

  it('labels an approved account with text', async () => {
    api.getAdminEditorAccounts.mockResolvedValue(page([{ ...item, status: 'approved', decidedAt: '2026-12-02T10:00:00.000Z', decidedByName: 'Sam' }]));
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Compte vérifié')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Vérifier,/ })).not.toBeInTheDocument();
  });

  it('F-14: a decided request whose house name was erased with the account reads « Maison effacée »', async () => {
    api.getAdminEditorAccounts.mockResolvedValue(
      page([{ ...item, status: 'rejected', accountName: 'Utilisateur supprimé', houseName: '', website: null, message: null, decidedAt: '2026-12-02T10:00:00.000Z', decidedByName: 'Sam' }]),
    );
    render(<EditorAccountsAdmin />);
    expect(await screen.findByText('Maison effacée')).toBeInTheDocument();
  });
});
