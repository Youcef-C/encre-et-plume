import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, AdminAppealItem, AdminListResponse, AdminUsersResponse, SanctionDto } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import UsersAdmin from '../components/admin/UsersAdmin';
import AppealsAdmin from '../components/admin/AppealsAdmin';
import SanctionsClient from '../components/sanctions/SanctionsClient';
import AppealLinkClient from '../components/sanctions/AppealLinkClient';
import SanctionBanner from '../components/SanctionBanner';

const api = vi.hoisted(() => ({
  adminList: vi.fn(),
  adminExportUrl: vi.fn((path: string) => `http://api.test${path}/export?`),
  changeUserRole: vi.fn(),
  bulkUsers: vi.fn(),
  resendUserVerificationEmail: vi.fn(),
  getUserSanctions: vi.fn(),
  liftSanction: vi.fn(),
  adminList: vi.fn(),
  adminExportUrl: vi.fn(() => '/export'),
  decideAppeal: vi.fn(),
  getMySanctions: vi.fn(),
  acknowledgeSanction: vi.fn(),
  appealMySanction: vi.fn(),
  getSanctionByToken: vi.fn(),
  appealByToken: vi.fn(),
}));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const SP = new URLSearchParams('token=tok');
vi.mock('next/navigation', () => ({ useSearchParams: () => SP, usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));

const sanction = (over: Partial<SanctionDto> = {}): SanctionDto => ({
  id: 's1', level: 'suspension', reason: 'Liens promotionnels', startsAt: '2026-12-14T10:00:00.000Z', endsAt: '2026-12-21T10:00:00.000Z', active: true,
  liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null, ...over,
});
const session = (role: AccountSummary['role'] = 'utilisateur') => ({ account: { id: 'me', role } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() });
const as = (ui: React.ReactNode, role: AccountSummary['role'] = 'utilisateur') =>
  render(<SessionContext.Provider value={session(role)}><RoleSimulationProvider>{ui}</RoleSimulationProvider></SessionContext.Provider>);

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.adminExportUrl.mockImplementation((path: string) => `http://api.test${path}/export?`);
});

describe('the sanctioned person: notice and appeal (AD-13)', () => {
  it('shows level, motif and end date, then files one appeal and reloads', async () => {
    const user = userEvent.setup();
    api.getMySanctions.mockResolvedValueOnce({ items: [sanction()], nextCursor: null }).mockResolvedValue({ nextCursor: null, items: [sanction({ appeal: { id: 'a1', status: 'pending', message: 'Erreur', decisionNote: null, decidedAt: null, createdAt: '2026-12-14T11:00:00.000Z' } })] });
    api.appealMySanction.mockResolvedValue({});
    as(<SanctionsClient />);
    expect(await screen.findByText(/Votre compte est suspendu jusqu'au/)).toBeInTheDocument();
    expect(screen.getByText('Liens promotionnels')).toBeInTheDocument();
    expect(screen.getByText('Suspension temporaire, 7 j')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Faire appel' }));
    await user.click(screen.getByRole('button', { name: "Envoyer l'appel" }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Écrivez votre message.');
    await user.type(screen.getByLabelText('Votre message'), 'Erreur');
    await user.click(screen.getByRole('button', { name: "Envoyer l'appel" }));
    await waitFor(() => expect(api.appealMySanction).toHaveBeenCalledWith('s1', 'Erreur'));
    expect(await screen.findByText("Appel envoyé, en cours d'examen.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Faire appel' })).not.toBeInTheDocument();
  });

  it('shows the decision and the note once decided, with no new appeal', async () => {
    api.getMySanctions.mockResolvedValue({ nextCursor: null, items: [sanction({ appeal: { id: 'a1', status: 'reduced', message: 'Erreur', decisionNote: 'Durée revue', decidedAt: '2026-12-15T10:00:00.000Z', createdAt: '2026-12-14T11:00:00.000Z' } })] });
    as(<SanctionsClient />);
    expect(await screen.findByText('Appel examiné : Sanction réduite.')).toBeInTheDocument();
    expect(screen.getByText(/Durée revue/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Faire appel' })).not.toBeInTheDocument();
  });

  it('a warning is acknowledged with « J\'ai compris »', async () => {
    const user = userEvent.setup();
    api.getMySanctions.mockResolvedValue({ items: [sanction({ level: 'warning', endsAt: null })], nextCursor: null });
    api.acknowledgeSanction.mockResolvedValue(undefined);
    as(<SanctionsClient />);
    await user.click(await screen.findByRole('button', { name: "J'ai compris" }));
    await waitFor(() => expect(api.acknowledgeSanction).toHaveBeenCalledWith('s1'));
  });

  it('empty state', async () => {
    api.getMySanctions.mockResolvedValue({ items: [], nextCursor: null });
    as(<SanctionsClient />);
    expect(await screen.findByText('Aucune sanction sur votre compte.')).toBeInTheDocument();
  });

  it('a banned person appeals from the signed link, with no session', async () => {
    const user = userEvent.setup();
    api.getSanctionByToken.mockResolvedValue({ sanction: sanction({ level: 'ban', endsAt: null }) });
    api.appealByToken.mockResolvedValue({});
    render(<AppealLinkClient />);
    expect(await screen.findByText('Votre compte est banni.')).toBeInTheDocument();
    expect(api.getSanctionByToken).toHaveBeenCalledWith('tok');
    await user.click(screen.getByRole('button', { name: 'Faire appel' }));
    await user.type(screen.getByLabelText('Votre message'), 'Je conteste');
    await user.click(screen.getByRole('button', { name: "Envoyer l'appel" }));
    await waitFor(() => expect(api.appealByToken).toHaveBeenCalledWith('tok', 'Je conteste'));
  });

  it('an invalid link says so', async () => {
    api.getSanctionByToken.mockRejectedValue({ statusCode: 401, message: 'x' });
    render(<AppealLinkClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Ce lien d'appel n'est plus valable.");
  });

  it('the banner reads /auth/me (no request of its own): a running suspension links to the detail, nothing without a notice', async () => {
    const { unmount } = render(<SessionContext.Provider value={{ ...session(), account: { id: 'me', role: 'utilisateur', sanctionNotice: { id: 's1', level: 'suspension', endsAt: '2026-12-21T10:00:00.000Z', appealed: false } } as AccountSummary }}><SanctionBanner /></SessionContext.Provider>);
    expect(screen.getByRole('status', { name: 'Sanction sur votre compte' })).toHaveTextContent("Votre compte est suspendu jusqu'au");
    expect(screen.getByRole('link', { name: /Voir le détail et faire appel/ })).toHaveAttribute('href', '/sanctions');
    expect(api.getMySanctions).not.toHaveBeenCalled();
    unmount();
    as(<SanctionBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a long list shows « Voir plus » and appends the next page', async () => {
    const user = userEvent.setup();
    api.getMySanctions.mockResolvedValueOnce({ items: [sanction()], nextCursor: 's1' }).mockResolvedValueOnce({ items: [sanction({ id: 's0', reason: 'Ancien motif' })], nextCursor: null });
    as(<SanctionsClient />);
    await user.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(await screen.findByText('Ancien motif')).toBeInTheDocument();
    expect(api.getMySanctions).toHaveBeenLastCalledWith('s1');
    expect(screen.queryByRole('button', { name: 'Voir plus' })).not.toBeInTheDocument();
  });

  it('« Voir plus »: a failed page says so (and can be retried); a double click appends the page once', async () => {
    const user = userEvent.setup();
    let release!: (v: unknown) => void;
    api.getMySanctions
      .mockResolvedValueOnce({ items: [sanction()], nextCursor: 's1' })
      .mockRejectedValueOnce({ statusCode: 500, message: 'x' })
      .mockImplementationOnce(() => new Promise((r) => (release = r)));
    as(<SanctionsClient />);
    await user.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger la suite.');
    await user.click(screen.getByRole('button', { name: 'Voir plus' }));
    await user.click(screen.getByRole('button', { name: 'Voir plus' })); // still in flight: ignored
    release({ items: [sanction({ id: 's0', reason: 'Ancien motif' })], nextCursor: null });
    expect(await screen.findByText('Ancien motif')).toBeInTheDocument();
    expect(screen.getAllByText('Ancien motif')).toHaveLength(1);
    expect(api.getMySanctions).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

async function openAppeal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: "Ouvrir l'appel de Hugo Meyer" }));
}

describe('staff: appeals queue (AD-13)', () => {
  const queue: AdminListResponse<AdminAppealItem> = {
    items: [{ id: 'a1', status: 'pending', message: 'Je ne savais pas.', createdAt: '2026-12-14T11:00:00.000Z', decisionNote: null, decidedAt: null, decidedByName: null, userId: 'u9', userName: 'Hugo Meyer', sanction: { id: 's1', level: 'suspension', reason: 'Liens promotionnels', startsAt: '2026-12-14T10:00:00.000Z', endsAt: '2026-12-21T10:00:00.000Z', active: true } }],
    page: 1, size: 25, total: 1,
  };

  it('decides: the response note is required, then Réduire sends the new duration', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(queue);
    api.decideAppeal.mockResolvedValue(undefined);
    as(<AppealsAdmin />, 'maintainer');
    await openAppeal(user);
    expect(within(screen.getByRole('dialog')).getByText(/Je ne savais pas\./)).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Décision pour Hugo Meyer' }));
    await user.click(await screen.findByRole('option', { name: 'Réduire' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer la décision pour Hugo Meyer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Écrivez la réponse');
    await user.type(screen.getByLabelText('Réponse envoyée à la personne'), 'Première infraction');
    await user.click(screen.getByRole('button', { name: 'Enregistrer la décision pour Hugo Meyer' }));
    await waitFor(() => expect(api.decideAppeal).toHaveBeenCalledWith('a1', { status: 'reduced', decisionNote: 'Première infraction', durationHours: 24 }));
    expect(await screen.findByText(/Décision enregistrée pour Hugo Meyer/)).toBeInTheDocument();
  });

  it('lists the appeals in a table with sorts, filters, an export and a selection export', async () => {
    api.adminList.mockResolvedValue(queue);
    as(<AppealsAdmin />, 'maintainer');
    expect(await screen.findByRole('button', { name: "Ouvrir l'appel de Hugo Meyer" })).toBeInTheDocument();
    expect(api.adminList).toHaveBeenCalledWith('/admin/appeals', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: { token: ['tok'] } }); // the mocked URL also carries the link token
    for (const h of ['Personne', 'Sanction', 'Statut', 'Dépôt']) expect(screen.getByRole('columnheader', { name: new RegExp(h) })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }));
    expect(screen.getByRole('link', { name: 'Exporter la sélection' })).toBeInTheDocument();
  });

  it('a warning appeal offers Maintenir and Lever only (no reduction)', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue({ ...queue, items: [{ ...queue.items[0], sanction: { ...queue.items[0].sanction, level: 'warning', endsAt: null } }] });
    as(<AppealsAdmin />);
    await openAppeal(user);
    await user.click(await screen.findByRole('combobox', { name: 'Décision pour Hugo Meyer' }));
    expect(screen.queryByRole('option', { name: 'Réduire' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Lever' })).toBeInTheDocument();
  });

  it('an appeal on an ended suspension can only be « Classé » (no Lever, no Réduire)', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue({ ...queue, items: [{ ...queue.items[0], sanction: { ...queue.items[0].sanction, active: false } }] });
    api.decideAppeal.mockResolvedValue(undefined);
    as(<AppealsAdmin />);
    await openAppeal(user);
    await user.click(await screen.findByRole('combobox', { name: 'Décision pour Hugo Meyer' }));
    expect(screen.queryByRole('option', { name: 'Lever' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Classer' }));
    await user.type(screen.getByLabelText('Réponse envoyée à la personne'), 'Suspension terminée');
    await user.click(screen.getByRole('button', { name: 'Enregistrer la décision pour Hugo Meyer' }));
    await waitFor(() => expect(api.decideAppeal).toHaveBeenCalledWith('a1', { status: 'closed', decisionNote: 'Suspension terminée', durationHours: undefined }));
  });

  it('empty and error states', async () => {
    api.adminList.mockResolvedValueOnce({ items: [], page: 1, size: 25, total: 0 });
    const { unmount } = as(<AppealsAdmin />);
    expect(await screen.findByText('Aucun appel')).toBeInTheDocument();
    unmount();
    api.adminList.mockRejectedValue({ statusCode: 403, message: 'x' });
    as(<AppealsAdmin />);
    expect(await screen.findByText('Impossible de charger la liste.')).toBeInTheDocument();
  });
});

describe('staff: users console (AD-13)', () => {
  const users: AdminUsersResponse = {
    items: [{ id: 'u9', displayName: 'Hugo Meyer', email: 'h@x.fr', role: 'utilisateur', slug: 'hugo', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'suspended', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: ['suspension'], banReason: null, bannedAt: null, suspendedUntil: '2026-12-21T10:00:00.000Z' }],
    page: 1, size: 25, total: 1,
  };

  it('shows « Suspendu jusqu\'au … », opens the history and lifts the active sanction with a motif', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(users);
    api.getUserSanctions.mockResolvedValue({ nextCursor: null, items: [{ ...sanction(), actorName: 'Admin', liftedByName: null }] });
    api.liftSanction.mockResolvedValue(undefined);
    as(<UsersAdmin />, 'admin');
    expect(await screen.findByText(/Suspendu jusqu'au/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Historique des sanctions de Hugo Meyer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctions de Hugo Meyer' });
    expect(await within(dialog).findByText('Liens promotionnels')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Lever la sanction de Hugo Meyer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la levée pour Hugo Meyer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif de la levée.');
    await user.type(within(dialog).getByLabelText('Motif de la levée'), 'Erreur de modération');
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer la levée pour Hugo Meyer' }));
    await waitFor(() => expect(api.liftSanction).toHaveBeenCalledWith('s1', 'Erreur de modération'));
  });

  it("AD-10: each row links to the person's action log", async () => {
    api.adminList.mockResolvedValue(users);
    as(<UsersAdmin />, 'admin');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: "Journal d'activité de Hugo Meyer" })).toHaveAttribute('href', '/admin/journal/u9');
  });

  it('the history « Voir plus » shows a visible error when the next page fails', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(users);
    api.getUserSanctions.mockResolvedValueOnce({ nextCursor: 's1', items: [{ ...sanction(), actorName: 'Admin', liftedByName: null }] }).mockRejectedValueOnce({ statusCode: 500, message: 'x' });
    as(<UsersAdmin />, 'admin');
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Historique des sanctions de Hugo Meyer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctions de Hugo Meyer' });
    await user.click(await within(dialog).findByRole('button', { name: 'Voir plus' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Impossible de charger la suite.');
  });

  it('the row « Suspendre » issues a suspension with its duration through the AD-6 dialog', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue({ ...users, items: [{ ...users.items[0], status: 'active', suspendedUntil: null, sanctionTypes: [] }] });
    api.bulkUsers.mockResolvedValue({ done: 1, failed: [] });
    as(<UsersAdmin />, 'admin');
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Suspendre Hugo Meyer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Suspendre' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Durée de la suspension' }));
    await user.click(await screen.findByRole('option', { name: '30 jours' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Spam');
    await user.click(within(dialog).getByRole('button', { name: 'Suspendre' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u9'], action: 'suspend', reason: 'Spam', durationHours: 720 }));
    expect(await screen.findByText('1 compte traité')).toBeInTheDocument();
  });

  it('the row « Avertir » sends a warning without a duration', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue({ ...users, items: [{ ...users.items[0], status: 'active', suspendedUntil: null, sanctionTypes: [] }] });
    api.bulkUsers.mockResolvedValue({ done: 1, failed: [] });
    as(<UsersAdmin />, 'admin');
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Avertir Hugo Meyer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Avertir' });
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Ton');
    await user.click(within(dialog).getByRole('button', { name: 'Avertir' }));
    await waitFor(() => expect(api.bulkUsers).toHaveBeenCalledWith({ ids: ['u9'], action: 'warn', reason: 'Ton' }));
  });
});
