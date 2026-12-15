import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, ReviewsResponse, WorkDetail, WorkReviewDto } from '@encre-et-plume/shared';

const push = vi.fn();
const sess = vi.hoisted(() => ({ loading: false }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: sess.loading }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

vi.mock('../lib/api', () => ({ createBlock: vi.fn(), listReviews: vi.fn(), saveReview: vi.fn(), createReport: vi.fn(), moderateReview: vi.fn() }));

import * as api from '../lib/api';
import ReviewsSection from '../components/oeuvre/ReviewsSection';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const stamp = { authorSlug: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
const reviews: WorkReviewDto[] = [
  { id: 'r1', authorId: null, authorName: 'Léa B.', storyRating: 5, artRating: 4, text: 'Superbe.', hidden: false },
  { id: 'r2', authorId: null, authorName: 'Hugo D.', storyRating: 4, artRating: 5, text: '', hidden: true },
];

const account: AccountSummary = {
  id: 'me-1',
  displayName: 'Camille R.',
  email: 'c@example.com',
  role: 'utilisateur',
  verified: false,
  slug: 'camille-r',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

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
  hashtags: [],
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
  reviews,
  collectionItems: null,
};

const asResponse = (items: WorkReviewDto[], extra: Partial<ReviewsResponse> = {}): ReviewsResponse => ({
  global: 4.5, story: 4.5, art: 4.5, count: items.length, nextCursor: null, mine: null, canModerate: false,
  reviews: items.map((r) => ({ ...r, ...stamp })), ...extra,
});

describe('ReviewsSection (DR-3 FE-6, PUB-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews));
  });

  it('renders the count, global and the two sub-scores in the section head', async () => {
    render(<ReviewsSection work={work} account={null} />);
    expect(await screen.findByText(partsText('2 avis 4,5 / 5 Histoire 4,5 / 5 Dessin 4,5 / 5'))).toBeInTheDocument();
  });

  it('scores each review card on both dimensions', async () => {
    render(<ReviewsSection work={work} account={null} />);
    expect(await screen.findByText('Histoire 5 / 5')).toBeInTheDocument();
    expect(screen.getByText('Dessin 4 / 5')).toBeInTheDocument();
  });

  it('renders the review list, blanking hidden review text', async () => {
    render(<ReviewsSection work={work} account={null} />);
    expect(await screen.findByText('Superbe.')).toBeInTheDocument();
    expect(
      screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Avis de Hugo D. masqué par la modération.'),
    ).toBeInTheDocument();
  });

  it('shows a loading skeleton until the list answers', async () => {
    vi.mocked(api.listReviews).mockReturnValue(new Promise(() => {}));
    render(<ReviewsSection work={work} account={null} />);
    expect(screen.getByLabelText('Chargement des avis')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Superbe.')).not.toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    vi.mocked(api.listReviews).mockResolvedValue(asResponse([], { global: 0, story: 0, art: 0, count: 0 }));
    render(<ReviewsSection work={{ ...work, reviews: [], reviewCount: 0 }} account={null} />);
    expect(await screen.findByText('Aucun avis pour le moment')).toBeInTheDocument();
  });

  it('pages: « Voir plus d\'avis » loads the next page', async () => {
    vi.mocked(api.listReviews).mockResolvedValueOnce(asResponse([reviews[0]], { nextCursor: 'c1' }));
    render(<ReviewsSection work={work} account={null} />);
    const user = userEvent.setup();
    vi.mocked(api.listReviews).mockResolvedValueOnce(asResponse([{ ...reviews[0], id: 'r9', authorName: 'Ines T.' }]));
    await user.click(await screen.findByRole('button', { name: "Voir plus d'avis" }));
    expect(api.listReviews).toHaveBeenLastCalledWith('w1', 'c1');
    expect(await screen.findByText('Ines T.')).toBeInTheDocument();
  });

  it('« Laisser un avis » before the session resolves does not redirect', async () => {
    sess.loading = true;
    render(<ReviewsSection work={work} account={null} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Laisser un avis' }));
    sess.loading = false;
    expect(push).not.toHaveBeenCalled();
  });

  it('anonymous clicking « Laisser un avis » goes to /connexion', async () => {
    const user = userEvent.setup();
    render(<ReviewsSection work={work} account={null} />);
    await user.click(await screen.findByRole('button', { name: 'Laisser un avis' }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });

  it('creators of the work get no review button', async () => {
    render(<ReviewsSection work={{ ...work, team: [{ id: 'me-1', name: 'Camille R.', slug: 'c', role: 'scenariste', city: null, avatar: null }] }} account={account} />);
    await screen.findByText('Superbe.');
    expect(screen.queryByRole('button', { name: /laisser|modifier/i })).not.toBeInTheDocument();
  });

  describe('moderation (AD-5)', () => {
    it('shows no moderation control to an ordinary reader', async () => {
      render(<ReviewsSection work={work} account={account} />);
      await userEvent.click(await screen.findByRole('button', { name: "Actions sur l'avis de Léa B." }));
      expect(screen.queryByRole('menuitem', { name: 'Masquer' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Rétablir/ })).not.toBeInTheDocument();
    });

    it('Masquer hides a review then reloads the list and the average', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews, { canModerate: true }));
      vi.mocked(api.moderateReview).mockResolvedValue({ id: 'r1', status: 'hidden' });
      render(<ReviewsSection work={work} account={account} />);
      await userEvent.click(await screen.findByRole('button', { name: "Actions sur l'avis de Léa B." }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Masquer' }));
      expect(api.moderateReview).toHaveBeenCalledWith('r1', 'hide');
      await waitFor(() => expect(api.listReviews).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('Avis masqué.')).toBeInTheDocument();
    });

    it('no Rétablir on a hidden review the server marks as not restorable by this viewer', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews, { canModerate: true }));
      render(<ReviewsSection work={work} account={account} />);
      await screen.findByText(/masqué par la modération/);
      expect(screen.queryByRole('button', { name: /Rétablir/ })).not.toBeInTheDocument();
    });

    it('a hidden review offers Rétablir when the server says the viewer may restore it', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews.map((r) => (r.hidden ? { ...r, canRestore: true } : r)), { canModerate: true }));
      vi.mocked(api.moderateReview).mockResolvedValue({ id: 'r2', status: 'visible' });
      render(<ReviewsSection work={work} account={account} />);
      await userEvent.click(await screen.findByRole('button', { name: "Rétablir l'avis de Hugo D." }));
      expect(api.moderateReview).toHaveBeenCalledWith('r2', 'unhide');
    });

    it('Supprimer asks first', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews, { canModerate: true }));
      vi.mocked(api.moderateReview).mockResolvedValue({ id: 'r1', status: 'deleted' });
      render(<ReviewsSection work={work} account={account} />);
      await userEvent.click(await screen.findByRole('button', { name: "Actions sur l'avis de Léa B." }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
      expect(api.moderateReview).not.toHaveBeenCalled();
      await userEvent.click(await screen.findByRole('button', { name: 'Supprimer' }));
      expect(api.moderateReview).toHaveBeenCalledWith('r1', 'delete');
    });

    it('a failed action toasts', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(asResponse(reviews, { canModerate: true }));
      vi.mocked(api.moderateReview).mockRejectedValue({ message: 'Ce contenu a changé.' });
      render(<ReviewsSection work={work} account={account} />);
      await userEvent.click(await screen.findByRole('button', { name: "Actions sur l'avis de Léa B." }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Masquer' }));
      expect(await screen.findByText('Ce contenu a changé.')).toBeInTheDocument();
    });
  });

  describe('writing', () => {
    async function open() {
      const user = userEvent.setup();
      render(<ReviewsSection work={work} account={account} />);
      await user.click(await screen.findByRole('button', { name: 'Laisser un avis' }));
      return user;
    }

    it('opens a dialog with two labelled pickers; Escape closes it', async () => {
      const user = await open();
      expect(screen.getByRole('dialog', { name: 'Votre avis' })).toBeInTheDocument();
      expect(screen.getByRole('radiogroup', { name: 'Note Histoire' })).toBeInTheDocument();
      expect(screen.getByRole('radiogroup', { name: 'Note Dessin' })).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('the pickers are roving radiogroups: one tab stop, arrows pick and move focus', async () => {
      const user = await open();
      const radios = screen.getAllByRole('radio', { name: /sur 5, Histoire/ });
      expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1, -1]);
      radios[0].focus();
      await user.keyboard('{ArrowRight}{ArrowRight}');
      expect(screen.getByRole('radio', { name: '3 sur 5, Histoire' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('radio', { name: '3 sur 5, Histoire' })).toHaveFocus();
      expect(screen.getByRole('radio', { name: '3 sur 5, Histoire' }).tabIndex).toBe(0);
    });

    it('blocks the submit until both ratings are set', async () => {
      const user = await open();
      await user.click(screen.getByRole('radio', { name: '4 sur 5, Histoire' }));
      await user.click(screen.getByRole('button', { name: 'Publier mon avis' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Notez l’histoire et le dessin');
      expect(api.saveReview).not.toHaveBeenCalled();
    });

    it('publishes, updates the aggregates and offers « Modifier mon avis »', async () => {
      vi.mocked(api.saveReview).mockResolvedValue({
        global: 4, story: 4, art: 4, count: 3,
        review: { id: 'rN', authorId: 'me-1', authorName: 'Camille R.', storyRating: 4, artRating: 4, text: 'Très bien', hidden: false, ...stamp },
      });
      const user = await open();
      await user.click(screen.getByRole('radio', { name: '4 sur 5, Histoire' }));
      await user.click(screen.getByRole('radio', { name: '4 sur 5, Dessin' }));
      await user.type(screen.getByRole('textbox', { name: 'Votre avis' }), 'Très bien');
      await user.click(screen.getByRole('button', { name: 'Publier mon avis' }));
      await waitFor(() => expect(api.saveReview).toHaveBeenCalledWith('w1', { storyRating: 4, artRating: 4, text: 'Très bien' }));
      expect(await screen.findByText('Très bien')).toBeInTheDocument();
      expect(screen.getByText(partsText(/^3 avis 4 \/ 5/))).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Modifier mon avis' })).toBeInTheDocument();
    });

    it('keeps the ratings and text and shows the error when the save fails', async () => {
      vi.mocked(api.saveReview).mockRejectedValue({ message: 'Trop d’avis envoyés. Réessayez plus tard.' });
      const user = await open();
      await user.click(screen.getByRole('radio', { name: '5 sur 5, Histoire' }));
      await user.click(screen.getByRole('radio', { name: '3 sur 5, Dessin' }));
      await user.type(screen.getByRole('textbox', { name: 'Votre avis' }), 'Mon texte');
      await user.click(screen.getByRole('button', { name: 'Publier mon avis' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Trop d’avis');
      expect(screen.getByRole('radio', { name: '5 sur 5, Histoire' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('textbox', { name: 'Votre avis' })).toHaveValue('Mon texte');
    });

    it('editing prefills the viewer review', async () => {
      vi.mocked(api.listReviews).mockResolvedValue(
        asResponse([], { mine: { id: 'rM', authorId: 'me-1', authorName: 'Camille R.', storyRating: 2, artRating: 3, text: 'Bof', hidden: false, ...stamp } }),
      );
      const user = userEvent.setup();
      render(<ReviewsSection work={work} account={account} />);
      await user.click(await screen.findByRole('button', { name: 'Modifier mon avis' }));
      expect(screen.getByRole('radio', { name: '2 sur 5, Histoire' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('textbox', { name: 'Votre avis' })).toHaveValue('Bof');
    });
  });

  describe('actions on a review', () => {
    const authored: WorkReviewDto[] = [
      { id: 'r1', authorId: 'u-lea', authorName: 'Léa B.', storyRating: 5, artRating: 4, text: 'Superbe.', hidden: false },
      { id: 'r3', authorId: 'me-1', authorName: 'Camille R.', storyRating: 4, artRating: 4, text: 'Mon avis.', hidden: false },
    ];
    beforeEach(() => vi.mocked(api.listReviews).mockResolvedValue(asResponse(authored)));

    it('offers the menu on other people\'s reviews only', async () => {
      render(<ReviewsSection work={{ ...work, reviews: authored }} account={account} />);
      expect(await screen.findByRole('button', { name: /actions sur l'avis de léa b\./i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /actions sur l'avis de camille r\./i })).not.toBeInTheDocument();
    });

    it('« Signaler » opens the report modal for that review', async () => {
      const user = userEvent.setup();
      render(<ReviewsSection work={{ ...work, reviews: authored }} account={account} />);
      await user.click(await screen.findByRole('button', { name: /actions sur l'avis de léa b\./i }));
      await user.click(await screen.findByRole('menuitem', { name: 'Signaler' }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('an anonymous visitor reporting goes to /connexion', async () => {
      const user = userEvent.setup();
      render(<ReviewsSection work={{ ...work, reviews: authored }} account={null} />);
      await user.click(await screen.findByRole('button', { name: /actions sur l'avis de léa b\./i }));
      await user.click(await screen.findByRole('menuitem', { name: 'Signaler' }));
      expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
    });

    it('mutes the author, hides their reviews and announces it', async () => {
      vi.mocked(api.createBlock).mockResolvedValue({ id: 'm1', userId: 'u-lea', kind: 'mute', createdAt: '2026-07-08T00:00:00.000Z' });
      const user = userEvent.setup();
      render(<ReviewsSection work={{ ...work, reviews: authored }} account={account} />);
      await user.click(await screen.findByRole('button', { name: /actions sur l'avis de léa b\./i }));
      await user.click(await screen.findByRole('menuitem', { name: /masquer les commentaires de ce compte/i }));
      await waitFor(() => expect(api.createBlock).toHaveBeenCalledWith({ userId: 'u-lea', kind: 'mute' }));
      await waitFor(() => expect(screen.queryByText('Superbe.')).not.toBeInTheDocument());
      expect(screen.getByRole('status')).toHaveTextContent('Commentaires masqués.');
    });
  });
});
