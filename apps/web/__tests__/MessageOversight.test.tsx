import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OversightConversationItem, OversightConversationsResponse, OversightThreadResponse } from '@encre-et-plume/shared';
import { MessageOversight, OversightThread, PersonConversations } from '../components/admin/MessageOversight';
import { ADMIN_SECTIONS } from '../components/admin/sections';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AdminConversationPage from '../app/admin/messages/[id]/page';
import AdminPersonConversationsPage from '../app/admin/messages/personne/[id]/page';

const api = vi.hoisted(() => ({ getOversightSalon: vi.fn(), adminList: vi.fn(), adminExportUrl: vi.fn((path: string) => `${path}/export`), getOversightThread: vi.fn(), getActionLogPeople: vi.fn() }));
vi.mock('../lib/api', () => api);
let search = '';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/admin/messages/personne/u9', useSearchParams: () => new URLSearchParams(search) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const conv = (over: Partial<OversightConversationItem> = {}): OversightConversationItem => ({
  id: 'c-dm',
  type: 'dm',
  name: null,
  participants: [
    { id: 'u9', displayName: 'Yuki Moreau' },
    { id: 'u7', displayName: 'Léa Martin' },
  ],
  participantCount: 2,
  project: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastMessageAt: '2026-12-14T10:00:00.000Z',
  messageCount: 12,
  ...over,
});
const SALON = conv({ id: 'c-salon', type: 'salon', name: 'Le Comptoir', participants: [], participantCount: 312, messageCount: 900 });
const list = (items: OversightConversationItem[], over: Partial<OversightConversationsResponse> = {}): OversightConversationsResponse => ({ items, page: 1, size: 25, total: items.length, person: null, ...over });
const thread = (over: Partial<OversightThreadResponse> = {}): OversightThreadResponse => ({
  conversation: conv(),
  items: [
    { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', body: 'Tu as vu la planche ?', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: '2026-12-14T09:05:00.000Z', replyTo: null, share: null },
    {
      id: 'm2',
      senderId: 'u7',
      senderName: 'Léa Martin',
      body: 'Oui, la voici.',
      attachments: [
        { mediaId: 'med-1', name: 'planche.png', kind: 'image', url: 'https://signed/planche.png' },
        { mediaId: 'med-2', name: 'script.pdf', kind: 'document', url: 'https://signed/script.pdf' },
      ],
      createdAt: '2026-12-14T10:00:00.000Z',
      editedAt: null,
      replyTo: { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', excerpt: 'Tu as vu la planche ?', deleted: false },
      share: null,
    },
    { id: 'm3', senderId: 'u9', senderName: 'Yuki Moreau', body: '', attachments: [], createdAt: '2026-12-14T10:05:00.000Z', editedAt: null, replyTo: null, share: { targetType: 'work', targetId: 'w1', title: 'Lames de Brume', url: '/oeuvre/lames-de-brume', imageUrl: null } },
    { id: 'm4', senderId: 'u7', senderName: 'Léa Martin', body: '', attachments: [], createdAt: '2026-12-14T10:06:00.000Z', editedAt: null, replyTo: null, share: null },
  ],
  page: 1,
  pageSize: 50,
  total: 2,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  search = '';
});

describe('Surveillance des messages (AD-11)', () => {
  it('is a console section for admin and maintainer', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/messages')).toEqual(expect.objectContaining({ label: 'Surveillance des messages', roles: ['admin', 'maintainer'] }));
  });

  it('opens on the public salon and a search by person, never a list of everyone’s conversations', async () => {
    const user = userEvent.setup();
    api.getOversightSalon.mockResolvedValue(list([SALON]));
    api.getActionLogPeople.mockResolvedValue({ items: [{ id: 'u9', displayName: 'Yuki Moreau', slug: 'yuki', role: 'utilisateur' }] });
    render(<MessageOversight />);
    expect(screen.getByRole('heading', { name: 'Surveillance des messages' })).toBeInTheDocument();
    expect(screen.getByText(/Chaque consultation est enregistrée dans le journal d'activité/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Le Comptoir/ })).toHaveAttribute('href', '/admin/messages/c-salon');
    expect(api.getOversightSalon).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText('Rechercher une personne'), 'Yu');
    expect(await screen.findByRole('link', { name: /Yuki Moreau/ })).toHaveAttribute('href', '/admin/messages/personne/u9');
  });

  it("a person's conversations: an AD-1 table, each row opening its thread with the purpose, sortable, exportable", async () => {
    api.adminList.mockResolvedValue(
      list([conv(), conv({ id: 'c-proj', type: 'group', name: null, project: { id: 'p1', title: 'Lames de Brume' }, messageCount: 1 })], { person: { id: 'u9', displayName: 'Yuki Moreau' } }),
    );
    render(<PersonConversations id="u9" motive="securite" />);
    expect(await screen.findByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeInTheDocument();
    // the person and the motive are fixed filters; the table's own state starts empty
    expect(api.adminList).toHaveBeenCalledWith('/admin/conversations', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: { participantId: ['u9'], motive: ['securite'] } });
    expect(screen.getByText('Motif : Sécurité des personnes')).toBeInTheDocument();
    for (const h of ['Conversation', 'Type', 'Messages', 'Membres', 'Créée le', 'Dernière activité']) expect(screen.getByRole('columnheader', { name: new RegExp(h) })).toBeInTheDocument();
    const [dm] = screen.getAllByRole('link', { name: /Yuki Moreau, Léa Martin/ });
    expect(dm).toHaveAttribute('href', '/admin/messages/c-dm?motif=securite'); // the purpose travels with the read
    expect(screen.getByRole('link', { name: /Projet : Lames de Brume/ })).toHaveAttribute('href', '/admin/messages/c-proj?motif=securite');
    const row = dm.closest('tr')!;
    expect(row).toHaveTextContent('Privé');
    expect(row).toHaveTextContent('12');
    expect(within(row).getByText(/14 décembre 2026/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dernière activité/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Créée le/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Messages/ })).not.toBeInTheDocument(); // counts are not sortable
    expect(screen.getByRole('link', { name: 'Exporter' })).toHaveAttribute('href', '/admin/conversations/export');
    expect(api.adminExportUrl).toHaveBeenCalledWith('/admin/conversations', expect.objectContaining({ filters: { participantId: ['u9'], motive: ['securite'] } }));
    expect(screen.getByRole('link', { name: 'Changer de personne' })).toHaveAttribute('href', '/admin/messages');
  });

  it("the page's own URL keys (motif, signalement) are never read as filters; the table's filters are", async () => {
    search = 'motif=signalement&signalement=r2&type=group';
    api.adminList.mockResolvedValue(list([conv()], { person: { id: 'u9', displayName: 'Yuki Moreau' } }));
    render(<PersonConversations id="u9" motive="signalement" reportId="r2" />);
    await screen.findByRole('heading', { name: 'Conversations de Yuki Moreau' });
    expect(api.adminList).toHaveBeenCalledWith('/admin/conversations', expect.objectContaining({ filters: { type: ['group'], participantId: ['u9'], motive: ['signalement'], reportId: ['r2'] } }));
  });

  it('empty, unknown person and loading states', async () => {
    api.adminList.mockResolvedValueOnce(list([], { person: { id: 'u9', displayName: 'Yuki Moreau' } }));
    const { unmount } = render(<PersonConversations id="u9" motive="securite" />);
    expect(screen.getByRole('status')).toHaveTextContent('Chargement');
    expect(await screen.findByText('Aucune conversation.')).toBeInTheDocument();
    unmount();

    api.adminList.mockRejectedValueOnce({ statusCode: 404, message: 'Compte introuvable.' });
    render(<PersonConversations id="u404" motive="securite" />);
    expect(await screen.findByText("Ce compte n'existe pas ou a été supprimé.")).toBeInTheDocument();
  });

  it('purpose (RGPD art. 5.2): without a motive, staff pick one from the fixed list before anything is read', async () => {
    const user = userEvent.setup();
    api.adminList.mockResolvedValue(list([conv()], { person: { id: 'u9', displayName: 'Yuki Moreau' } }));
    render(<PersonConversations id="u9" />);
    expect(api.adminList).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'Motif de la consultation' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choisir un motif', 'Signalement', 'Sécurité des personnes', 'Obligation légale']);
    await user.click(screen.getByRole('option', { name: 'Obligation légale' }));
    expect(await screen.findByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeInTheDocument();
    expect(api.adminList).toHaveBeenCalledWith('/admin/conversations', expect.objectContaining({ filters: { participantId: ['u9'], motive: ['obligation_legale'] } }));
  });

  it('entered from a report: the report id goes with every read and every link', async () => {
    api.adminList.mockResolvedValue(list([conv()], { person: { id: 'u9', displayName: 'Yuki Moreau' } }));
    render(<PersonConversations id="u9" motive="signalement" reportId="r2" />);
    expect(await screen.findByRole('link', { name: /Yuki Moreau, Léa Martin/ })).toHaveAttribute('href', '/admin/messages/c-dm?motif=signalement&signalement=r2');
    expect(api.adminList).toHaveBeenCalledWith('/admin/conversations', expect.objectContaining({ filters: { participantId: ['u9'], motive: ['signalement'], reportId: ['r2'] } }));

    api.getOversightThread.mockResolvedValue(thread());
    render(<OversightThread id="c-dm" motive="signalement" reportId="r2" />);
    expect(await screen.findByRole('log', { name: 'Messages de la conversation' })).toBeInTheDocument();
    expect(api.getOversightThread).toHaveBeenCalledWith('c-dm', 1, { motive: 'signalement', reportId: 'r2' });
  });

  it('a thread is read-only: the banner, a log region in order (sender, time, body, attachments inline), no composer', async () => {
    api.getOversightThread.mockResolvedValue(thread());
    render(<OversightThread id="c-dm" motive="securite" />);
    expect(await screen.findByRole('heading', { name: 'Yuki Moreau, Léa Martin' })).toBeInTheDocument();
    expect(api.getOversightThread).toHaveBeenCalledWith('c-dm', 1, { motive: 'securite' });
    const banner = screen.getByRole('note');
    expect(banner).toHaveTextContent('Lecture seule accès modération');
    expect(banner).not.toHaveTextContent('·');

    const log = screen.getByRole('log', { name: 'Messages de la conversation' });
    const items = within(log).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Yuki Moreau');
    expect(items[0]).toHaveTextContent('Tu as vu la planche ?');
    expect(items[0]).toHaveTextContent('modifié');
    expect(within(items[0]).getByText(/14 décembre 2026/).closest('time')).toHaveAttribute('dateTime', '2026-12-14T09:00:00.000Z');
    expect(within(items[1]).getByRole('img', { name: 'planche.png' })).toHaveAttribute('src', 'https://signed/planche.png');
    expect(within(items[1]).getByRole('link', { name: 'script.pdf' })).toHaveAttribute('href', 'https://signed/script.pdf');
    // MC-15 reply quote; PUB-5 share card; a share whose target is gone is said so, never an empty line
    expect(items[1]).toHaveTextContent('Tu as vu la planche ?');
    expect(within(items[2]).getByRole('link', { name: /Lames de Brume/ })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
    expect(items[3]).toHaveTextContent("Partage d'un contenu qui n'est plus disponible.");

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Envoyer/ })).not.toBeInTheDocument();
  });

  it('MC-10 × AD-5: staff read a removed message whole, marked « Retiré par la modération »', async () => {
    const t = thread();
    api.getOversightThread.mockResolvedValue({ ...t, items: [{ ...t.items[0], removedAt: '2026-12-15T08:00:00.000Z' }] });
    render(<OversightThread id="c-dm" motive="signalement" reportId="r7" />);
    const log = await screen.findByRole('log', { name: 'Messages de la conversation' });
    const item = within(log).getAllByRole('listitem')[0];
    expect(item).toHaveTextContent('Tu as vu la planche ?');
    expect(item).toHaveTextContent('Retiré par la modération');
  });

  it('pages through the history from the most recent slice; an empty thread says so', async () => {
    const user = userEvent.setup();
    api.getOversightThread.mockResolvedValueOnce(thread({ total: 120 })).mockResolvedValueOnce(thread({ total: 120, page: 2 }));
    render(<OversightThread id="c-dm" motive="securite" />);
    const pages = await screen.findByRole('navigation', { name: 'Pages de la conversation' });
    expect(pages).toHaveTextContent('Page 1 sur 3');
    expect(within(pages).getByRole('button', { name: 'Messages plus récents' })).toBeDisabled();
    await user.click(within(pages).getByRole('button', { name: 'Messages plus anciens' }));
    expect(api.getOversightThread).toHaveBeenLastCalledWith('c-dm', 2, { motive: 'securite' });

    api.getOversightThread.mockResolvedValue(thread({ conversation: SALON, items: [], total: 0 }));
    render(<OversightThread id="c-salon" motive="securite" />);
    expect(await screen.findByText('Aucun message.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Le Comptoir' })).toBeInTheDocument();
  });

  it('a thread without a motive asks for one first; a malformed id (400) is not found, not a retry', async () => {
    const user = userEvent.setup();
    api.getOversightThread.mockRejectedValue({ statusCode: 400, message: 'Validation failed (uuid is expected)' });
    render(<OversightThread id="pas-un-uuid" />);
    expect(api.getOversightThread).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'Motif de la consultation' }));
    await user.click(screen.getByRole('option', { name: 'Signalement' }));
    expect(await screen.findByText("Cette conversation n'existe pas.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).not.toBeInTheDocument();
  });
});

describe('the oversight server pages', () => {
  // A server page may render a client component but never call one of its functions: Next throws (« Attempted to
  // call asMotive() from the server ») and both pages showed the error screen. The motive parser is a plain module.
  it('read the motive from the URL through a plain module, not the client component', async () => {
    for (const page of ['app/admin/messages/[id]/page.tsx', 'app/admin/messages/personne/[id]/page.tsx']) {
      expect(readFileSync(join(__dirname, '..', page), 'utf8')).toMatch(/import \{ asMotive \} from '[./]+\/lib\/oversight';/);
    }
    expect(readFileSync(join(__dirname, '../lib/oversight.ts'), 'utf8')).not.toMatch(/^['"]use client['"]/m);
    const thread = await AdminConversationPage({ params: Promise.resolve({ id: 'c-dm' }), searchParams: Promise.resolve({ motif: 'securite' }) });
    expect(thread.props).toMatchObject({ id: 'c-dm', motive: 'securite' });
    const person = await AdminPersonConversationsPage({ params: Promise.resolve({ id: 'u9' }), searchParams: Promise.resolve({ motif: 'n-importe', signalement: 'r2' }) });
    expect(person.props).toMatchObject({ id: 'u9', motive: undefined, reportId: 'r2' });
  });
});
