import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrganizerContestDto, OrganizerEntryDto } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getAdminContests: vi.fn(), getAdminContest: vi.fn(), setAdminContestStatus: vi.fn(), getJudgingContest: vi.fn(), getJudgingEntries: vi.fn(), decideJudgingEntry: vi.fn(),
  getContestRanking: vi.fn(), getContestReviewers: vi.fn(), addContestReviewer: vi.fn(), removeContestReviewer: vi.fn(), searchPeople: vi.fn(), rankJudgingEntries: vi.fn(),
}));

import * as api from '../lib/api';
import ContestsClient from '../components/espace-editeur/ContestsClient';
import ContestDetailClient from '../components/espace-editeur/ContestDetailClient';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const contest = (over: Partial<OrganizerContestDto & { owner: string | null }> = {}) => ({
  id: 'c1', title: 'Prix de la plateforme', theme: 'Ombre', description: null, rules: null, contentTypes: ['manga'], lengthTypes: [], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ['1re place : x'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: true, publicWeight: 30,
  state: 'live', publishedAt: '2026-12-01T00:00:00Z', resultsPublishedAt: null, entryCount: 1, owner: null, ...over,
} as OrganizerContestDto & { owner: string | null });
const entry = (over: Partial<OrganizerEntryDto> = {}): OrganizerEntryDto => ({
  id: 'e1', participant: { id: 'p1', name: 'Artiste', slug: null }, submission: { type: 'work', id: 'w1', title: 'Titre', href: '/oeuvre/w1' },
  accepted: true, rank: null, scores: { Narration: 6.5 }, myScores: { Narration: 8 }, comments: [], createdAt: '2026-12-01T00:00:00Z', ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getContestRanking).mockResolvedValue({ items: [{ entryId: 'e1', participant: { id: 'p1', name: 'Artiste' }, title: 'Titre', juryScore: 80, publicVotes: 3, score: 71, rank: null }], publicWeight: 30, publicVoting: true, winnerCount: 1 });
  vi.mocked(api.getContestReviewers).mockResolvedValue({ items: [{ accountId: 'u9', name: 'Mina', slug: null, scored: 1 }], entryCount: 4, owner: null, canManage: true });
  vi.mocked(api.getJudgingEntries).mockResolvedValue({ items: [entry()], nextCursor: null });
});

describe('AD-9 admin console', () => {
  it('adds a Concours section for staff', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/concours')?.roles).toEqual(['admin', 'maintainer']);
  });

  it('lists every contest with its owner, « Plateforme » for the platform own', async () => {
    vi.mocked(api.getAdminContests).mockResolvedValue({ items: [contest(), contest({ id: 'c2', title: 'Prix Tsubaki', owner: 'Tsubaki' })], nextCursor: null });
    render(<ContestsClient staff />);
    expect(await screen.findByRole('link', { name: 'Prix de la plateforme' })).toHaveAttribute('href', '/admin/concours/c1');
    expect(screen.getByText('Plateforme')).toBeInTheDocument();
    expect(screen.getByText('Tsubaki')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '＋ Nouveau concours' })).toBeInTheDocument();
  });

  it('closes a live contest through the status action', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    vi.mocked(api.setAdminContestStatus).mockResolvedValue(contest({ state: 'closed' }));
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    expect(api.setAdminContestStatus).toHaveBeenCalledWith('c1', 'close');
  });

  it('does not offer to edit or publish an editor contest (staff moderate it, they do not own it)', async () => {
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ owner: 'Tsubaki', state: 'draft', publishedAt: null }));
    render(<ContestDetailClient id="c1" scope="admin" />);
    await screen.findByRole('heading', { name: 'Prix de la plateforme' });
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publier le concours' })).toBeNull();
  });

  it('disqualifying needs a reason, sent with the decision', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ state: 'closed' }));
    vi.mocked(api.decideJudgingEntry).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.click(await screen.findByRole('button', { name: 'Disqualifier' }));
    const confirm = screen.getByRole('button', { name: 'Confirmer la disqualification' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Motif de la disqualification'), 'Hors sujet');
    await user.click(confirm);
    expect(api.decideJudgingEntry).toHaveBeenCalledWith('c1', 'e1', { accepted: false, reason: 'Hors sujet' });
  });

  it('shows my scores in the field and the jury mean beside it', async () => {
    vi.mocked(api.getJudgingContest).mockResolvedValue(contest({ state: 'closed' }));
    render(<ContestDetailClient id="c1" scope="jury" />);
    expect(await screen.findByLabelText('Narration')).toHaveValue('8');
    expect(screen.getByText('Moyenne du jury')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
  });

  it('designates a winner from the leaderboard and shows the jury progress', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ state: 'closed' }));
    vi.mocked(api.rankJudgingEntries).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByText('1 sur 4 notées')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Marquer Titre gagnant' }));
    expect(api.rankJudgingEntries).toHaveBeenCalledWith('c1', { ranks: [{ entryId: 'e1', rank: 1 }] });
  });

  it('appoints a juror found by search', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    vi.mocked(api.searchPeople).mockResolvedValue({ items: [{ userId: 'u7', slug: 'kenji', name: 'Kenji', avatarUrl: null, role: null, location: null, connectionState: 'none' }] } as never);
    vi.mocked(api.addContestReviewer).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.type(await screen.findByLabelText('Désigner une personne du jury'), 'Ken');
    await user.click(await screen.findByRole('button', { name: 'Ajouter Kenji au jury' }));
    expect(api.addContestReviewer).toHaveBeenCalledWith('c1', 'u7');
  });
});
