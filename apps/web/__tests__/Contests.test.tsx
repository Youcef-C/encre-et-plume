import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ContestDetail, ContestEntryItem } from '@encre-et-plume/shared';
import { deadlineLabel, entryCountLabel, rankLabel } from '../lib/contests';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getContest: vi.fn(), getContestEntries: vi.fn(), getContestSubmissionOptions: vi.fn(), enterContest: vi.fn(),
    voteContestEntry: vi.fn(), unvoteContestEntry: vi.fn(), getContestEntryFeedback: vi.fn(), getContests: vi.fn(), withdrawContestEntry: vi.fn(),
  };
});
let sessionAccount: { id: string } | null = { id: 'me' };
let sessionLoading = false;
vi.mock('../lib/session', () => ({ useSession: () => ({ account: sessionAccount, loading: sessionLoading }) }));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, back: vi.fn() }), useSearchParams: () => new URLSearchParams('') }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));

import * as api from '../lib/api';
import ContestClient from '../components/concours/ContestClient';
import ContestsClient from '../components/concours/ContestsClient';

const contest = (over: Partial<ContestDetail> = {}): ContestDetail => ({
  id: 'c1', title: 'Prix du jeune mangaka 2026', description: '<p>Un prix.</p>', theme: 'Ombre et lumière',
  deadline: new Date(Date.now() + 30 * 86_400_000).toISOString(), entryCount: 2, status: 'active',
  rules: null, prizes: ['Contrat'], publicVoting: true, resultsPublished: false, myEntryId: null, isJuror: false, presentedBy: null, ...over,
});
const entry = (over: Partial<ContestEntryItem> = {}): ContestEntryItem => ({
  id: 'e1', participant: { id: 'p1', name: 'Mei', slug: 'mei', avatar: null },
  submission: { type: 'work', id: 'w1', title: 'Encre Blanche', image: null, href: '/oeuvre/encre-blanche', likes: 3 },
  votes: 4, hasVoted: false, isOwn: false, canWithdraw: false, rank: null, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  sessionAccount = { id: 'me' };
  sessionLoading = false;
  vi.mocked(api.getContest).mockResolvedValue(contest());
  vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry()], nextCursor: null });
  vi.mocked(api.getContestSubmissionOptions).mockResolvedValue({ works: [{ id: 'w9', title: 'Mon one-shot', image: null }], illustrations: [] });
});

describe('contest page spacing', () => {
  it('the list and the detail keep the public page padding, so the display title clears the header', async () => {
    vi.mocked(api.getContests).mockResolvedValue({ items: [] } as never);
    const list = render(<ContestsClient />);
    expect(await screen.findAllByText('Aucun concours')).toHaveLength(2);
    expect((list.container.firstChild as HTMLElement).style.padding).toBe('40px 20px 60px');
    list.unmount();
    const detail = render(<ContestClient id="c1" />);
    await screen.findByRole('heading', { level: 1, name: 'Prix du jeune mangaka 2026' });
    expect((detail.container.firstChild as HTMLElement).style.padding).toBe('40px 20px 60px');
  });
});

describe('contest wording', () => {
  it('counts days, closes, and pluralises', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    expect(deadlineLabel('2026-12-31T12:00:00Z', now)).toBe('Clôture dans 30 j');
    expect(deadlineLabel('2026-12-01T20:00:00Z', now)).toBe('Clôture aujourd’hui');
    expect(deadlineLabel('2026-11-30T12:00:00Z', now)).toBe('Concours clôturé');
    expect(entryCountLabel(812)).toBe('812 participations reçues');
    expect(rankLabel(1)).toBe('1er');
    expect(rankLabel(3)).toBe('3e');
  });
});

describe('ContestClient', () => {
  it('shows the deadline and entry count as text', async () => {
    render(<ContestClient id="c1" />);
    expect(await screen.findByRole('heading', { level: 1, name: /Prix du jeune mangaka/ })).toBeInTheDocument();
    expect(screen.getAllByText(/Clôture dans 30 j/).length).toBeGreaterThan(0);
    expect(screen.getByText(/2 participations reçues/)).toBeInTheDocument();
  });

  it('PE-6: names who presents the contest (a house, or Encre & Plume for the platform)', async () => {
    vi.mocked(api.getContest).mockResolvedValue(contest({ presentedBy: 'Maison Tsubaki' }));
    render(<ContestClient id="c1" />);
    expect(await screen.findByText('Présenté par Maison Tsubaki')).toBeInTheDocument();
  });

  it('asks a visitor to sign in instead of showing the form', async () => {
    sessionAccount = null;
    render(<ContestClient id="c1" />);
    expect(await screen.findByRole('link', { name: /Se connecter pour participer/ })).toHaveAttribute('href', '/connexion');
    expect(api.getContestSubmissionOptions).not.toHaveBeenCalled();
  });

  it('disables « Participer » once closed', async () => {
    vi.mocked(api.getContest).mockResolvedValue(contest({ status: 'closed' }));
    render(<ContestClient id="c1" />);
    expect(await screen.findByRole('button', { name: 'Concours clôturé' })).toBeDisabled();
  });

  it('refuses to send without a selected submission, then enters the chosen work', async () => {
    vi.mocked(api.enterContest).mockResolvedValue({ id: 'e2', contestId: 'c1', createdAt: '' });
    render(<ContestClient id="c1" />);
    const send = await screen.findByRole('button', { name: /Participer au concours/ });
    await userEvent.click(send);
    expect(await screen.findByRole('alert')).toHaveTextContent('Choisissez');
    expect(api.enterContest).not.toHaveBeenCalled();

    await userEvent.click(await screen.findByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: /Mon one-shot/ }));
    vi.mocked(api.getContest).mockResolvedValue(contest({ myEntryId: 'e2' }));
    await userEvent.click(send);
    await waitFor(() => expect(api.enterContest).toHaveBeenCalledWith('c1', { workId: 'w9' }));
    expect(await screen.findByText('Votre participation est enregistrée')).toBeInTheDocument();
  });

  it('shows the server message on a 409 (already entered, or the work is already in), without confirming', async () => {
    vi.mocked(api.enterContest).mockRejectedValue({ statusCode: 409, message: 'Vous participez déjà à ce concours, ou cette œuvre y est déjà présentée.', error: 'Conflict' });
    render(<ContestClient id="c1" />);
    await screen.findByRole('button', { name: /Participer au concours/ });
    await userEvent.click(await screen.findByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: /Mon one-shot/ }));
    await userEvent.click(screen.getByRole('button', { name: /Participer au concours/ }));
    expect(await screen.findByText(/cette œuvre y est déjà présentée/)).toBeInTheDocument();
    expect(screen.queryByText('Votre participation est enregistrée')).toBeNull();
  });

  it('a vote before the session resolves neither redirects nor votes', async () => {
    sessionAccount = null;
    sessionLoading = true;
    render(<ContestClient id="c1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Voter pour Encre Blanche' }));
    expect(push).not.toHaveBeenCalled();
    expect(api.voteContestEntry).not.toHaveBeenCalled();
  });

  it('toggles a vote optimistically and rolls back with a message on failure', async () => {
    vi.mocked(api.voteContestEntry).mockRejectedValue({ message: 'Le vote du public est fermé pour ce concours.' });
    render(<ContestClient id="c1" />);
    const btn = await screen.findByRole('button', { name: 'Voter pour Encre Blanche' });
    await userEvent.click(btn);
    expect(api.voteContestEntry).toHaveBeenCalledWith('c1', 'e1');
    expect(await screen.findByText('Le vote du public est fermé pour ce concours.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Voter pour Encre Blanche' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/4 votes/)).toBeInTheDocument();
  });

  it('offers no vote on my own entry but its feedback, without internal notes', async () => {
    vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry({ isOwn: true })], nextCursor: null });
    vi.mocked(api.getContestEntryFeedback).mockResolvedValue({ comments: [{ id: 'm1', body: 'Beau trait', createdAt: '' }], resultsPublished: false, rank: null, scores: null });
    render(<ContestClient id="c1" />);
    await screen.findByText('Encre Blanche');
    expect(screen.queryByRole('button', { name: /Voter pour/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Mes retours' }));
    expect(await screen.findByText('Beau trait')).toBeInTheDocument();
  });

  it('AD-9 (owner 2026-12-15): withdraws my entry in two steps, then reloads the contest and its entries', async () => {
    vi.mocked(api.getContest).mockResolvedValue(contest({ myEntryId: 'e1' }));
    vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry({ isOwn: true, canWithdraw: true })], nextCursor: null });
    vi.mocked(api.withdrawContestEntry).mockResolvedValue(undefined);
    render(<ContestClient id="c1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retirer la participation, Encre Blanche' }));
    expect(api.withdrawContestEntry).not.toHaveBeenCalled();
    expect(screen.getByText('La participation, ses votes et les retours du jury seront supprimés.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Confirmer le retrait' }));
    expect(api.withdrawContestEntry).toHaveBeenCalledWith('c1', 'e1');
    expect(await screen.findByText('Participation retirée.')).toBeInTheDocument();
    await waitFor(() => expect(api.getContest).toHaveBeenCalledTimes(2));
  });

  it('a refused withdrawal keeps the entry and says why; an entry not mine to withdraw offers nothing', async () => {
    vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry({ isOwn: true, canWithdraw: true }), entry({ id: 'e2', submission: { ...entry().submission, title: 'Autre' } })], nextCursor: null });
    vi.mocked(api.withdrawContestEntry).mockRejectedValue({ statusCode: 409, message: 'Les résultats sont publiés : la participation ne peut plus être retirée.' });
    render(<ContestClient id="c1" />);
    expect(await screen.findAllByRole('button', { name: /Retirer la participation/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Retirer la participation/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmer le retrait' }));
    expect(await screen.findByText('Les résultats sont publiés : la participation ne peut plus être retirée.')).toBeInTheDocument();
    expect(screen.getByText('Encre Blanche')).toBeInTheDocument();
  });

  it("F-14 (owner 2026-12-15): an erased participant's entry reads « Utilisateur supprimé », no profile link; a co-author may withdraw it", async () => {
    vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry({ participant: { id: 'p1', name: 'Utilisateur supprimé', slug: null, avatar: null }, canWithdraw: true })], nextCursor: null });
    render(<ContestClient id="c1" />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateur supprimé' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retirer la participation, Encre Blanche' })).toBeInTheDocument();
  });

  it('shows the final ranking and no vote control once results are out', async () => {
    vi.mocked(api.getContest).mockResolvedValue(contest({ resultsPublished: true }));
    vi.mocked(api.getContestEntries).mockResolvedValue({ items: [entry({ rank: 1 })], nextCursor: null });
    render(<ContestClient id="c1" />);
    expect(await screen.findByText('1er')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Voter pour/ })).toBeNull();
  });

  it('shows a not-found page for an unknown contest', async () => {
    vi.mocked(api.getContest).mockRejectedValue({ statusCode: 404, message: 'x', error: 'Not Found' });
    render(<ContestClient id="c1" />);
    expect(await screen.findByRole('heading', { name: 'Concours introuvable' })).toBeInTheDocument();
  });

  it('AD-8: the description and the rules read as rich text (headings, lists, a video placeholder), never raw tags', async () => {
    vi.mocked(api.getContest).mockResolvedValue(
      contest({
        description: '<h2>Le thème</h2><p>Ombre <strong>et</strong> lumière</p><div data-video-provider="dailymotion" data-video-id="x8abc12"></div>',
        rules: '<ol><li>Une planche</li><li>Un auteur ou une autrice</li></ol>',
      }),
    );
    const { container } = render(<ContestClient id="c1" />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Le thème' })).toBeInTheDocument();
    const rules = screen.getByRole('region', { name: 'Règlement' });
    expect(within(rules).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Une planche', 'Un auteur ou une autrice']);
    expect(await screen.findByRole('button', { name: 'Lire la vidéo sur Dailymotion' })).toBeInTheDocument(); // mounted after the HTML
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).not.toContain('<');
  });

  it('AD-8: the contests list shows the description as plain text, never raw tags', async () => {
    vi.mocked(api.getContests).mockResolvedValue({
      items: [{ id: 'c1', title: 'Prix du jeune mangaka 2026', description: '<h2>Le thème</h2><p>Ombre &amp; lumière</p>', theme: null, deadline: null, entryCount: 0, status: 'active' }],
      nextCursor: null,
    });
    render(<ContestsClient />);
    expect((await screen.findAllByText('Le thème Ombre & lumière'))[0].tagName).toBe('P');
    expect(screen.queryByText(/<h2>/)).toBeNull();
  });

  it('AD-9: an appointed juror gets a « Jury » link to the judging view; everyone else does not', async () => {
    vi.mocked(api.getContest).mockResolvedValue(contest({ isJuror: true }));
    const { unmount } = render(<ContestClient id="c1" />);
    expect(await screen.findByRole('link', { name: 'Jury' })).toHaveAttribute('href', '/concours/c1/jury');
    unmount();
    vi.mocked(api.getContest).mockResolvedValue(contest({ isJuror: false }));
    render(<ContestClient id="c1" />);
    await screen.findByRole('complementary', { name: 'Participer' });
    expect(screen.queryByRole('link', { name: 'Jury' })).toBeNull();
  });
});
