import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import userEvent from '@testing-library/user-event';
import type { OrganizerContestDto, OrganizerEntryDto } from '@encre-et-plume/shared';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav, usePathname: () => '/admin/concours', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getMyContests: vi.fn(), createContest: vi.fn(), getMyContest: vi.fn(), getOrganizerContestEntries: vi.fn(), publishContest: vi.fn(), rankContestEntries: vi.fn(),
  getAdminArticles: vi.fn(), searchPeople: vi.fn(), addContestReviewer: vi.fn(), createAdminContest: vi.fn(), getAdminContests: vi.fn(), adminList: vi.fn(), adminExportUrl: vi.fn(() => '/export'),
}));

import * as api from '../lib/api';
import ContestsClient from '../components/espace-editeur/ContestsClient';
import ContestDetailClient from '../components/espace-editeur/ContestDetailClient';

const contest = (over: Partial<OrganizerContestDto> = {}): OrganizerContestDto => ({
  id: 'c1', title: 'Prix du jeune mangaka', theme: 'Premiers pas', description: null, rules: null, contentTypes: ['manga', 'illustration'], lengthTypes: ['oneshot'], genres: [], level: 'ouvert',
  participation: 'solo', maxTeamSize: null, startAt: null, deadline: '2027-03-01T22:59:00.000Z', resultsAt: null, winnerCount: 1,
  prizes: ['1re place : une rencontre'], judgingCriteria: ['Narration'], scoreScale: 10, publicVoting: false, publicWeight: 0,
  state: 'draft', submittedAt: null, rejectionReason: null, branding: null, publishedAt: null, resultsPublishedAt: null, entryCount: 0, ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('ContestsClient (PE-6)', () => {
  it('lists the editor contests with their state', async () => {
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [contest()], nextCursor: null });
    render(<ContestsClient />);
    expect(await screen.findByRole('link', { name: 'Prix du jeune mangaka' })).toHaveAttribute('href', '/espace-editeur/concours/c1');
    expect(screen.getByText('Brouillon')).toBeInTheDocument();
    expect(screen.queryByText('Espace édition')).toBeNull(); // Task 23 polish: the side panel names the space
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

  it('AD-8: the description and the rules are written in rich text editors and sent as HTML', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockResolvedValue(contest());
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    const editorOf = async (name: string) => ((await screen.findByRole('textbox', { name })) as HTMLElement & { editor: Editor }).editor;
    const desc = await editorOf('Description');
    const rules = await editorOf('Règlement et conditions');
    expect(screen.getByText('0 / 4 000 caractères')).toBeInTheDocument();
    expect(screen.getByText('0 / 8 000 caractères')).toBeInTheDocument();
    act(() => void desc.commands.insertContent('<h2>Le thème</h2>'));
    act(() => void rules.commands.insertContent('<ol><li><p>Une planche</p></li></ol>'));
    await user.type(screen.getByLabelText('Titre'), 'Prix du jeune mangaka');
    await user.type(screen.getByLabelText('Thème'), 'Premiers pas');
    await user.type(screen.getByLabelText('Date limite'), '2027-03-01');
    await user.type(screen.getByLabelText('Récompense, 1re place'), 'Une rencontre');
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    expect(vi.mocked(api.createContest).mock.calls[0][0]).toMatchObject({ description: '<h2>Le thème</h2>', rules: '<ol><li><p>Une planche</p></li></ol>' });
  });

  const fillBrief = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText('Titre'), 'Prix du jeune mangaka');
    await user.type(screen.getByLabelText('Thème'), 'Premiers pas');
    await user.type(screen.getByLabelText('Date limite'), '2027-03-01');
    await user.type(screen.getByLabelText('Récompense, 1re place'), 'Une rencontre');
  };

  it('PE-6: house banner, an existing announcement article and the jury, all from the creation dialog', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockResolvedValue(contest());
    vi.mocked(api.getAdminArticles).mockResolvedValue({
      items: [
        { id: 'art1', title: 'Le prix est lancé', category: 'concours', status: 'pending_review', rejected: false, author: { id: 'me', displayName: 'Kana' }, contest: null, publishedAt: null, scheduledAt: null, updatedAt: '' },
        { id: 'art2', title: 'Déjà en ligne', category: 'concours', status: 'published', rejected: false, author: { id: 'me', displayName: 'Kana' }, contest: null, publishedAt: '', scheduledAt: null, updatedAt: '' },
      ],
      nextCursor: null,
    });
    vi.mocked(api.searchPeople).mockResolvedValue({ items: [{ userId: 'u7', name: 'Mina Sato' }] } as never);
    vi.mocked(api.addContestReviewer).mockResolvedValue(undefined);
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    await fillBrief(user);
    await user.click(screen.getByRole('checkbox', { name: /bannière de ma maison/ }));
    await user.click(screen.getByRole('combobox', { name: "Article d'annonce" }));
    await user.click(await screen.findByRole('option', { name: 'Lier un article existant' }));
    await user.click(await screen.findByRole('combobox', { name: 'Article à lier' }));
    // An editor relinks only an article not yet published (AD-8).
    expect(screen.queryByRole('option', { name: 'Déjà en ligne' })).toBeNull();
    await user.click(await screen.findByRole('option', { name: 'Le prix est lancé' }));
    await user.type(screen.getByLabelText('Ajouter une personne au jury'), 'Mina');
    await user.click(await screen.findByRole('button', { name: 'Ajouter Mina Sato au jury' }));
    expect(screen.getByRole('button', { name: 'Retirer Mina Sato' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    expect(vi.mocked(api.createContest).mock.calls[0][0]).toMatchObject({ branded: true, articleId: 'art1' });
    await vi.waitFor(() => expect(api.addContestReviewer).toHaveBeenCalledWith('c1', 'u7'));
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith('/espace-editeur/concours/c1'));
  });

  it('PE-6: a refused jury appointment is shown, naming who, before the editor leaves the dialog', async () => {
    const user = userEvent.setup();
    nav.push.mockClear();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockResolvedValue(contest());
    vi.mocked(api.searchPeople).mockResolvedValue({ items: [{ userId: 'u7', name: 'Mina Sato' }, { userId: 'u8', name: 'Léo Martin' }] } as never);
    vi.mocked(api.addContestReviewer).mockImplementation(async (_c: string, id: string) => {
      if (id === 'u8') throw { statusCode: 404, message: 'Personne introuvable.' };
    });
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    await fillBrief(user);
    await user.type(screen.getByLabelText('Ajouter une personne au jury'), 'Ma');
    await user.click(await screen.findByRole('button', { name: 'Ajouter Mina Sato au jury' }));
    await user.type(screen.getByLabelText('Ajouter une personne au jury'), 'Lé');
    await user.click(await screen.findByRole('button', { name: 'Ajouter Léo Martin au jury' }));
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Le concours est créé, mais ces personnes n'ont pas pu rejoindre le jury : Léo Martin.");
    expect(nav.push).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Créer le brouillon' })).toBeNull(); // no second contest
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(nav.push).toHaveBeenCalledWith('/espace-editeur/concours/c1');
  });

  it('PE-6: « Lier un article existant » pages through the caller\'s articles', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    const art = (id: string, title: string) => ({ id, title, category: 'concours', status: 'draft', rejected: false, author: { id: 'me', displayName: 'Kana' }, contest: null, publishedAt: null, scheduledAt: null, updatedAt: '' });
    vi.mocked(api.getAdminArticles)
      .mockResolvedValueOnce({ items: [art('art1', 'Premier article')], nextCursor: 'art1' } as never)
      .mockResolvedValueOnce({ items: [art('art2', 'Second article')], nextCursor: null } as never);
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    await user.click(screen.getByRole('combobox', { name: "Article d'annonce" }));
    await user.click(await screen.findByRole('option', { name: 'Lier un article existant' }));
    await user.click(await screen.findByRole('button', { name: "Voir plus d'articles" }));
    expect(api.getAdminArticles).toHaveBeenLastCalledWith({ mine: 'true', cursor: 'art1' });
    await user.click(await screen.findByRole('combobox', { name: 'Article à lier' }));
    expect(await screen.findByRole('option', { name: 'Second article' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Voir plus d'articles" })).toBeNull();
  });

  it('PE-6: « Rédiger l\'article » opens the AD-8 editor pre-linked to the new contest', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContests).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.createContest).mockResolvedValue(contest());
    render(<ContestsClient />);
    await user.click(await screen.findByRole('button', { name: 'Lancer un concours' }));
    await fillBrief(user);
    await user.click(screen.getByRole('combobox', { name: "Article d'annonce" }));
    await user.click(await screen.findByRole('option', { name: "Rédiger l'article" }));
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith('/espace-editeur/actualites/nouveau?concours=c1'));
    expect(vi.mocked(api.createContest).mock.calls[0][0].articleId).toBeUndefined();
  });

  it('PE-6: a platform contest carries the Encre & Plume banner, no house option', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminList).mockResolvedValue({ items: [], total: 0, page: 1, size: 25 });
    render(<ContestsClient staff />);
    await user.click(await screen.findByRole('button', { name: '＋ Nouveau concours' }));
    expect(screen.queryByRole('checkbox', { name: /bannière de ma maison/ })).toBeNull();
    expect(screen.getByText('Concours de la plateforme, sous la bannière Encre & Plume.')).toBeInTheDocument();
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
  it('a draft is submitted for the staff\'s approval (AD-9) and shows the empty entries state', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContest).mockResolvedValue(contest());
    vi.mocked(api.publishContest).mockResolvedValue(contest({ state: 'pending', submittedAt: '2026-12-15T10:00:00Z' }));
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [], nextCursor: null });
    render(<ContestDetailClient id="c1" />);
    expect(await screen.findByText("Aucune participation pour l'instant.")).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: "Soumettre à l'approbation" }));
    expect(api.publishContest).toHaveBeenCalledWith('c1');
    expect(await screen.findByText("En attente d'approbation : l'équipe Encre & Plume le met en ligne dès qu'elle l'a validé. Il ne se modifie plus pendant l'examen.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Soumettre à l'approbation" })).toBeNull();
    // Frozen while the staff review it (the API refuses an edit too).
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
  });

  it('a refused contest shows the staff\'s reason on the draft, ready to be submitted again', async () => {
    vi.mocked(api.getMyContest).mockResolvedValue(contest({ rejectionReason: 'Les dates se chevauchent.' }));
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [], nextCursor: null });
    render(<ContestDetailClient id="c1" />);
    expect(await screen.findByText('Les dates se chevauchent.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Soumettre à l'approbation" })).toBeInTheDocument();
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

  const entry = (n: number, over: Partial<OrganizerEntryDto> = {}): OrganizerEntryDto => ({
    id: `e${n}`, participant: { id: `p${n}`, name: `Artiste ${n}`, slug: null, avatar: null }, submission: { type: 'work', id: `w${n}`, title: `Titre ${n}`, href: `/oeuvre/w${n}`, image: null }, publicVotes: 0,
    accepted: true, rank: null, scores: null, myScores: null, comments: [], createdAt: '2026-12-01T00:00:00Z', ...over,
  });
  const live = () => contest({ state: 'closed', publishedAt: '2026-12-01T00:00:00Z' });

  it('loads further pages of entries', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContest).mockResolvedValue(live());
    vi.mocked(api.getOrganizerContestEntries)
      .mockResolvedValueOnce({ items: [entry(1)], nextCursor: 'e1' })
      .mockResolvedValueOnce({ items: [entry(2)], nextCursor: null });
    render(<ContestDetailClient id="c1" />);
    expect(await screen.findByRole('link', { name: 'Titre 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByRole('link', { name: 'Titre 2' })).toBeInTheDocument();
    expect(api.getOrganizerContestEntries).toHaveBeenLastCalledWith('c1', { type: '', cursor: 'e1' });
    expect(screen.queryByRole('button', { name: 'Charger plus' })).toBeNull();
  });

  it('saves only the ranks that were edited, so a filtered or paged list never clears the others', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContest).mockResolvedValue(live());
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [entry(1, { rank: 2 }), entry(2)], nextCursor: null });
    vi.mocked(api.rankContestEntries).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" />);
    await screen.findByRole('link', { name: 'Titre 1' });
    expect(screen.getByRole('button', { name: 'Enregistrer le classement' })).toBeDisabled();
    const [r1, r2] = screen.getAllByLabelText(/^Rang, /);
    await user.clear(r1); // clearing an existing rank is sent as null
    await user.type(r2, '1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le classement' }));
    expect(api.rankContestEntries).toHaveBeenCalledWith('c1', { ranks: [{ entryId: 'e1', rank: null }, { entryId: 'e2', rank: 1 }] });
  });

  it('filters by the contest content types and refetches', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContest).mockResolvedValue(live());
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [entry(1)], nextCursor: null });
    render(<ContestDetailClient id="c1" />);
    await screen.findByRole('link', { name: 'Titre 1' });
    await user.click(screen.getByRole('button', { name: 'Illustration' }));
    expect(api.getOrganizerContestEntries).toHaveBeenLastCalledWith('c1', { type: 'illustration', cursor: undefined });
  });

  it('keeps unsaved rank edits when the filter changes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyContest).mockResolvedValue(live());
    vi.mocked(api.getOrganizerContestEntries).mockResolvedValue({ items: [entry(1)], nextCursor: null });
    vi.mocked(api.rankContestEntries).mockResolvedValue(undefined);
    render(<ContestDetailClient id="c1" />);
    await screen.findByRole('link', { name: 'Titre 1' });
    await user.type(screen.getByLabelText('Rang'), '1');
    await user.click(screen.getByRole('button', { name: 'Illustration' }));
    await screen.findByRole('link', { name: 'Titre 1' });
    expect(screen.getByLabelText('Rang')).toHaveValue('1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le classement' }));
    expect(api.rankContestEntries).toHaveBeenCalledWith('c1', { ranks: [{ entryId: 'e1', rank: 1 }] });
  });
});
