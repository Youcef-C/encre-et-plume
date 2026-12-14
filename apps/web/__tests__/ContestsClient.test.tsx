import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrganizerContestDto } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getMyContests: vi.fn(), createContest: vi.fn(), getMyContest: vi.fn(), getOrganizerContestEntries: vi.fn(), publishContest: vi.fn(),
}));

import * as api from '../lib/api';
import ContestsClient from '../components/espace-editeur/ContestsClient';
import ContestDetailClient from '../components/espace-editeur/ContestDetailClient';

const contest = (over: Partial<OrganizerContestDto> = {}): OrganizerContestDto => ({
  id: 'c1', title: 'Prix du jeune mangaka', theme: 'Premiers pas', description: null, rules: null, contentTypes: ['manga'], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ['1re place : une rencontre'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false,
  state: 'draft', publishedAt: null, resultsPublishedAt: null, entryCount: 0, ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('ContestsClient (PE-6)', () => {
  it('lists the editor contests with their state', async () => {
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [contest()], nextCursor: null });
    render(<ContestsClient />);
    expect(await screen.findByRole('link', { name: 'Prix du jeune mangaka' })).toHaveAttribute('href', '/espace-editeur/concours/c1');
    expect(screen.getByText('Brouillon')).toBeInTheDocument();
  });

  it('creates a draft from the « Lancer un concours » dialog', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockResolvedValue(contest());
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    expect(screen.getByRole('dialog', { name: 'Lancer un concours' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Créer le brouillon' })).toBeDisabled();
    await user.type(screen.getByLabelText('Titre'), 'Prix du jeune mangaka');
    await user.type(screen.getByLabelText('Thème'), 'Premiers pas');
    await user.type(screen.getByLabelText('Date limite'), '2027-03-01');
    await user.type(screen.getByLabelText('Récompense, 1re place'), 'Une rencontre');
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    const sent = vi.mocked(api.createContest).mock.calls[0][0];
    expect(sent).toMatchObject({ title: 'Prix du jeune mangaka', contentTypes: ['manga'], prizes: ['1re place : Une rencontre'], participation: 'solo' });
  });

  it('shows the submit error inline', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockRejectedValue({ statusCode: 400, message: 'La date limite doit être dans le futur.', error: 'Bad Request' });
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    await user.type(screen.getByLabelText('Titre'), 'T');
    await user.type(screen.getByLabelText('Thème'), 'T');
    await user.type(screen.getByLabelText('Date limite'), '2020-01-01');
    await user.type(screen.getByLabelText('Récompense, 1re place'), 'x');
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Échec de la création du concours. La date limite doit être dans le futur.');
  });
});

describe('ContestDetailClient (PE-6)', () => {
  it('a draft offers publication and shows the empty entries state', async () => {
    vi.mocked(api.getMyContest).mockResolvedValue(contest());
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [], nextCursor: null });
    render(<ContestDetailClient id="c1" />);
    expect(await screen.findByRole('button', { name: 'Publier le concours' })).toBeInTheDocument();
    expect(await screen.findByText("Aucune participation pour l'instant.")).toBeInTheDocument();
  });

  it('results publication takes a confirmation and is only offered once the contest is closed', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.getMyContest).mockResolvedValue(contest({ state: 'live', publishedAt: '2026-12-01T00:00:00Z' }));
    const { unmount } = render(<ContestDetailClient id="c1" />);
    await screen.findByRole('heading', { name: 'Prix du jeune mangaka' });
    expect(screen.queryByRole('button', { name: 'Publier les résultats' })).toBeNull();
    unmount();
    vi.mocked(api.getMyContest).mockResolvedValue(contest({ state: 'closed', publishedAt: '2026-12-01T00:00:00Z' }));
    render(<ContestDetailClient id="c1" />);
    await user.click(await screen.findByRole('button', { name: 'Publier les résultats' }));
    expect(screen.getByRole('button', { name: 'Confirmer la publication' })).toBeInTheDocument();
  });
});
