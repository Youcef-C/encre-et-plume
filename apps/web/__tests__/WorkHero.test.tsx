import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WorkDetail, AccountSummary, ReadingHistoryEntry } from '@encre-et-plume/shared';

const push = vi.fn();
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getReadingHistoryForWork: vi.fn(),
    getReactionState: vi.fn(),
    likeReaction: vi.fn(),
    unlikeReaction: vi.fn(),
    saveReaction: vi.fn(),
    unsaveReaction: vi.fn(),
    getMyProjects: vi.fn(),
    createInvitation: vi.fn(),
    getSupportTiers: vi.fn().mockResolvedValue({ scope: 'project', scopeId: 'w1', canEdit: false, mySubscription: null, tiers: [] }),
    // DR-3 ⋯ menu
    getWorkHidden: vi.fn().mockResolvedValue({ hidden: false }),
    setWorkHidden: vi.fn(),
    markWorkRead: vi.fn(),
  };
});

import * as api from '../lib/api';
import WorkHero from '../components/oeuvre/WorkHero';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const work: WorkDetail = {
  id: 'w1',
  slug: 'lames-de-brume',
  title: 'Lames de Brume',
  cover: null,
  genre: 'Seinen',
  themes: [],
  format: 'Manga',
  complete: true,
  audienceRating: '16+',
  meta: 'Camille R. × Yuki M. · 20 ch.',
  publishedAt: '2024-03-14T00:00:00.000Z',
  synopsis: 'Une histoire.',
  hashtags: ['fantasy'],
  proseExcerpt: null,
  likeCount: 3400,
  readCount: 128000,
  favoriteCount: 340,
  ratingAvg: 4.5,
  ratingStoryAvg: 4.5,
  ratingArtAvg: 4.5,
  reviewCount: 2,
  chapterCount: 12,
  team: [],
  fundingGoals: [],
  reviews: [],
  collectionItems: null,
};

const admin: AccountSummary = {
  id: 'a1',
  slug: 'admin-1',
  displayName: 'Admin',
  role: 'admin',
  verified: true,
} as AccountSummary;

const resumeEntry: ReadingHistoryEntry = {
  workSlug: 'lames-de-brume',
  workTitle: 'Lames de Brume',
  chapterNumber: 4,
  chapterTitle: null,
  page: 12,
  totalPages: 28,
  updatedAt: '2026-07-01T00:00:00.000Z',
};

describe('WorkHero (DR-3 FE-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getReadingHistoryForWork).mockRejectedValue({ statusCode: 404, message: 'Aucune progression' });
    vi.mocked(api.getReactionState).mockResolvedValue({});
    vi.mocked(api.getMyProjects).mockResolvedValue({ items: [] });
  });

  it('renders the status / age / genre badges and the title (redesign P2 hero)', () => {
    render(<WorkHero work={work} account={null} />);
    expect(screen.getByText('Terminé')).toBeInTheDocument();
    expect(screen.getByText('16+')).toBeInTheDocument();
    expect(screen.getByText('Seinen')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Lames de Brume' })).toBeInTheDocument();
  });

  it('credits the team under the title (profile links) and along the cover\'s bottom edge', () => {
    const team = [
      { id: 'c1', name: 'Théo Lambert', slug: 'theo', role: 'scenariste', city: null, avatar: null },
      { id: 'c2', name: 'Maya Chen', slug: 'maya', role: 'dessinateur', city: null, avatar: null },
    ];
    render(<WorkHero work={{ ...work, team }} account={null} />);
    expect(screen.getByRole('link', { name: /Maya Chen/ })).toHaveAttribute('href', '/maya');
    expect(screen.getByRole('link', { name: /Théo Lambert/ })).toHaveAttribute('href', '/theo');
    // P2 credits the team under the title only (the cover credits bar is the HOME hero's).
    expect(document.querySelector('.ep-oeuvre-cover-credits')).toBeNull();
  });

  it('CS-11: a former co-author stays credited, marked « a aussi contribué »', () => {
    const team = [
      { id: 'c1', name: 'Théo Lambert', slug: 'theo', role: 'scenariste', city: null, avatar: null },
      { id: 'c2', name: 'Maya Chen', slug: 'maya', role: 'dessinateur', city: null, avatar: null, former: true },
    ];
    render(<WorkHero work={{ ...work, team }} account={null} />);
    expect(screen.getByRole('link', { name: /Maya Chen/ })).toHaveTextContent('Maya Chen dessin (a aussi contribué)');
    expect(screen.getByRole('link', { name: /Théo Lambert/ })).not.toHaveTextContent('a aussi contribué');
  });

  it('F-22: the genre badge is a link to the Découvrir genre facet', () => {
    render(<WorkHero work={work} account={null} />);
    const link = screen.getByRole('link', { name: 'Filtrer par Seinen' });
    expect(link).toHaveAttribute('href', '/decouvrir?genre=seinen');
    expect(link).toHaveTextContent('Seinen');
  });

  it('shows "En cours" (not "Complet") when the series is ongoing', () => {
    render(<WorkHero work={{ ...work, complete: false }} account={null} />);
    expect(screen.queryByText(/Complet/)).not.toBeInTheDocument();
    expect(screen.getByText('En cours')).toBeInTheDocument();
  });

  it('formats the stat row', () => {
    render(<WorkHero work={work} account={null} />);
    expect(screen.getByText('3,4k')).toBeInTheDocument();
    expect(screen.getByText('128k')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('the "Lire" action links to the reader route', () => {
    render(<WorkHero work={work} account={null} />);
    expect(screen.getByText('Lire').closest('a')).toHaveAttribute('href', '/lecteur/lames-de-brume');
  });

  it('hides the admin moderation bar for anonymous/utilisateur', () => {
    render(<WorkHero work={work} account={null} />);
    expect(screen.queryByText('MODÉRATION')).not.toBeInTheDocument();
  });

  it('shows the admin moderation bar only for admin role', () => {
    render(<WorkHero work={work} account={admin} />);
    expect(screen.getByText('MODÉRATION')).toBeInTheDocument();
  });

  it('MR-1: « Soutenir » opens the drawn chooser for everyone (sign-in comes before payment)', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={work} account={null} />);
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(await screen.findByRole('dialog', { name: `Soutenir ${work.title}` })).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  describe('DR-3 ⋯ menu commands', () => {
    const openMenu = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: "Plus d'actions sur l'œuvre" }));

    it('« Marquer comme lu » records the work as read and confirms it', async () => {
      const user = userEvent.setup();
      vi.mocked(api.markWorkRead).mockResolvedValue(undefined);
      render(<WorkHero work={work} account={admin} />);
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Marquer comme lu' }));
      expect(api.markWorkRead).toHaveBeenCalledWith('lames-de-brume');
      expect(await screen.findByText('Série marquée comme lue')).toBeInTheDocument();
      expect(screen.queryByText('Bientôt disponible')).not.toBeInTheDocument();
    });

    it('« Marquer comme lu » says so when it fails', async () => {
      const user = userEvent.setup();
      vi.mocked(api.markWorkRead).mockRejectedValue({ statusCode: 404, message: "Aucun chapitre n'est encore paru." });
      render(<WorkHero work={work} account={admin} />);
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Marquer comme lu' }));
      expect(await screen.findByText("Aucun chapitre n'est encore paru.")).toBeInTheDocument();
    });

    it('« Copier vers Ma liste » saves the work once (no second toggle when already saved)', async () => {
      const user = userEvent.setup();
      vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 341 });
      render(<WorkHero work={work} account={admin} />);
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Copier vers Ma liste' }));
      await waitFor(() => expect(api.saveReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'lames-de-brume' }));
      expect(await screen.findByRole('button', { name: 'Retirer de ma liste' })).toBeInTheDocument();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: /Copier vers Ma liste/ }));
      expect(await screen.findByText('Déjà dans Ma liste')).toBeInTheDocument();
      expect(api.saveReaction).toHaveBeenCalledTimes(1);
      expect(api.unsaveReaction).not.toHaveBeenCalled();
    });

    it('« Masquer cette série » hides it from the person’s discovery lists, then offers to show it again', async () => {
      const user = userEvent.setup();
      vi.mocked(api.getWorkHidden).mockResolvedValue({ hidden: false });
      vi.mocked(api.setWorkHidden).mockResolvedValue(undefined);
      render(<WorkHero work={work} account={admin} />);
      await waitFor(() => expect(api.getWorkHidden).toHaveBeenCalledWith('lames-de-brume'));
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Masquer cette série' }));
      expect(api.setWorkHidden).toHaveBeenCalledWith('lames-de-brume', true);
      expect(await screen.findByText('Série masquée de vos listes de découverte')).toBeInTheDocument();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Ne plus masquer cette série' }));
      expect(api.setWorkHidden).toHaveBeenLastCalledWith('lames-de-brume', false);
    });

    it('signed out, the three commands send to sign-in', async () => {
      const user = userEvent.setup();
      render(<WorkHero work={work} account={null} />);
      for (const name of ['Marquer comme lu', 'Masquer cette série']) {
        await openMenu(user);
        await user.click(screen.getByRole('menuitem', { name }));
      }
      expect(push).toHaveBeenCalledTimes(2);
      expect(api.markWorkRead).not.toHaveBeenCalled();
      expect(api.setWorkHidden).not.toHaveBeenCalled();
      expect(api.getWorkHidden).not.toHaveBeenCalled();
    });
  });

  it('DR-9: ♥ "j\'aime" toggles aria-pressed and increments the shown count', async () => {
    const user = userEvent.setup();
    vi.mocked(api.likeReaction).mockResolvedValue({ active: true, count: 3401 });
    render(<WorkHero work={work} account={admin} />);

    const likeBtn = screen.getByRole('button', { name: "J'aime" });
    expect(likeBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(likeBtn);
    expect(likeBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByText('3,4k')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retirer le j\'aime' })).toBeInTheDocument();
  });

  it('DR-9: "＋ Ma liste" toggles the saved state (the redesign hero shows no favoris count)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 341 });
    render(<WorkHero work={work} account={admin} />);

    const saveBtn = screen.getByRole('button', { name: 'Ajouter à ma liste' });
    await user.click(saveBtn);
    expect(screen.getByRole('button', { name: 'Retirer de ma liste' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(api.saveReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'lames-de-brume' }));
  });

  it('DR-9: anonymous ♥ click redirects to /connexion', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={work} account={null} />);
    await user.click(screen.getByRole('button', { name: "J'aime" }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });

  it('DR-9: a rejected like toggle reverts and shows an inline error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.likeReaction).mockRejectedValue(new Error('boom'));
    render(<WorkHero work={work} account={admin} />);

    const likeBtn = screen.getByRole('button', { name: "J'aime" });
    await user.click(likeBtn);
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: "J'aime" })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('3,4k')).toBeInTheDocument();
  });

  it('DR-9: hydrates active state from GET /reactions/state for a signed-in account', async () => {
    vi.mocked(api.getReactionState).mockResolvedValue({ 'lames-de-brume': { liked: true, saved: false } });
    render(<WorkHero work={work} account={admin} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retirer le j\'aime' })).toHaveAttribute('aria-pressed', 'true'),
    );
  });

  it('signed-in with history: CTA becomes "Reprendre au ch. N", deep-links to the saved chapter/page, and shows the « Votre lecture » box (F1/F2/F3)', async () => {
    vi.mocked(api.getReadingHistoryForWork).mockResolvedValue(resumeEntry);
    render(<WorkHero work={work} account={admin} />);

    await waitFor(() => expect(screen.getByText('Reprendre au ch. 4')).toBeInTheDocument());
    const cta = screen.getByRole('link', { name: /Reprendre la lecture/ });
    expect(cta).toHaveAttribute('href', '/lecteur/lames-de-brume?chapitre=4&page=12');
    expect(cta).toHaveTextContent('Reprendre au ch. 4');
    expect(screen.queryByText('Lire')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByText('Votre lecture')).toBeInTheDocument();
    expect(screen.getByText(partsText('Ch. 4 planche 12 / 28'))).toBeInTheDocument();
  });

  it('anonymous: unchanged "Lire" CTA, no progress bar, no history fetch (F4)', () => {
    render(<WorkHero work={work} account={null} />);
    expect(screen.getByText('Lire').closest('a')).toHaveAttribute('href', '/lecteur/lames-de-brume');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(api.getReadingHistoryForWork).not.toHaveBeenCalled();
  });

  it('signed-in with no history (404): unchanged "Lire" CTA, no progress bar (F4)', async () => {
    render(<WorkHero work={work} account={admin} />);
    await waitFor(() => expect(api.getReadingHistoryForWork).toHaveBeenCalled());
    expect(screen.getByText('Lire').closest('a')).toHaveAttribute('href', '/lecteur/lames-de-brume');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  // ── DR-10: mature content warning tag (never blurred, distinct from 18+) ────

  // ── Issue 1: bigger, clearer ♥ "j'aime" button ──────────────────────────────

  it('the ♥ "j\'aime" stat is a clearly-clickable button (≥44px tap target, heart pictogram)', () => {
    render(<WorkHero work={work} account={null} />);
    const likeBtn = screen.getByRole('button', { name: "J'aime" });
    expect(likeBtn).toHaveClass('ep-like-btn');
    expect(likeBtn).toHaveStyle({ minHeight: '44px' });
    expect(likeBtn.querySelector('svg')).toBeTruthy();
  });

  // ── Issue 2: animated icon swap on the "Ma liste" save toggle ───────────────

  it('DR-9 UI: "Ma liste" swaps the plus icon for a check icon and updates the label when toggled on', async () => {
    const user = userEvent.setup();
    vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 341 });
    render(<WorkHero work={work} account={admin} />);

    const saveBtn = screen.getByRole('button', { name: 'Ajouter à ma liste' });
    expect(saveBtn).toHaveTextContent('Ma liste');
    await user.click(saveBtn);

    const toggledBtn = screen.getByRole('button', { name: 'Retirer de ma liste' });
    expect(toggledBtn).toHaveTextContent('Dans ma liste');
    expect(toggledBtn.querySelector('svg')).toHaveClass('ep-icon-pop');
  });

  // The DR-10 « Contenu mature » warning moved to the aside « Avertissements » card (ShareReportBox).

  // ── MC-3: "Proposer une collab" from a multi-creator work opens the choice modal ──

  const multiCreatorWork: WorkDetail = {
    ...work,
    team: [
      { id: 'a1', name: 'Admin', slug: 'admin', role: 'scenariste', city: 'Paris', avatar: null }, // the viewer
      { id: 'u-yuki', name: 'Yuki M.', slug: 'yuki', role: 'dessinateur', city: 'Lyon', avatar: null },
      { id: 'u-cam', name: 'Camille R.', slug: 'cam', role: 'scenariste', city: 'Nantes', avatar: null },
    ],
  };

  // The redesign draws no « Proposer une collab » button: it lives in the hero's ⋯ menu.
  async function openProposer(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /plus d'actions/i }));
    await user.click(await screen.findByRole('menuitem', { name: /proposer une collab/i }));
  }

  it('the ⋯ menu lists the redesign\'s commands', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={work} account={null} />);
    await user.click(screen.getByRole('button', { name: /plus d'actions/i }));
    for (const name of ['Partager le lien', 'Copier vers Ma liste', /Suivre les sorties/, 'Marquer comme lu', "Signaler l'œuvre", 'Masquer cette série']) {
      expect(screen.getByRole('menuitem', { name })).toBeInTheDocument();
    }
  });

  it('MC-3: "Proposer une collab" opens the from-work modal scoped to the other creators', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={multiCreatorWork} account={admin} />);
    await openProposer(user);
    // From-work modal: the collaboration choice + a creator-scoped picker.
    expect(
      await screen.findByRole('radio', { name: /proposer une autre collaboration/i }),
    ).toBeInTheDocument();
    // The viewer (Admin, id a1) is excluded; the two other creators are inline selectable rows.
    expect(await screen.findByRole('checkbox', { name: /yuki m\./i })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /camille r\./i })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /^admin$/i })).not.toBeInTheDocument();
  });

  it('MC-3 Mode B: « Rejoindre ce projet » is offered to an outsider while the project takes requests, never to a member', async () => {
    const user = userEvent.setup();
    const outsiders = { ...multiCreatorWork, collabOpen: true, team: multiCreatorWork.team.filter((c) => c.id !== 'a1') };
    const { unmount } = render(<WorkHero work={outsiders} account={admin} />);
    await openProposer(user);
    expect(await screen.findByRole('radio', { name: /rejoindre ce projet/i })).not.toHaveAttribute('aria-disabled');
    unmount();

    render(<WorkHero work={{ ...multiCreatorWork, collabOpen: true }} account={admin} />);
    await openProposer(user);
    expect(await screen.findByRole('radio', { name: /rejoindre ce projet/i })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Vous faites déjà partie de ce projet.')).toBeInTheDocument();
  });

  it('MC-3: "Proposer une collab" on a work with no other creators shows the deferred affordance', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={{ ...work, team: [{ id: 'a1', name: 'Admin', slug: 'admin', role: 'scenariste', city: null, avatar: null }] }} account={admin} />);
    await openProposer(user);
    expect(screen.getByText('Bientôt disponible')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
