import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, ActionLogPage, UserActionLogItem } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider } from '../lib/role';
import MonActiviteClient from '../components/actionlog/MonActiviteClient';
import { ActionLogPicker, PersonActionLog } from '../components/admin/ActionLogAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';
import { actionDetail } from '../components/actionlog/ActionLogTable';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const api = vi.hoisted(() => ({ getMyActionLog: vi.fn(), adminList: vi.fn(), adminExportUrl: vi.fn((path: string) => `${path}/export`), getActionLogPeople: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/admin/journal/u9', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const item = (over: Partial<UserActionLogItem> = {}): UserActionLogItem => ({
  id: 'l1', action: 'login', targetType: null, targetId: null, targetHref: null, metadata: null, ip: '203.0.113.9', userAgent: 'Mozilla/5.0 Firefox/133.0', createdAt: '2026-12-14T10:00:00.000Z', ...over,
});
const page = (items: UserActionLogItem[], over: Partial<ActionLogPage> = {}): ActionLogPage => ({ items, page: 1, pageSize: 20, total: items.length, ...over });
const session = (role: AccountSummary['role'] = 'utilisateur', signedIn = true) => ({ account: signedIn ? ({ id: 'me', role } as AccountSummary) : null, loading: false, refresh: vi.fn(), logout: vi.fn() });
const as = (ui: React.ReactNode, role: AccountSummary['role'] = 'utilisateur', signedIn = true) =>
  render(<SessionContext.Provider value={session(role, signedIn)}><RoleSimulationProvider>{ui}</RoleSimulationProvider></SessionContext.Provider>);

beforeEach(() => vi.clearAllMocks());

describe('Mon activité (AD-10, self view)', () => {
  it('a real table, newest first, French labels, a link where the target has a page, details on demand', async () => {
    const user = userEvent.setup();
    api.getMyActionLog.mockResolvedValue(page([
      item({ id: 'a', action: 'group_change', targetType: 'work', targetId: 'w1', targetHref: '/oeuvre/lames-de-brume', metadata: { kind: 'left' }, ip: null, userAgent: null }),
      item({ id: 'b' }),
    ]));
    as(<MonActiviteClient />);
    const table = await screen.findByRole('table', { name: 'Mon activité' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Action', 'Cible', 'Détails']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveClass('ep-row-hover');
    expect(rows[0]).toHaveTextContent('Changement dans un groupe');
    expect(within(rows[0]).getByRole('link', { name: 'Œuvre' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
    expect(rows[1]).toHaveTextContent('Connexion');
    await user.click(within(rows[0]).getByText('Détails'));
    expect(rows[0]).toHaveTextContent('Départ du groupe');
    await user.click(within(rows[1]).getByText('Détails'));
    expect(rows[1]).toHaveTextContent('Adresse IP : 203.0.113.9');
    expect(rows[1]).toHaveTextContent('Navigateur : Mozilla/5.0 Firefox/133.0');
    expect(api.getMyActionLog).toHaveBeenCalledWith({ page: 1 });
  });

  it('filters auto-apply (type and date range, back to page 1) and the pages are labelled', async () => {
    const user = userEvent.setup();
    api.getMyActionLog.mockResolvedValue(page([item()], { total: 45 }));
    as(<MonActiviteClient />);
    const nav = await screen.findByRole('navigation', { name: 'Pages du journal' });
    expect(nav).toHaveTextContent('Page 1 sur 3');
    await user.click(within(nav).getByRole('button', { name: 'Suivant' }));
    await waitFor(() => expect(api.getMyActionLog).toHaveBeenLastCalledWith({ page: 2 }));
    await user.click(await screen.findByRole('combobox', { name: "Type d'action" }));
    await user.click(await screen.findByRole('option', { name: 'Connexion' }));
    await waitFor(() => expect(api.getMyActionLog).toHaveBeenLastCalledWith({ page: 1, action: 'login' }));
    await user.type(screen.getByLabelText('Du'), '2026-12-01');
    await waitFor(() => expect(api.getMyActionLog).toHaveBeenLastCalledWith({ page: 1, action: 'login', from: new Date('2026-12-01T00:00:00').toISOString() }));
    await user.type(screen.getByLabelText('Au'), '2026-12-14');
    await waitFor(() =>
      expect(api.getMyActionLog).toHaveBeenLastCalledWith({ page: 1, action: 'login', from: new Date('2026-12-01T00:00:00').toISOString(), to: new Date('2026-12-14T23:59:59.999').toISOString() }),
    );
  });

  it('loading skeleton, empty and error states', async () => {
    let resolve!: (v: ActionLogPage) => void;
    api.getMyActionLog.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { unmount } = as(<MonActiviteClient />);
    expect(await screen.findByRole('status', { name: 'Chargement du journal' })).toBeInTheDocument();
    resolve(page([]));
    expect(await screen.findByText('Aucune activité enregistrée.')).toBeInTheDocument();
    unmount();
    api.getMyActionLog.mockRejectedValue({ statusCode: 403, message: 'x' });
    as(<MonActiviteClient />);
    expect(await screen.findByText('Impossible de charger le journal.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('the detail line is read per action type (the same code means different things in different sources)', () => {
    expect(actionDetail(item({ action: 'article_action', metadata: { action: 'reject' } }))).toBe('Article refusé');
    expect(actionDetail(item({ action: 'contest_action', metadata: { action: 'reject' } }))).toBe('Participation refusée');
    expect(actionDetail(item({ action: 'contest_action', metadata: { action: 'reviewer-add', accountId: 'p1' } }))).toBe('Membre du jury ajouté');
    expect(actionDetail(item({ action: 'moderation', metadata: { action: 'delete' } }))).toBe('Contenu supprimé');
    // Task 35: a house name decision says which way, from what to what.
    expect(actionDetail(item({ action: 'house_name_decided', metadata: { action: 'approve', from: 'Maison Kodama', to: 'Kodama Manga' } }))).toBe('Nouveau nom validé : Maison Kodama → Kodama Manga');
    expect(actionDetail(item({ action: 'house_name_decided', metadata: { action: 'refuse', from: 'A', to: 'B', reason: 'Doublon' } }))).toBe('Nouveau nom refusé : A → B');
    // CS-11: a rights change or consent names its agreement version; a contract co-signature carries nothing more.
    expect(actionDetail(item({ action: 'rights_agreement_updated', metadata: { version: 3 } }))).toBe('Version 3');
    expect(actionDetail(item({ action: 'rights_consented', metadata: { version: 3 } }))).toBe('Version 3');
    expect(actionDetail(item({ action: 'contract_signature', metadata: null }))).toBeNull();
    expect(actionDetail(item({ action: 'subscription_cancel' }))).toBeNull();
    // AD-14: a status move reads as one, the other kinds by their label; never a body (the log holds none).
    expect(actionDetail(item({ action: 'support_ticket_action', metadata: { kind: 'status', from: 'new', to: 'open' } }))).toBe('Statut : Nouveau → Ouvert');
    expect(actionDetail(item({ action: 'support_ticket_action', metadata: { kind: 'assign', assigneeId: 'a1' } }))).toBe('Responsable modifié');
    expect(actionDetail(item({ action: 'support_ticket_action', metadata: { kind: 'reply' } }))).toBe('Réponse envoyée');
    // AD-11: which kind of conversation was read, or a person's list; never content (the log holds none).
    expect(actionDetail(item({ action: 'message_oversight_view', targetType: 'conversation', metadata: { type: 'dm', participantIds: ['a', 'b'], motive: 'signalement', reportId: 'r1' } }))).toBe('Conversation privée, motif : Signalement');
    expect(actionDetail(item({ action: 'message_oversight_view', targetType: 'conversation', metadata: { type: 'salon' } }))).toBe('Le Comptoir');
    expect(actionDetail(item({ action: 'message_oversight_view', targetType: 'account' }))).toBe('Liste des conversations');
  });

  it('the table keeps its table semantics on every width (never display: block on table parts)', () => {
    const css = readFileSync(join(__dirname, '../components/actionlog/actionLog.css'), 'utf8');
    expect(css).not.toMatch(/display:\s*(block|grid)\b/);
  });

  it('signed out: a prompt to sign in, no request', () => {
    as(<MonActiviteClient />, 'utilisateur', false);
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=%2Fmon-activite');
    expect(api.getMyActionLog).not.toHaveBeenCalled();
  });
});

describe('Journal d’activité (AD-10, staff view)', () => {
  it('is a console section for admin and maintainer', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/journal')).toEqual(expect.objectContaining({ label: "Journal d'activité", roles: ['admin', 'maintainer'] }));
  });

  it('the picker searches people by name (debounced) and links to their log', async () => {
    const user = userEvent.setup();
    api.getActionLogPeople.mockResolvedValue({ items: [{ id: 'u9', displayName: 'Hugo Meyer', slug: 'hugo', role: 'utilisateur' }] });
    as(<ActionLogPicker />, 'maintainer');
    expect(screen.getByText('Saisissez au moins deux lettres du nom.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Rechercher une personne'), 'Hu');
    expect(await screen.findByRole('link', { name: /Hugo Meyer/ })).toHaveAttribute('href', '/admin/journal/u9');
    expect(api.getActionLogPeople).toHaveBeenCalledTimes(1);
    expect(api.getActionLogPeople).toHaveBeenCalledWith('Hu');
  });

  it('embedded drops the heading and the change-person link; the default keeps them', async () => {
    api.adminList.mockResolvedValue({ items: [], total: 0, page: 1, size: 25, person: { id: 'u9', displayName: 'Hugo Meyer' } });
    const { unmount } = as(<PersonActionLog id="u9" />, 'admin');
    expect(await screen.findByRole('heading', { name: "Journal d'activité" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Changer de personne' })).toBeInTheDocument();
    unmount();
    as(<PersonActionLog id="u9" embedded />, 'admin');
    await screen.findByRole('region', { name: "Journal d'activité de Hugo Meyer" });
    expect(screen.queryByRole('link', { name: 'Changer de personne' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: "Journal d'activité" })).not.toBeInTheDocument();
  });

  it('an unknown or erased person is said so, not « impossible de charger »', async () => {
    api.adminList.mockRejectedValue({ statusCode: 404, message: 'Compte introuvable.' });
    as(<PersonActionLog id="u404" />, 'admin');
    expect(await screen.findByText("Ce compte n'existe pas ou a été supprimé.")).toBeInTheDocument();
    expect(screen.queryByText('Impossible de charger la liste.')).not.toBeInTheDocument();
  });

  it("a person's log is an AD-1 table: named, sortable by date and action, filtered, exportable, details on demand", async () => {
    api.adminList.mockResolvedValue({
      items: [item({ action: 'role_change', targetType: 'account', targetId: 'p1', targetHref: '/lea-martin', metadata: { oldRole: 'utilisateur', newRole: 'maintainer' }, ip: null, userAgent: null }), item({ id: 'l2' })],
      total: 2, page: 1, size: 25, person: { id: 'u9', displayName: 'Hugo Meyer' },
    });
    const user = userEvent.setup();
    as(<PersonActionLog id="u9" />, 'admin');
    const section = await screen.findByRole('region', { name: "Journal d'activité de Hugo Meyer" });
    expect(section).toHaveTextContent('Rôle modifié');
    expect(api.adminList).toHaveBeenCalledWith('/admin/users/u9/action-log', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: {} });
    for (const h of ['Date', 'Action', 'Cible', 'Détails']) expect(within(section).getByRole('columnheader', { name: new RegExp(h) })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Date' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Action' })).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Compte' })).toHaveAttribute('href', '/lea-martin');
    expect(within(section).getByText('Membre → Modération', { exact: false })).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Exporter' })).toHaveAttribute('href', '/admin/users/u9/action-log/export');
    const rows = within(section).getAllByRole('row').slice(1);
    await user.click(within(rows[1]!).getByText('Détails'));
    expect(rows[1]).toHaveTextContent('Adresse IP : 203.0.113.9');
    expect(screen.getByRole('link', { name: 'Changer de personne' })).toHaveAttribute('href', '/admin/journal');
  });
});
