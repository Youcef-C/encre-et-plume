// Task 24: the work page « Édition » section (verified publishers and admins, from the viewed role), its « À repérer »
// toggle and « Contacter les artistes », and the moderation band following the viewed role.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, ConversationItem, UserRole, WorkDetail } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getWork: vi.fn(),
    getWorkChapters: vi.fn().mockResolvedValue(null),
    getWorkPlanches: vi.fn().mockResolvedValue([]),
    getSupportTiers: vi.fn().mockResolvedValue({ tiers: [] }),
    getReactionState: vi.fn().mockResolvedValue({}),
    getReleaseFollow: vi.fn().mockResolvedValue({ following: false }),
    getWorkHidden: vi.fn().mockResolvedValue({ hidden: false }),
    getReadingHistoryForWork: vi.fn().mockResolvedValue(null),
    getFollowers: vi.fn().mockResolvedValue({ items: [], total: 0, viewerIsFollowing: false }),
    listReviews: vi.fn().mockResolvedValue({ reviews: [], nextCursor: null, mine: null, canModerate: false, ratingAvg: 0, ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0 }),
    getScoutState: vi.fn(),
    scoutWork: vi.fn(),
    unscoutWork: vi.fn(),
    createConversation: vi.fn(),
    sendMessage: vi.fn(),
  };
});
const openConversation = vi.fn();
vi.mock('../lib/messaging', () => ({ useMessaging: () => ({ conversations: [], addConversation: vi.fn(), openConversation }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import { SessionContext } from '../lib/session';
import { RoleSimulationProvider, useEffectiveRole } from '../lib/role';
import OeuvreClient from '../components/oeuvre/OeuvreClient';

const work = {
  id: 'w1', slug: 'lames', title: 'Lames de Brume', cover: null, genre: 'Seinen', themes: [], format: 'Manga', complete: false, audienceRating: '16+', meta: '',
  publishedAt: '2024-03-14T00:00:00.000Z', synopsis: null, hashtags: [], proseExcerpt: null, likeCount: 1, readCount: 1, favoriteCount: 1, ratingAvg: 0,
  ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, chapterCount: 2, fundingGoals: [], reviews: [], collectionItems: null,
  team: [
    { id: 'a1', name: 'Yuki Moreau', slug: 'yuki', role: 'dessinateur', city: null, avatar: null },
    { id: 'a2', name: 'Sam Roche', slug: 'sam', role: 'scenariste', city: null, avatar: null },
    { id: 'a1', name: 'Yuki Moreau', slug: 'yuki', role: 'scenariste', city: null, avatar: null },
  ],
} as unknown as WorkDetail;

const as = (role: UserRole, verified = true) =>
  ({ id: 'me', slug: 'me', displayName: 'Kana', role, verified, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' } }) as AccountSummary;

function Switcher() {
  const { setSimulatedRole } = useEffectiveRole();
  return (
    <>
      {(['editor', 'utilisateur', 'maintainer'] as UserRole[]).map((r) => (
        <button key={r} type="button" onClick={() => setSimulatedRole(r)}>
          simuler {r}
        </button>
      ))}
    </>
  );
}

function renderPage(account: AccountSummary | null) {
  return render(
    <SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <RoleSimulationProvider>
        <Switcher />
        <OeuvreClient slug="lames" />
      </RoleSimulationProvider>
    </SessionContext.Provider>,
  );
}

const section = () => screen.queryByRole('region', { name: 'Édition' });

describe('work page « Édition » section (Task 24)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getWork).mockResolvedValue(work);
    vi.mocked(api.getScoutState).mockResolvedValue({ scouted: false });
  });

  it('shows for a verified publisher and an admin', async () => {
    const { unmount } = renderPage(as('editor'));
    expect(await screen.findByRole('region', { name: 'Édition' })).toBeInTheDocument();
    unmount();
    renderPage(as('admin'));
    expect(await screen.findByRole('region', { name: 'Édition' })).toBeInTheDocument();
  });

  it('does not show for a member, an unverified publisher, the moderation, or a visitor', async () => {
    for (const account of [as('utilisateur'), as('editor', false), as('maintainer'), null]) {
      const { unmount } = renderPage(account);
      await screen.findByRole('heading', { level: 1, name: 'Lames de Brume' });
      expect(section()).toBeNull();
      unmount();
    }
    expect(api.getScoutState).not.toHaveBeenCalled();
  });

  it('follows the viewed role: an admin viewing as « Membre » loses it, as « Édition » keeps it', async () => {
    const user = userEvent.setup();
    renderPage(as('admin'));
    await screen.findByRole('region', { name: 'Édition' });
    await user.click(screen.getByRole('button', { name: 'simuler utilisateur' }));
    expect(section()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'simuler editor' }));
    expect(section()).not.toBeNull();
  });

  it('the toggle reads the state, then adds and removes through the API (aria-pressed follows)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.scoutWork).mockResolvedValue({ scouted: true });
    vi.mocked(api.unscoutWork).mockResolvedValue(undefined);
    renderPage(as('editor'));
    const region = await screen.findByRole('region', { name: 'Édition' });
    const toggle = await within(region).findByRole('button', { name: 'Ajouter à À repérer' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(api.getScoutState).toHaveBeenCalledWith('w1');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggle);
    expect(api.scoutWork).toHaveBeenCalledWith('w1');
    const on = within(region).getByRole('button', { name: "Retirer d'À repérer" });
    expect(on).toHaveAttribute('aria-pressed', 'true');

    await user.click(on);
    expect(api.unscoutWork).toHaveBeenCalledWith('w1');
    expect(within(region).getByRole('button', { name: 'Ajouter à À repérer' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('a failed add rolls back with a toast', async () => {
    const user = userEvent.setup();
    vi.mocked(api.scoutWork).mockRejectedValue({ statusCode: 404, error: 'Not Found', message: 'Cette série ne peut pas être ajoutée à À repérer.' });
    renderPage(as('admin'));
    const region = await screen.findByRole('region', { name: 'Édition' });
    const toggle = await within(region).findByRole('button', { name: 'Ajouter à À repérer' });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(await screen.findByText('Cette série ne peut pas être ajoutée à À repérer.')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Ajouter à À repérer' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('« Contacter les artistes » opens the contact flow addressed to the credited creators (once each)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.createConversation).mockResolvedValue({ id: 'conv-1' } as ConversationItem);
    vi.mocked(api.sendMessage).mockResolvedValue({} as never);
    renderPage(as('editor'));
    const region = await screen.findByRole('region', { name: 'Édition' });
    await user.click(within(region).getByRole('button', { name: 'Contacter les artistes' }));
    const dialog = screen.getByRole('dialog', { name: 'Contacter le groupe' });
    expect(within(dialog).getByText('Yuki Moreau et Sam Roche')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Message'), 'Bonjour');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(api.createConversation).toHaveBeenCalledWith({ name: 'Lames de Brume', participantIds: ['a1', 'a2'] }));
  });
});

describe('moderation band follows the viewed role (Task 24)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getWork).mockResolvedValue(work);
    vi.mocked(api.getScoutState).mockResolvedValue({ scouted: false });
  });

  it('an admin sees it; viewing as « Édition » or « Membre » hides it', async () => {
    const user = userEvent.setup();
    renderPage(as('admin'));
    expect(await screen.findByText('MODÉRATION')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sanctionner ce compte' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'simuler editor' }));
    expect(screen.queryByText('MODÉRATION')).toBeNull();
    expect(screen.queryByRole('button', { name: "Révoquer l'œuvre" })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'simuler utilisateur' }));
    expect(screen.queryByText('MODÉRATION')).toBeNull();
  });

  it('an admin viewing as « Modération » keeps the band but not the admin-only sanction', async () => {
    const user = userEvent.setup();
    renderPage(as('admin'));
    await screen.findByText('MODÉRATION');
    await user.click(screen.getByRole('button', { name: 'simuler maintainer' }));
    expect(screen.getByText('MODÉRATION')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sanctionner ce compte' })).toBeNull();
  });

  it('a real publisher never sees it, even simulating « Modération »', async () => {
    const user = userEvent.setup();
    renderPage(as('editor'));
    await screen.findByRole('region', { name: 'Édition' });
    expect(screen.queryByText('MODÉRATION')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'simuler maintainer' }));
    expect(screen.queryByText('MODÉRATION')).toBeNull();
  });
});

describe('work page « Édition » in « Voir en tant que »', () => {
  const locked = (el: HTMLElement) => {
    expect(el).toBeDisabled();
    expect(el).toHaveAttribute('title', 'Lecture seule');
  };
  it('« Contacter les artistes » is locked like the « À repérer » toggle', async () => {
    vi.mocked(api.getWork).mockResolvedValue(work);
    vi.mocked(api.getScoutState).mockResolvedValue({ scouted: false });
    renderPage({ ...as('editor'), viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } });
    locked(await screen.findByRole('button', { name: 'Contacter les artistes' }));
  });
});
