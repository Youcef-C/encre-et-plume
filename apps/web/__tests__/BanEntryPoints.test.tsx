// AD-6: « Sanctionner ce compte » on the AD-4 admin bars (work page, illustration viewer): admin only, the context
// and the source id of the surface go to the API.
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
  return { ...actual, getReadingHistoryForWork: vi.fn().mockResolvedValue(null), getReactionState: vi.fn().mockResolvedValue({}), setContentStatus: vi.fn(), banUser: vi.fn().mockResolvedValue(undefined) };
});

import * as api from '../lib/api';
import WorkHero from '../components/oeuvre/WorkHero';
import IllustrationViewer from '../components/illustration/IllustrationViewer';

const member = (id: string, name: string) => ({ id, name, slug: id, role: 'scenariste', city: null, avatar: null });
const work = {
  id: 'w1', slug: 'lames', title: 'Lames de Brume', cover: null, genre: 'Seinen', themes: [], format: 'Manga', complete: false, audienceRating: '16+', meta: '',
  publishedAt: '2024-03-14T00:00:00.000Z', synopsis: null, hashtags: [], proseExcerpt: null, likeCount: 1, readCount: 1, favoriteCount: 1, ratingAvg: 0,
  ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, chapterCount: 2, team: [member('a1', 'Yuki Moreau')], fundingGoals: [], reviews: [], collectionItems: null,
} as unknown as WorkDetail;
const illustration = {
  id: 'i1', title: 'Pluie', description: null, category: 'process', categoryLabel: 'Process', genres: [], hashtags: [], image: null, dimensionsLabel: null,
  tools: null, license: 'x', likeCount: 3, publishedAt: null, artist: { id: 'a9', name: 'Sam Roche', slug: 'sam', role: 'Dessin', city: null, avatar: null },
  is18plus: false, collections: [],
} as unknown as IllustrationDetail;
const as = (role: AccountSummary['role']) => ({ id: 'u1', slug: 'u1', displayName: 'X', role, verified: true }) as AccountSummary;

beforeEach(() => vi.mocked(api.banUser).mockClear());

describe('AD-6 ban entry points', () => {
  it('an admin creator is bannable from a surface that does not know the role: the API asks, the checkbox appears', async () => {
    vi.mocked(api.banUser).mockRejectedValueOnce({ message: 'Bannir un compte admin demande une confirmation explicite.' });
    const user = userEvent.setup();
    render(<WorkHero work={work} account={as('admin')} />);
    await user.click(screen.getByRole('button', { name: 'Sanctionner ce compte' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctionner ce compte' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Abus');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await user.click(await within(dialog).findByLabelText('Je confirme vouloir bannir un compte admin'));
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenLastCalledWith('a1', expect.objectContaining({ confirmAdmin: true })));
  });

  it('the acting admin is never offered as a candidate (no button on their own work or illustration)', () => {
    const me = { ...as('admin'), id: 'a1' };
    const { unmount } = render(<WorkHero work={work} account={me} />);
    expect(screen.queryByRole('button', { name: 'Sanctionner ce compte' })).not.toBeInTheDocument();
    unmount();
    render(<IllustrationViewer detail={illustration} account={{ ...me, id: 'a9' }} />);
    expect(screen.queryByRole('button', { name: 'Sanctionner ce compte' })).not.toBeInTheDocument();
  });

  it('work bar: an admin bans the credited account with the oeuvre context', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={work} account={as('admin')} />);
    await user.click(screen.getByRole('button', { name: 'Sanctionner ce compte' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctionner ce compte' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    expect(within(dialog).getByText('Contexte : œuvre')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Plagiat répété');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenCalledWith('a1', { reason: 'Plagiat répété', sourceContext: 'oeuvre', sourceId: 'w1', confirmAdmin: undefined }));
    expect(await screen.findByText('Le compte de Yuki Moreau est banni.')).toBeInTheDocument();
  });

  it('work bar: several credited accounts offer a choice', async () => {
    const user = userEvent.setup();
    render(<WorkHero work={{ ...work, team: [member('a1', 'Yuki Moreau'), member('a2', 'Sam Roche')] }} account={as('admin')} />);
    await user.click(screen.getByRole('button', { name: 'Sanctionner ce compte' }));
    expect(await screen.findByRole('combobox', { name: 'Compte à sanctionner' })).toBeInTheDocument();
  });

  it('the rédaction sees the bar but not the ban button', () => {
    render(<WorkHero work={work} account={as('maintainer')} />);
    expect(screen.getByText('MODÉRATION')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sanctionner ce compte' })).not.toBeInTheDocument();
  });

  it('illustration bar: bans the artist with the illustration context', async () => {
    const user = userEvent.setup();
    render(<IllustrationViewer detail={illustration} account={as('admin')} />);
    await user.click(screen.getByRole('button', { name: 'Sanctionner ce compte' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sanctionner ce compte' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Niveau de sanction' }));
    await user.click(await screen.findByRole('option', { name: 'Bannissement définitif' }));
    await user.type(within(dialog).getByLabelText('Motif de la sanction'), 'Reprise non créditée');
    await user.click(within(dialog).getByRole('button', { name: 'Bannir' }));
    await waitFor(() => expect(api.banUser).toHaveBeenCalledWith('a9', expect.objectContaining({ sourceContext: 'illustration', sourceId: 'i1' })));
  });
});
