// AD-4: the moderation bar on the work page (WorkHero) and the illustration viewer calls the real
// RolesGuard-protected endpoint; the revoked banner + « Rétablir »; the creators see the notice only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, IllustrationDetail, WorkDetail } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, getReadingHistoryForWork: vi.fn().mockResolvedValue(null), getReactionState: vi.fn().mockResolvedValue({}), setContentStatus: vi.fn() };
});

import * as api from '../lib/api';
import WorkHero from '../components/oeuvre/WorkHero';
import IllustrationViewer from '../components/illustration/IllustrationViewer';

const work = {
  id: 'w1', slug: 'lames-de-brume', title: 'Lames de Brume', cover: null, genre: 'Seinen', themes: [], format: 'Manga', complete: false,
  audienceRating: '16+', meta: '', publishedAt: '2024-03-14T00:00:00.000Z', synopsis: null, hashtags: [], proseExcerpt: null, likeCount: 1,
  readCount: 1, favoriteCount: 1, ratingAvg: 0, ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, chapterCount: 2, team: [], fundingGoals: [],
  reviews: [], collectionItems: null,
} as WorkDetail;
const illustration = {
  id: 'i1', title: 'Pluie de Néons', description: null, category: 'process', categoryLabel: 'Process', genres: [], hashtags: [], image: null,
  dimensionsLabel: null, tools: null, license: '© Tous droits réservés', likeCount: 3, publishedAt: null,
  artist: { id: 'a1', name: 'Yuki Moreau', slug: 'yuki', role: 'Dessin', city: null, avatar: null }, is18plus: false, collections: [],
} as IllustrationDetail;
const as = (role: AccountSummary['role'], id = 'u1') => ({ id, slug: id, displayName: 'X', role, verified: true }) as AccountSummary;
const NOTICE = { motif: 'Planches copiées sans autorisation', at: '2026-12-10T10:00:00.000Z' };
const setContentStatus = vi.mocked(api.setContentStatus);

beforeEach(() => {
  setContentStatus.mockReset();
});

describe('AD-4 moderation bar (work page)', () => {
  it('shows to the editorial staff, maintainers included, never to readers', () => {
    const { unmount } = render(<WorkHero work={work} account={as('maintainer')} />);
    expect(screen.getByText('MODÉRATION')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Révoquer l'œuvre" })).toBeInTheDocument();
    unmount();
    render(<WorkHero work={work} account={as('utilisateur')} />);
    expect(screen.queryByText('MODÉRATION')).not.toBeInTheDocument();
  });

  it('revocation needs a motif, then calls the endpoint and hands the notice up', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    setContentStatus.mockResolvedValue({ id: 'w1', type: 'work', moderation: NOTICE });
    render(<WorkHero work={work} account={as('admin')} onModerationChange={onChange} />);
    await user.click(screen.getByRole('button', { name: "Révoquer l'œuvre" }));
    const dialog = await screen.findByRole('dialog', { name: "Révoquer l'œuvre" });
    await user.click(within(dialog).getByRole('button', { name: "Masquer l'œuvre" }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Indiquez le motif de la révocation.');
    expect(setContentStatus).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Motif de la révocation'), ' Planches copiées sans autorisation ');
    await user.click(within(dialog).getByRole('button', { name: "Masquer l'œuvre" }));
    expect(setContentStatus).toHaveBeenCalledWith('work', 'w1', { action: 'revoke', motif: 'Planches copiées sans autorisation' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(NOTICE));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a failed revoke toasts and keeps the state (and the typed motif)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    setContentStatus.mockRejectedValue({ statusCode: 409, message: "Ce contenu n'est plus dans un état compatible avec cette action." });
    render(<WorkHero work={work} account={as('admin')} onModerationChange={onChange} />);
    await user.click(screen.getByRole('button', { name: "Révoquer l'œuvre" }));
    await user.type(screen.getByLabelText('Motif de la révocation'), 'Plagiat');
    await user.click(screen.getByRole('button', { name: "Masquer l'œuvre" }));
    expect(await screen.findByText("Ce contenu n'est plus dans un état compatible avec cette action.")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Motif de la révocation')).toHaveValue('Plagiat');
  });

  it('a revoked work: banner with the motif; staff restore after confirming; the read actions are gone', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    setContentStatus.mockResolvedValue({ id: 'w1', type: 'work', moderation: null });
    render(<WorkHero work={{ ...work, moderation: NOTICE }} account={as('maintainer')} onModerationChange={onChange} />);
    const banner = screen.getByRole('status', { name: 'Œuvre révoquée' });
    expect(banner).toHaveTextContent('Invisible pour le public, non supprimée. Motif : Planches copiées sans autorisation');
    expect(screen.queryByRole('button', { name: "Révoquer l'œuvre" })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Lire' })).not.toBeInTheDocument();
    await user.click(within(banner).getByRole('button', { name: 'Rétablir' }));
    expect(setContentStatus).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: "Rétablir l'œuvre" }));
    expect(setContentStatus).toHaveBeenCalledWith('work', 'w1', { action: 'restore' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  });

  it('a revoked work: the like toggle is disabled', () => {
    render(<WorkHero work={{ ...work, moderation: NOTICE }} account={as('utilisateur')} />);
    expect(screen.getByRole('button', { name: "J'aime" })).toBeDisabled();
  });

  it('a revoked work with no revoke in the history: an undated notice, still revoked', () => {
    render(<WorkHero work={{ ...work, moderation: { motif: null, at: null } }} account={as('utilisateur')} />);
    const banner = screen.getByRole('status', { name: 'Œuvre révoquée' });
    expect(banner).toHaveTextContent('Œuvre révoquée');
    expect(banner).not.toHaveTextContent(/le \d/); // no date
    expect(banner).not.toHaveTextContent('Motif');
  });

  it('a creator sees the notice, without the bar or « Rétablir »', () => {
    render(<WorkHero work={{ ...work, moderation: NOTICE }} account={as('utilisateur')} />);
    expect(screen.getByRole('status', { name: 'Œuvre révoquée' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rétablir' })).not.toBeInTheDocument();
    expect(screen.queryByText('MODÉRATION')).not.toBeInTheDocument();
  });
});

describe('AD-4 moderation bar (illustration viewer)', () => {
  it('revokes through the same endpoint', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    setContentStatus.mockResolvedValue({ id: 'i1', type: 'illustration', moderation: NOTICE });
    render(<IllustrationViewer detail={illustration} account={as('maintainer')} onModerationChange={onChange} />);
    await user.click(screen.getByRole('button', { name: "Révoquer l'illustration" }));
    await user.type(screen.getByLabelText('Motif de la révocation'), 'Plagiat');
    await user.click(screen.getByRole('button', { name: "Masquer l'illustration" }));
    expect(setContentStatus).toHaveBeenCalledWith('illustration', 'i1', { action: 'revoke', motif: 'Plagiat' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(NOTICE));
  });

  it('a revoked illustration shows « Illustration révoquée » to its artist', () => {
    render(<IllustrationViewer detail={{ ...illustration, moderation: NOTICE }} account={as('utilisateur', 'a1')} />);
    expect(screen.getByRole('status', { name: 'Illustration révoquée' })).toHaveTextContent('Motif : Planches copiées sans autorisation');
    expect(screen.queryByRole('button', { name: 'Rétablir' })).not.toBeInTheDocument();
  });
});
