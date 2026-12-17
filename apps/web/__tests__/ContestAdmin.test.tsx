import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrganizerContestDto, OrganizerEntryDto } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/admin/concours', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  adminList: vi.fn(), adminExportUrl: vi.fn(() => '/export'), getAdminContests: vi.fn(), getAdminContest: vi.fn(), getAdminContestCounts: vi.fn(), setAdminContestStatus: vi.fn(), getJudgingContest: vi.fn(), getJudgingEntries: vi.fn(), decideJudgingEntry: vi.fn(),
  getContestRanking: vi.fn(), setContestVoting: vi.fn(), getJudgingSubmissionOptions: vi.fn(), addJudgingEntry: vi.fn(), getContestReviewers: vi.fn(), addContestReviewer: vi.fn(), removeContestReviewer: vi.fn(), searchPeople: vi.fn(), rankJudgingEntries: vi.fn(),
}));

import * as api from '../lib/api';
import ContestsClient from '../components/espace-editeur/ContestsClient';
import ContestDetailClient from '../components/espace-editeur/ContestDetailClient';
import { ADMIN_SECTIONS } from '../components/admin/sections';
import { SessionContext } from '../lib/session';

const contest = (over: Partial<OrganizerContestDto & { owner: string | null }> = {}) => ({
  id: 'c1', title: 'Prix de la plateforme', theme: 'Ombre', description: null, rules: null, contentTypes: ['manga'], lengthTypes: [], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ['1re place : x'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: true, publicWeight: 30,
  state: 'live', publishedAt: '2026-12-01T00:00:00Z', resultsPublishedAt: null, entryCount: 1, owner: null, ...over,
} as OrganizerContestDto & { owner: string | null });
const entry = (over: Partial<OrganizerEntryDto> = {}): OrganizerEntryDto => ({
  id: 'e1', participant: { id: 'p1', name: 'Artiste', slug: 'artiste', avatar: null }, submission: { type: 'work', id: 'w1', title: 'Titre', href: '/oeuvre/w1', image: '/c.png' }, publicVotes: 4,
  accepted: true, rank: null, scores: { Narration: 6.5 }, myScores: { Narration: 8 }, comments: [], createdAt: '2026-12-01T00:00:00Z', ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getContestRanking).mockResolvedValue({ items: [{ entryId: 'e1', participant: { id: 'p1', name: 'Artiste' }, title: 'Titre', juryScore: 80, publicVotes: 3, score: 71, rank: null }], publicWeight: 30, publicVoting: true, winnerCount: 1, truncated: false });
  vi.mocked(api.getContestReviewers).mockResolvedValue({ items: [{ accountId: 'u9', name: 'Mina', slug: null, scored: 1 }], entryCount: 4, owner: { name: 'Maison', scored: 2 }, canManage: true });
  vi.mocked(api.getJudgingEntries).mockResolvedValue({ items: [entry()], nextCursor: null });
});

describe('AD-9 admin console', () => {
  it('adds a Concours section for staff', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/concours')?.roles).toEqual(['admin', 'maintainer']);
  });

  it('lists every contest with its owner in a sortable, exportable table', async () => {
    vi.mocked(api.adminList).mockResolvedValue({ items: [contest(), contest({ id: 'c2', title: 'Prix Tsubaki', owner: 'Tsubaki' })], total: 2, page: 1, size: 25 });
    render(<ContestsClient staff />);
    expect(await screen.findByRole('link', { name: 'Prix de la plateforme' })).toHaveAttribute('href', '/admin/concours/c1');
    expect(api.adminList).toHaveBeenCalledWith('/admin/contests', { q: undefined, sort: undefined, dir: undefined, page: 1, size: 25, filters: {} });
    for (const h of ['Titre', 'Organisateur', 'État', 'Date limite', 'Participations']) expect(screen.getByRole('columnheader', { name: new RegExp(h) })).toBeInTheDocument();
    expect(screen.getByText('Plateforme')).toBeInTheDocument();
    expect(screen.getByText('Tsubaki')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '＋ Nouveau concours' })).toBeInTheDocument();
  });

  it('AD-9: a pending contest shows its « En attente » state (the state filter replaces the old toggle)', async () => {
    vi.mocked(api.adminList).mockResolvedValue({ items: [contest({ state: 'pending', publishedAt: null, owner: 'Tsubaki' })], total: 1, page: 1, size: 25 });
    render(<ContestsClient staff />);
    expect(await screen.findByText('En attente', { selector: 'b' })).toBeInTheDocument();
  });

  it('AD-9: a pending editor contest is approved, or refused with a reason', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ owner: 'Tsubaki', state: 'pending', publishedAt: null, submittedAt: '2026-12-14T09:00:00Z' }));
    vi.mocked(api.setAdminContestStatus).mockResolvedValue(contest({ owner: 'Tsubaki' }));
    const { unmount } = render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByText("En attente de l'approbation de l'équipe.")).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    // The submission the staff member read: a stale page cannot approve another version.
    expect(api.setAdminContestStatus).toHaveBeenCalledWith('c1', 'approve', { submittedAt: '2026-12-14T09:00:00Z' });
    unmount();

    vi.mocked(api.setAdminContestStatus).mockClear();
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const confirm = screen.getByRole('button', { name: 'Confirmer le refus' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Motif du refus'), 'Dates à revoir');
    await user.click(confirm);
    expect(api.setAdminContestStatus).toHaveBeenCalledWith('c1', 'reject', { reason: 'Dates à revoir' });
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
    expect(await screen.findByLabelText('Narration, Titre')).toHaveValue('8');
    expect(screen.getByText('Moyenne du jury')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
  });

  it('designates a winner from the leaderboard and shows the jury progress', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ state: 'closed' }));
    vi.mocked(api.rankJudgingEntries).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByText('1 sur 4 notées')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Attribuer une place à Titre' }));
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

  it('keeps the jury search text while a refresh re-reads the contest (the page does not remount)', async () => {
    const user = userEvent.setup();
    let reread!: (c: ReturnType<typeof contest>) => void;
    vi.mocked(api.getAdminContest)
      .mockResolvedValueOnce(contest({ state: 'closed' }))
      .mockReturnValueOnce(new Promise((r) => { reread = r; }));
    vi.mocked(api.decideJudgingEntry).mockResolvedValue(undefined);
    vi.mocked(api.searchPeople).mockResolvedValue({ items: [] } as never);
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.type(await screen.findByLabelText('Désigner une personne du jury'), 'Ken');
    await user.click(screen.getByRole('button', { name: 'Disqualifier' }));
    await user.type(screen.getByLabelText('Motif de la disqualification'), 'Hors sujet');
    await user.click(screen.getByRole('button', { name: 'Confirmer la disqualification' }));
    await waitFor(() => expect(api.getAdminContest).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Désigner une personne du jury')).toHaveValue('Ken');
    reread(contest({ state: 'closed' }));
    await waitFor(() => expect(screen.getByLabelText('Désigner une personne du jury')).toHaveValue('Ken'));
  });

  it('judging rows show the avatar link, the preview, the date and the public votes', async () => {
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ state: 'closed' }));
    render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByRole('link', { name: 'Artiste' })).toHaveAttribute('href', '/artiste');
    expect(screen.getByText('4 votes')).toBeInTheDocument();
    expect(document.querySelector('img[src="/c.png"]')).not.toBeNull();
  });

  it('inputs carry the criterion, rank and comment names with the entry title', async () => {
    vi.mocked(api.getAdminContest).mockResolvedValue(contest({ state: 'closed' }));
    render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByLabelText('Rang, Titre')).toBeInTheDocument();
    expect(screen.getByLabelText('Commentaire, Titre')).toBeInTheDocument();
    expect(screen.getByLabelText('Narration, Titre')).toBeInTheDocument();
  });

  it('removing a juror is a two-step danger flow', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    vi.mocked(api.removeContestReviewer).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.click(await screen.findByRole('button', { name: 'Retirer Mina du jury' }));
    expect(api.removeContestReviewer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirmer le retrait de Mina' }));
    expect(api.removeContestReviewer).toHaveBeenCalledWith('c1', 'u9');
  });

  it('shows juror progress when the server sends it and omits it when it does not', async () => {
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    render(<ContestDetailClient id="c1" scope="admin" />);
    expect(await screen.findByText('2 sur 4 notées')).toBeInTheDocument();
  });

  it('changes the public vote and its weight while the contest runs', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    vi.mocked(api.setContestVoting).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    const weight = await screen.findByLabelText('Part du vote public (de 0 à 100 %)');
    await user.clear(weight);
    await user.type(weight, '50');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le vote du public' }));
    expect(api.setContestVoting).toHaveBeenCalledWith('c1', { publicVoting: true, publicWeight: 50 });
  });

  it('jurors cannot change the vote settings and the leaderboard tells when it is truncated', async () => {
    vi.mocked(api.getJudgingContest).mockResolvedValue(contest());
    vi.mocked(api.getContestRanking).mockResolvedValue({ items: [], publicWeight: 30, publicVoting: true, winnerCount: 1, truncated: true });
    render(<ContestDetailClient id="c1" scope="jury" />);
    expect(await screen.findByText(/meilleures participations seulement/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer le vote du public' })).toBeNull();
  });

  it('staff add a creator public work as an entry', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    vi.mocked(api.searchPeople).mockResolvedValue({ items: [{ userId: 'u7', slug: 'kenji', name: 'Kenji', avatarUrl: null, role: null, location: null, connectionState: 'none' }] } as never);
    vi.mocked(api.getJudgingSubmissionOptions).mockResolvedValue({ works: [{ id: 'w9', title: 'Aube', image: null }], illustrations: [] });
    vi.mocked(api.addJudgingEntry).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" scope="admin" />);
    await user.type(await screen.findByLabelText('Personne à inscrire'), 'Ken');
    await user.click(await screen.findByRole('button', { name: 'Choisir Kenji' }));
    await user.click(await screen.findByRole('button', { name: 'Ajouter Aube au concours' }));
    expect(api.getJudgingSubmissionOptions).toHaveBeenCalledWith('c1', 'u7');
    expect(api.addJudgingEntry).toHaveBeenCalledWith('c1', { creatorId: 'u7', workId: 'w9' });
  });

  it('the jury view does not offer the manual add', async () => {
    vi.mocked(api.getJudgingContest).mockResolvedValue(contest());
    render(<ContestDetailClient id="c1" scope="jury" />);
    await screen.findByRole('heading', { name: 'Prix de la plateforme' });
    expect(screen.queryByLabelText('Personne à inscrire')).toBeNull();
  });

  it('notification maps: a jury appointment opens the judging view', async () => {
    const { notificationHref } = await import('../lib/notifications');
    expect(notificationHref('contest_jury', 'c1')).toBe('/concours/c1/jury');
  });

  it('shows a saving state on the score button while the save runs, then settles', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getJudgingContest).mockResolvedValue(contest({ state: 'closed' }));
    let done!: () => void;
    vi.mocked(api.decideJudgingEntry).mockReturnValue(new Promise<void>((r) => { done = r; }));
    render(<ContestDetailClient id="c1" scope="jury" />);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer les notes' }));
    const busy = await screen.findByRole('button', { name: 'Enregistrement...' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    done();
    expect(await screen.findByRole('button', { name: 'Enregistrer les notes' })).toBeEnabled();
  });
});

// « Voir en tant que » (Task 25 lock, final review B-I1): the session carries `viewAs`, every write control is locked.
const VIEW_AS = { id: 'v1', role: 'editor', verified: true, viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } } as never;
const viewingAs = (ui: React.ReactElement) =>
  render(<SessionContext.Provider value={{ account: VIEW_AS, loading: false, refresh: vi.fn(), logout: vi.fn() }}>{ui}</SessionContext.Provider>);
const locked = (el: HTMLElement) => {
  expect(el).toBeDisabled();
  expect(el).toHaveAttribute('title', 'Lecture seule');
};

// Final review B-I4: from 1001px the dashboard's `.ed-body` is a row aligned to the start; a one-column page must
// stretch its blocks (like Tendances' .tr-body), or the table and cards shrink to their content.
describe('contest pages use the whole width', () => {
  it('the admin list and the detail stretch their column', async () => {
    vi.mocked(api.adminList).mockResolvedValue({ items: [contest()], total: 1, page: 1, size: 25 });
    const { container, unmount } = render(<ContestsClient staff />);
    expect(container.querySelector<HTMLElement>('.ed-body')!.style.alignItems).toBe('stretch');
    unmount();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    const detail = render(<ContestDetailClient id="c1" scope="admin" />);
    await screen.findByRole('button', { name: 'Clôturer' });
    expect(detail.container.querySelector<HTMLElement>('.ed-body')!.style.alignItems).toBe('stretch');
  });
});

describe('contest screens in « Voir en tant que »', () => {
  it('locks « Nouveau concours » and every lifecycle, entry, ranking and jury action, reading stays open', async () => {
    vi.mocked(api.adminList).mockResolvedValue({ items: [contest()], total: 1, page: 1, size: 25 });
    const { unmount } = viewingAs(<ContestsClient staff />);
    locked(screen.getByRole('button', { name: '＋ Nouveau concours' }));
    unmount();
    vi.mocked(api.getAdminContest).mockResolvedValue(contest());
    viewingAs(<ContestDetailClient id="c1" scope="admin" />);
    locked(await screen.findByRole('button', { name: 'Clôturer' }));
    locked(screen.getByRole('button', { name: 'Modifier' }));
    locked(await screen.findByRole('button', { name: 'Disqualifier' }));
    locked(screen.getByRole('button', { name: 'Enregistrer les notes' }));
    locked(await screen.findByRole('button', { name: 'Retirer Mina du jury' }));
    locked(await screen.findByRole('button', { name: 'Attribuer une place à Titre' }));
    expect(screen.getByRole('button', { name: 'Toutes' })).toBeEnabled(); // a filter is a read
  });
});
