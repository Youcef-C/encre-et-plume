import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OversightConversationItem, OversightConversationsResponse, OversightThreadResponse } from '@encre-et-plume/shared';
import { MessageOversight, OversightThread, PersonConversations } from '../components/admin/MessageOversight';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getOversightConversations: vi.fn(), getOversightThread: vi.fn(), getActionLogPeople: vi.fn() }));
vi.mock('../lib/api', () => api);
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
  lastMessageAt: '2026-12-14T10:00:00.000Z',
  messageCount: 12,
  ...over,
});
const SALON = conv({ id: 'c-salon', type: 'salon', name: 'Le Comptoir', participants: [], participantCount: 312, messageCount: 900 });
const list = (items: OversightConversationItem[], over: Partial<OversightConversationsResponse> = {}): OversightConversationsResponse => ({ items, page: 1, pageSize: 20, total: items.length, person: null, ...over });
const thread = (over: Partial<OversightThreadResponse> = {}): OversightThreadResponse => ({
  conversation: conv(),
  items: [
    { id: 'm1', senderId: 'u9', senderName: 'Yuki Moreau', body: 'Tu as vu la planche ?', attachments: [], createdAt: '2026-12-14T09:00:00.000Z', editedAt: '2026-12-14T09:05:00.000Z' },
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
    },
  ],
  page: 1,
  pageSize: 50,
  total: 2,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('Surveillance des messages (AD-11)', () => {
  it('is a console section for admin and maintainer', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/messages')).toEqual(expect.objectContaining({ label: 'Surveillance des messages', roles: ['admin', 'maintainer'] }));
  });

  it('opens on the public salon and a search by person, never a list of everyone’s conversations', async () => {
    const user = userEvent.setup();
    api.getOversightConversations.mockResolvedValue(list([SALON]));
    api.getActionLogPeople.mockResolvedValue({ items: [{ id: 'u9', displayName: 'Yuki Moreau', slug: 'yuki', role: 'utilisateur' }] });
    render(<MessageOversight />);
    expect(screen.getByRole('heading', { name: 'Surveillance des messages' })).toBeInTheDocument();
    expect(screen.getByText(/Chaque consultation est enregistrée dans le journal d'activité/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Le Comptoir/ })).toHaveAttribute('href', '/admin/messages/c-salon');
    expect(api.getOversightConversations).toHaveBeenCalledTimes(1);
    expect(api.getOversightConversations).toHaveBeenCalledWith({ type: 'salon' });

    await user.type(screen.getByLabelText('Rechercher une personne'), 'Yu');
    expect(await screen.findByRole('link', { name: /Yuki Moreau/ })).toHaveAttribute('href', '/admin/messages/personne/u9');
  });

  it("a person's conversations: who, type, project, last activity and count, each opening its thread", async () => {
    api.getOversightConversations.mockResolvedValue(
      list([conv(), conv({ id: 'c-proj', type: 'group', name: null, project: { id: 'p1', title: 'Lames de Brume' }, messageCount: 1 })], { person: { id: 'u9', displayName: 'Yuki Moreau' } }),
    );
    render(<PersonConversations id="u9" />);
    expect(await screen.findByRole('heading', { name: 'Conversations de Yuki Moreau' })).toBeInTheDocument();
    expect(api.getOversightConversations).toHaveBeenCalledWith({ participantId: 'u9', page: 1 });
    const [dm, project] = within(screen.getByRole('list', { name: 'Conversations' })).getAllByRole('link');
    expect(dm).toHaveAttribute('href', '/admin/messages/c-dm');
    expect(dm).toHaveTextContent('Yuki Moreau, Léa Martin');
    expect(dm).toHaveTextContent('Privé');
    expect(dm).toHaveTextContent('12 messages');
    expect(within(dm).getByText(/14 décembre 2026/)).toBeInTheDocument();
    expect(project).toHaveTextContent('Groupe');
    expect(project).toHaveTextContent('Projet : Lames de Brume');
    expect(project).toHaveTextContent('1 message');
    expect(screen.getByRole('link', { name: 'Changer de personne' })).toHaveAttribute('href', '/admin/messages');
  });

  it('empty, unknown person and loading states', async () => {
    api.getOversightConversations.mockResolvedValueOnce(list([], { person: { id: 'u9', displayName: 'Yuki Moreau' } }));
    const { unmount } = render(<PersonConversations id="u9" />);
    expect(screen.getByRole('status', { name: 'Chargement des conversations' })).toBeInTheDocument();
    expect(await screen.findByText('Aucune conversation.')).toBeInTheDocument();
    unmount();

    api.getOversightConversations.mockRejectedValueOnce({ statusCode: 404, message: 'Compte introuvable.' });
    render(<PersonConversations id="u404" />);
    expect(await screen.findByText("Ce compte n'existe pas ou a été supprimé.")).toBeInTheDocument();
  });

  it('a thread is read-only: the banner, a log region in order (sender, time, body, attachments inline), no composer', async () => {
    api.getOversightThread.mockResolvedValue(thread());
    render(<OversightThread id="c-dm" />);
    expect(await screen.findByRole('heading', { name: 'Yuki Moreau, Léa Martin' })).toBeInTheDocument();
    expect(api.getOversightThread).toHaveBeenCalledWith('c-dm', 1);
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

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Envoyer/ })).not.toBeInTheDocument();
  });

  it('pages through the history from the most recent slice; an empty thread says so', async () => {
    const user = userEvent.setup();
    api.getOversightThread.mockResolvedValueOnce(thread({ total: 120 })).mockResolvedValueOnce(thread({ total: 120, page: 2 }));
    render(<OversightThread id="c-dm" />);
    const pages = await screen.findByRole('navigation', { name: 'Pages de la conversation' });
    expect(pages).toHaveTextContent('Page 1 sur 3');
    expect(within(pages).getByRole('button', { name: 'Messages plus récents' })).toBeDisabled();
    await user.click(within(pages).getByRole('button', { name: 'Messages plus anciens' }));
    expect(api.getOversightThread).toHaveBeenLastCalledWith('c-dm', 2);

    api.getOversightThread.mockResolvedValue(thread({ conversation: SALON, items: [], total: 0 }));
    render(<OversightThread id="c-salon" />);
    expect(await screen.findByText('Aucun message.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Le Comptoir' })).toBeInTheDocument();
  });
});
