import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, CatalogWorkCard, ConversationItem, WorkDetail } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getCatalog: vi.fn(),
    getMyList: vi.fn(),
    getCatalogEditorPick: vi.fn(),
    getMyVitrine: vi.fn(),
    setMyVitrine: vi.fn(),
    getCatalogTrending: vi.fn(),
    getWork: vi.fn(),
    createConversation: vi.fn(),
    sendMessage: vi.fn(),
    getScoutedWorks: vi.fn(),
    unscoutWork: vi.fn(),
  };
});

const addConversation = vi.fn();
const openConversation = vi.fn();
let conversations: Partial<ConversationItem>[] = [];
vi.mock('../lib/messaging', () => ({
  useMessaging: () => ({ conversations, addConversation, openConversation }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import * as api from '../lib/api';
import EspaceEditeurClient from '../components/espace-editeur/EspaceEditeurClient';

const account: AccountSummary = {
  id: 'me-1',
  displayName: 'Kana',
  email: 'kana@example.com',
  role: 'editor',
  verified: true,
  slug: 'kana',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

const card = (slug: string, title: string, over: Partial<CatalogWorkCard> = {}): CatalogWorkCard => ({
  id: `id-${slug}`,
  slug,
  title,
  genre: 'Seinen',
  chapterCount: 2,
  likeCount: 0,
  complete: false,
  format: 'Manga',
  cover: null,
  is18plus: false,
  ...over,
});

const detail = (slug: string, title: string): WorkDetail =>
  ({
    slug,
    title,
    cover: null,
    audienceRating: '16+',
    team: [
      { id: 'u-sofiane', name: 'Sofiane Ait', slug: 'sofiane', role: 'dessinateur', city: null, avatar: null },
      { id: 'u-nadia', name: 'Nadia Berrada', slug: 'nadia', role: 'scenariste', city: null, avatar: null },
    ],
  }) as unknown as WorkDetail;

function wrap() {
  return render(
    <SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <EspaceEditeurClient />
    </SessionContext.Provider>,
  );
}

describe('EspaceEditeurClient (P22)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversations = [];
    vi.mocked(api.getCatalog).mockResolvedValue({
      items: [card('quai-nord', 'Quai nord'), card('maree-noire', 'Marée noire')],
      total: 24,
      page: 1,
      pageSize: 12,
      totalPages: 2,
    });
    vi.mocked(api.getMyList).mockResolvedValue([
      { slug: 'quai-nord', title: 'Quai nord', cover: null, format: 'Manga', savedAt: '', lastChapterNumber: 3, page: null, totalChapters: 5, progressPercent: 60 },
    ]);
    vi.mocked(api.getCatalogEditorPick).mockResolvedValue([]);
    vi.mocked(api.getMyVitrine).mockResolvedValue({ slots: [{ workId: 'w-q', slug: 'quai-nord', title: 'Quai nord', cover: null }] });
    vi.mocked(api.getCatalogTrending).mockResolvedValue([
      { id: 'id-maree-noire', slug: 'maree-noire', rank: 1, title: 'Marée noire', cover: null, genre: 'Seinen', likeCount: 0, growthPct: 14, is18plus: false },
    ]);
    vi.mocked(api.getWork).mockImplementation(async (slug) => detail(slug, 'Marée noire'));
    vi.mocked(api.getScoutedWorks).mockResolvedValue({ items: [card('lune-rouge', 'Lune rouge')], total: 5, page: 1, pageSize: 12, totalPages: 1 });
  });

  it('lists only series not yet followed, with credits, public and the trending signal', async () => {
    wrap();
    const row = (await screen.findByText('Marée noire')).closest('li')!;
    expect(screen.queryByRole('link', { name: /Lire, Quai nord/ })).toBeNull();
    await waitFor(() => expect(within(row).getByText('Sofiane Ait').parentElement!.parentElement).toHaveTextContent('Sofiane Ait dessin, Nadia Berrada scénario'));
    expect(within(row).getByText('Seinen').parentElement).toHaveTextContent('Seinen 2 chapitres 16+');
    expect(within(row).getByText('＋14 %')).toBeInTheDocument();
    expect(screen.getByText('1 série suivie').parentElement).toHaveTextContent('Kana 1 série suivie');
    // Task 24: N = the publisher's own picks, and the link opens the catalogue on « Repérées ».
    expect(screen.getByText('Voir les 5 séries repérées')).toHaveAttribute('href', '/decouvrir?reperees=1');
  });

  it('never offers « Publier un appel » (owner rule 2026-12-16: a publisher does not start a call)', async () => {
    wrap();
    await screen.findByText('Exporter la veille');
    expect(screen.queryByRole('button', { name: /Publier un appel/ })).not.toBeInTheDocument();
  });

  it('Task 23: the head keeps its own action and leaves the navigation to the side panel', async () => {
    wrap();
    await screen.findByText('Marée noire');
    expect(screen.getByRole('heading', { level: 2, name: 'Repérer, suivre, contacter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exporter la veille' })).toBeInTheDocument();
    expect(screen.queryByText('Espace édition')).toBeNull(); // Task 23 polish: the side panel names the space
    for (const name of ['Radar de talents', 'Shortlist', 'Tendances', 'Concours', 'Actualités', 'Contrats']) {
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
  });

  it('Filtrer ▾ refetches the catalogue with the picked genre', async () => {
    const user = userEvent.setup();
    wrap();
    await screen.findByText('Marée noire');
    await user.click(screen.getByRole('button', { name: /Filtrer/ }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Seinen' }));
    await waitFor(() => expect(vi.mocked(api.getCatalog).mock.calls.at(-1)![0].getAll('genre')).toEqual(['seinen']));
  });

  it('Contacter writes to both members at once in one group conversation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createConversation).mockResolvedValue({ id: 'conv-1' } as ConversationItem);
    vi.mocked(api.sendMessage).mockResolvedValue({} as never);
    wrap();
    const contact = await screen.findByRole('button', { name: 'Contacter, Marée noire' });
    await waitFor(() => expect(contact).toBeEnabled());
    await user.click(contact);
    const dialog = screen.getByRole('dialog', { name: 'Contacter le groupe' });
    expect(within(dialog).getByLabelText('Objet')).toHaveValue('Proposition de rencontre, Kana');
    await user.type(within(dialog).getByLabelText('Message'), 'Bonjour');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() =>
      expect(api.createConversation).toHaveBeenCalledWith({ name: 'Marée noire', participantIds: ['u-sofiane', 'u-nadia'] }),
    );
    expect(api.sendMessage).toHaveBeenCalledWith('conv-1', { body: 'Proposition de rencontre, Kana\n\nBonjour' });
    expect(openConversation).toHaveBeenCalledWith('conv-1');
  });

  it('« Votre vitrine » shows the editor\'s own slots; « Modifier la vitrine » lists them and opens the editor', async () => {
    const user = userEvent.setup();
    wrap();
    await screen.findByText('Marée noire');
    await user.click(screen.getByRole('button', { name: 'Modifier la vitrine' }));
    const menu = screen.getByRole('menu', { name: 'Vitrine' });
    expect(within(menu).getByText('Quai nord')).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: 'Remplacer un emplacement' }));
    expect(screen.getByRole('dialog', { name: 'Modifier la vitrine' })).toBeInTheDocument();
  });

  it('Task 24: lists the publisher\'s picks first, then the computed suggestions under « Suggestions »', async () => {
    vi.mocked(api.getCatalog).mockResolvedValue({
      items: [card('lune-rouge', 'Lune rouge'), card('maree-noire', 'Marée noire')],
      total: 2, page: 1, pageSize: 12, totalPages: 1,
    });
    wrap();
    const section = screen.getByRole('region', { name: 'À repérer' });
    const pick = await within(section).findByRole('link', { name: 'Lire, Lune rouge' });
    const heading = within(section).getByText('Suggestions');
    const suggestion = await within(section).findByRole('link', { name: 'Lire, Marée noire' });
    expect(pick.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(suggestion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A pick is not suggested again, and only the picks carry « Retirer ».
    expect(within(section).getAllByRole('link', { name: 'Lire, Lune rouge' })).toHaveLength(1);
    // CLAUDE.md: a removal always uses the danger intent.
    expect(within(section).getByRole('button', { name: "Retirer d'À repérer, Lune rouge" })).toHaveClass('ep-btn-compact--danger');
    expect(within(section).queryByRole('button', { name: "Retirer d'À repérer, Marée noire" })).toBeNull();
    expect(within(section).getByRole('button', { name: 'Contacter, Lune rouge' })).toBeInTheDocument();
  });

  it('Task 24: « Retirer » drops the pick through the API; a failure puts it back with a toast', async () => {
    const user = userEvent.setup();
    vi.mocked(api.unscoutWork).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(undefined);
    wrap();
    await user.click(await screen.findByRole('button', { name: "Retirer d'À repérer, Lune rouge" }));
    expect(api.unscoutWork).toHaveBeenCalledWith('id-lune-rouge');
    expect(await screen.findByText("Impossible de retirer cette série d'À repérer.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lire, Lune rouge' })).toBeInTheDocument();
    expect(screen.getByText('Voir les 5 séries repérées')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: "Retirer d'À repérer, Lune rouge" }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Lire, Lune rouge' })).toBeNull());
    expect(screen.getByText('Voir les 4 séries repérées')).toBeInTheDocument();
  });

  it('Task 24: with no pick yet, says where to add one and offers no « Voir les séries repérées »', async () => {
    vi.mocked(api.getScoutedWorks).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 12, totalPages: 0 });
    wrap();
    expect(await screen.findByText("Aucune série repérée pour l'instant : ajoutez-en depuis la page d'une œuvre.")).toBeInTheDocument();
    await screen.findByText('Marée noire');
    expect(screen.queryByText(/séries repérées/)).toBeNull();
  });
});

describe('EspaceEditeurClient in « Voir en tant que »', () => {
  const locked = (el: HTMLElement) => {
    expect(el).toBeDisabled();
    expect(el).toHaveAttribute('title', 'Lecture seule');
  };
  it('« Contacter » is locked like « Retirer »', async () => {
    render(
      <SessionContext.Provider value={{ account: { ...account, viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } }, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <EspaceEditeurClient />
      </SessionContext.Provider>,
    );
    locked(await screen.findByRole('button', { name: 'Contacter, Marée noire' }));
  });
});
