// AD-6: bulk role and sanction actions on the users table, and the per-row sanction, lift and resend actions.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminSanctionDto, AdminUserRow, AdminUsersResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import UsersAdmin from '../components/admin/UsersAdmin';

const api = vi.hoisted(() => ({
  adminList: vi.fn(),
  adminExportUrl: (path: string) => `http://api.test${path}/export?`,
  changeUserRole: vi.fn(),
  bulkUsers: vi.fn(),
  getUserSanctions: vi.fn(),
  liftSanction: vi.fn(),
  resendUserVerificationEmail: vi.fn(),
}));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/utilisateurs', useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

const row = (over: Partial<AdminUserRow>): AdminUserRow => ({
  id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z',
  status: 'suspended', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: ['suspension'],
  banReason: null, bannedAt: null, suspendedUntil: '2026-12-21T10:00:00.000Z', ...over,
});
const PAGE: AdminUsersResponse = {
  items: [
    row({}),
    row({ id: 'u3', displayName: 'Léa Fabre', email: 'lea@example.com', role: 'editor', slug: 'lea', emailVerified: false }),
    row({ id: 'u2', displayName: 'Sam Roche', email: 'sam@example.com', role: 'admin', slug: 'sam', status: 'active', sanctionTypes: [], suspendedUntil: null }),
  ],
  page: 1,
  size: 25,
  total: 3,
};

beforeEach(() => {
  api.adminList.mockReset().mockResolvedValue(PAGE);
  api.bulkUsers.mockReset().mockResolvedValue({ done: 2, failed: [] });
  api.getUserSanctions.mockReset();
  api.liftSanction.mockReset().mockResolvedValue(undefined);
  api.resendUserVerificationEmail.mockReset().mockResolvedValue(undefined);
});

const renderAs = (id = 'me') =>
  render(
    <SessionContext.Provider value={{ account: { id, role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <UsersAdmin />
    </SessionContext.Provider>,
  );

/** Selects Yuki and Léa, then runs a bulk action from the selection bar. */
async function bulk(user: ReturnType<typeof userEvent.setup>, label: string) {
  await screen.findByText('Yuki Moreau');
  const boxes = screen.getAllByRole('checkbox', { name: 'Sélectionner la ligne' });
  await user.click(boxes[0]);
  await user.click(boxes[1]);
  await user.click(within(screen.getByRole('region', { name: 'Actions groupées' })).getByRole('button', { name: label }));
  return screen.findByRole('dialog', { name: label });
}
const menu = async (user: ReturnType<typeof userEvent.setup>, row: number) => {
  await screen.findByText('Yuki Moreau');
  await user.click(screen.getAllByRole('button', { name: 'Actions' })[row]);
};

describe('bulk actions (AD-6)', () => {
  it('the bar offers the role, sanction and lift actions next to the export; Bannir is the destructive one', async () => {
    const user = userEvent.setup();
    renderAs();
    await screen.findByText('Yuki Moreau');
    await user.click(screen.getAllByRole('checkbox', { name: 'Sélectionner la ligne' })[0]);
    const bar = screen.getByRole('region', { name: 'Actions groupées' });
    for (const name of ['Changer le rôle', 'Avertir', 'Suspendre', 'Bannir', 'Lever les sanctions']) expect(within(bar).getByRole('button', { name })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Bannir' })).toHaveClass('ep-btn-compact--danger');
    expect(within(bar).getByRole('link', { name: 'Exporter la sélection' })).toBeInTheDocument();
  });

  it('« Bannir » needs one shared reason, sends the selection, then reports what was not processed', async () => {
    api.bulkUsers.mockResolvedValue({ done: 1, failed: [{ id: 'u3', reason: 'Ce compte est déjà banni.' }] });
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Bannir');
    expect(within(dialog).getByText('2 comptes sélectionnés')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez un motif de 3 caractères au moins.');
    expect(api.bulkUsers).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Spam répété');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1', 'u3'], action: 'ban', reason: 'Spam répété' }));
    expect(await within(dialog).findByText('1 compte traité, 1 non traité')).toBeInTheDocument();
    expect(within(dialog).getByText('Léa Fabre')).toBeInTheDocument();
    expect(within(dialog).getByText(/Ce compte est déjà banni\./)).toBeInTheDocument();
    const calls = api.adminList.mock.calls.length;
    await user.click(within(dialog).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.adminList.mock.calls.length).toBeGreaterThan(calls)); // the table reloads, the selection is cleared
  });

  it('a fully processed batch closes the dialog and says how many accounts were processed', async () => {
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Avertir');
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Ton agressif');
    await user.click(within(dialog).getByRole('button', { name: 'Avertir' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1', 'u3'], action: 'warn', reason: 'Ton agressif' }));
    expect(await screen.findByText('2 comptes traités')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('« Suspendre » asks for the duration in days', async () => {
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Suspendre');
    await user.click(within(dialog).getByRole('combobox', { name: 'Durée de la suspension' }));
    await user.click(await screen.findByRole('option', { name: '30 jours' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Spam');
    await user.click(within(dialog).getByRole('button', { name: 'Suspendre' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1', 'u3'], action: 'suspend', reason: 'Spam', durationHours: 720 }));
  });

  it('« Lever les sanctions » counts the holders of the chosen type, warns about a ban, then lifts that type', async () => {
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Lever les sanctions');
    expect(within(dialog).getByText('2 personnes ont une suspension active')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: 'Type de sanction à lever' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    expect(within(dialog).getByText('Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Lever' })).toBeDisabled(); // nobody holds one
    await user.click(within(dialog).getByRole('combobox', { name: 'Type de sanction à lever' }));
    await user.click(await screen.findByRole('option', { name: 'Suspension temporaire' }));
    await user.type(within(dialog).getByLabelText('Motif de la levée'), 'Erreur de modération');
    await user.click(within(dialog).getByRole('button', { name: 'Lever' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1', 'u3'], action: 'lift', liftType: 'suspension', reason: 'Erreur de modération' }));
  });

  it('« Changer le rôle » never offers admin', async () => {
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Changer le rôle');
    await user.click(within(dialog).getByRole('combobox', { name: 'Nouveau rôle' }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['Membre', 'Édition', 'Modération']);
    await user.click(screen.getByRole('option', { name: 'Modération' }));
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1', 'u3'], action: 'role', role: 'maintainer' }));
  });

  it('a refused batch shows the server message and keeps the dialog open', async () => {
    api.bulkUsers.mockRejectedValue({ statusCode: 403, message: 'Accès refusé.' });
    const user = userEvent.setup();
    renderAs();
    const dialog = await bulk(user, 'Avertir');
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Ton agressif');
    await user.click(within(dialog).getByRole('button', { name: 'Avertir' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Accès refusé.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('row actions (AD-6)', () => {
  it('sanctions one person through the same dialog; never oneself nor an admin account', async () => {
    api.bulkUsers.mockResolvedValue({ done: 1, failed: [] });
    const user = userEvent.setup();
    renderAs('u3');
    await menu(user, 1); // oneself
    expect(screen.queryByRole('menuitem', { name: 'Bannir Léa Fabre' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menu(user, 2); // an admin
    expect(screen.queryByRole('menuitem', { name: 'Avertir Sam Roche' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menu(user, 0);
    await user.click(screen.getByRole('menuitem', { name: 'Bannir Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bannir' });
    expect(within(dialog).getByText('Yuki Moreau')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Harcèlement répété');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u1'], action: 'ban', reason: 'Harcèlement répété' }));
    expect(await screen.findByText('1 compte traité')).toBeInTheDocument();
  });

  it('« Lever la sanction » lists the active sanctions and lifts the one picked', async () => {
    const s = (over: Partial<AdminSanctionDto>): AdminSanctionDto => ({
      id: 's1', level: 'suspension', reason: 'Spam', startsAt: '2026-12-14T10:00:00.000Z', endsAt: '2026-12-21T10:00:00.000Z', active: true,
      liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null, actorName: 'Admin', liftedByName: null, ...over,
    });
    api.getUserSanctions.mockResolvedValue({
      nextCursor: null,
      items: [s({}), s({ id: 's2', level: 'ban', endsAt: null }), s({ id: 's3', level: 'warning', endsAt: null, active: false, liftedAt: '2026-12-15T10:00:00.000Z' })],
    });
    const user = userEvent.setup();
    renderAs();
    await menu(user, 0);
    await user.click(screen.getByRole('menuitem', { name: 'Lever la sanction de Yuki Moreau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lever la sanction' });
    await waitFor(() => expect(api.getUserSanctions).toHaveBeenCalledWith('u1'));
    await user.click(await within(dialog).findByRole('combobox', { name: 'Sanction à lever' }));
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2); // the lifted warning is not offered
    await user.click(screen.getByRole('option', { name: /Bannissement définitif/ }));
    expect(within(dialog).getByText('Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif de la levée'), 'Erreur de modération');
    await user.click(within(dialog).getByRole('button', { name: 'Lever' }));
    await waitFor(() => expect(api.liftSanction).toHaveBeenCalledWith('s2', 'Erreur de modération'));
    expect(api.bulkUsers).not.toHaveBeenCalled();
    expect(await screen.findByText('1 compte traité')).toBeInTheDocument();
  });

  it('« Renvoyer l’e-mail de vérification » is offered to unverified accounts only and confirms the sending', async () => {
    const user = userEvent.setup();
    renderAs();
    await menu(user, 0);
    expect(screen.queryByRole('menuitem', { name: /Renvoyer l’e-mail de vérification/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menu(user, 1);
    await user.click(screen.getByRole('menuitem', { name: 'Renvoyer l’e-mail de vérification à Léa Fabre' }));
    await waitFor(() => expect(api.resendUserVerificationEmail).toHaveBeenCalledWith('u3'));
    expect(await screen.findByText('E-mail de vérification envoyé.')).toBeInTheDocument();
  });

  it('a refused resend toasts the server message', async () => {
    api.resendUserVerificationEmail.mockRejectedValue({ statusCode: 409, message: 'Cette adresse est déjà vérifiée.' });
    const user = userEvent.setup();
    renderAs();
    await menu(user, 1);
    await user.click(screen.getByRole('menuitem', { name: 'Renvoyer l’e-mail de vérification à Léa Fabre' }));
    expect(await screen.findByText('Cette adresse est déjà vérifiée.')).toBeInTheDocument();
  });
});
