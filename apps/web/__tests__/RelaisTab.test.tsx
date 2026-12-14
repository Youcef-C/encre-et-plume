// Studio 2C « Qui a la main » — grouping by holder, the filter chips, the derived status, row actions
// wired to the page API (« la main » = first assignee), « Relancer », the menus and the journal.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse, RelayJournalResponse, WorkspacePage } from '@encre-et-plume/shared';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'me', displayName: 'Maya Chen' }, loading: false }) }));

const hourAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
const journal: RelayJournalResponse = {
  events: [
    { id: 'e1', kind: 'handoff', pageId: 'd', chapterId: 'c2', actorId: 'me', actorName: 'Maya Chen', toId: 'theo', toName: 'Théo Lambert', stage: null, note: null, createdAt: new Date().toISOString() },
    { id: 'e2', kind: 'stage', pageId: 'b', chapterId: 'c2', actorId: 'theo', actorName: 'Théo Lambert', toId: null, toName: null, stage: 'corrections', note: null, createdAt: new Date().toISOString() },
  ],
  nextCursor: null,
  heldSince: { a: hourAgo },
};
vi.mock('../lib/api', () => ({
  getRelay: vi.fn(() => Promise.resolve(journal)),
  nudgePage: vi.fn().mockResolvedValue(undefined),
  updatePage: vi.fn().mockResolvedValue({}),
  updatePageStage: vi.fn().mockResolvedValue({}),
  // PlanchesTab (STAGE_META) imports these at module level.
  createChapter: vi.fn(),
  createPage: vi.fn(),
  deletePage: vi.fn(),
}));

const page = (o: Partial<WorkspacePage>): WorkspacePage => ({
  id: 'p', chapterId: 'c2', title: 'Planche', stage: 'scenario', kind: 'simple', position: 0, fileTags: [],
  linkedFileIds: [], linkedFiles: [], dueDate: null, labels: [], assignees: [], checklistDone: 0,
  checklistTotal: 0, commentCount: 0, openCorrectionCount: 0, openCorrectionTypes: [], createdById: 'me',
  handoff: null, scenarioUnsaved: false, ...o,
});
const MAYA = { accountId: 'me', displayName: 'Maya Chen', avatar: null };
const THEO = { accountId: 'theo', displayName: 'Théo Lambert', avatar: null };
const dessin = { assetId: 'f', type: 'dessin' as const, filename: 'p.png', version: 1 };

const pages = [
  page({ id: 'a', position: 0, title: 'Il ne viendra pas', stage: 'encrage', assignees: [MAYA], linkedFiles: [dessin] }),
  page({ id: 'b', position: 1, title: 'Champ / contrechamp', stage: 'corrections', openCorrectionCount: 3, assignees: [MAYA] }),
  page({ id: 'c', position: 2, title: 'Retour au cargo', stage: 'scenario', assignees: [THEO], dueDate: '2020-01-01', linkedFiles: [{ ...dessin, type: 'scenario' }] }),
  page({ id: 'd', position: 3, title: 'Sans titre', stage: 'scenario' }),
];
const workspace = {
  title: 'Lame de fond',
  chapters: [{ id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 4, targetPages: 8, progressPct: 0 }],
  pages,
  members: [
    { ...MAYA, roles: ['dessinateur'], role: 'dessinateur' },
    { ...THEO, roles: ['scenariste'], role: 'scenariste' },
  ],
  viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
} as unknown as ProjectWorkspaceResponse;

const reload = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({ slug: 'lame-de-fond', workspace, reload, chapter: workspace.chapters[0], setChapterId: vi.fn(), chapterPages: pages }),
}));

import * as api from '../lib/api';
import RelaisTab from '../components/studio/RelaisTab';

describe('RelaisTab (2C « Qui a la main »)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('groups the chapter by holder with counts, derived statuses and the right actions', async () => {
    render(<RelaisTab />);
    expect(screen.getByText('Relais').closest('.ep-eyebrow')).toHaveTextContent('Relais Chapitre 2');
    expect(screen.getByRole('heading', { name: 'Qui a la main' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chez moi 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chez les autres 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sans main 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'En retard 1' })).toBeInTheDocument();

    const mine = screen.getByRole('rowgroup', { name: 'Chez toi, 2 planches' });
    expect(within(mine).getByText('Tu es au dessin sur ce chapitre')).toBeInTheDocument();
    const r1 = within(mine).getByRole('row', { name: 'Planche 01' });
    expect(within(r1).getByText('Encrage en cours')).toBeInTheDocument();
    expect(within(r1).getByRole('link', { name: 'Reprendre' })).toHaveAttribute('href', '/projet/lame-de-fond/revision/a');
    await waitFor(() => expect(within(r1).getByText('2 j')).toBeInTheDocument()); // heldSince from the journal
    const r2 = within(mine).getByRole('row', { name: 'Planche 02' });
    expect(within(r2).getByText('Corrections à traiter').closest('button')).toHaveTextContent('Corrections à traiter 3');
    expect(within(r2).getByRole('link', { name: 'Corriger' })).toBeInTheDocument();

    const others = screen.getByRole('rowgroup', { name: 'Chez les autres, 1 planche' });
    expect(within(others).getByText('scénariste', { exact: false })).toHaveTextContent('1 scénariste');
    expect(within(others).getByText('Scénario à figer')).toBeInTheDocument();
    expect(within(others).getByRole('button', { name: 'Relancer' })).toBeInTheDocument();

    const none = screen.getByRole('rowgroup', { name: 'Sans main, 1 planche' });
    expect(within(none).getByText('Sans main', { selector: 'button' })).toBeInTheDocument();
  });

  it('chips filter the table (« En retard » = due date passed, not validated) and toggle off', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    await user.click(screen.getByRole('button', { name: 'En retard 1' }));
    expect(screen.getByRole('button', { name: 'En retard 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('rowgroup', { name: /Chez toi/ })).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Planche 03' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'En retard 1' }));
    expect(screen.getByRole('rowgroup', { name: /Chez toi/ })).toBeInTheDocument();
  });

  it('« Prendre la main » makes the viewer the holder, then reloads the workspace and the journal', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    await user.click(screen.getByRole('button', { name: 'Prendre la main' }));
    expect(api.updatePage).toHaveBeenCalledWith('d', { assigneeIds: ['me'] });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(api.getRelay).toHaveBeenCalledTimes(2);
  });

  it('« Passer ▾ » lists members by role; « Laisser sans main » clears the holder', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    const r1 = screen.getByRole('row', { name: 'Planche 01' });
    await user.click(within(r1).getByRole('button', { name: 'Passer' }));
    const menu = screen.getByRole('menu', { name: 'Passer la main, Pl. 01' });
    expect(within(menu).getByText('Scénaristes')).toBeInTheDocument();
    expect(within(menu).getByText('Dessin')).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: /Théo Lambert/ }));
    expect(api.updatePage).toHaveBeenCalledWith('a', { assigneeIds: ['theo'] });

    await user.click(within(r1).getByRole('button', { name: 'Passer' }));
    await user.click(screen.getByRole('menuitem', { name: 'Laisser sans main' }));
    expect(api.updatePage).toHaveBeenCalledWith('a', { assigneeIds: [] });
  });

  it('« Relancer » nudges the holder; a 429 shows the server message', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    await user.click(screen.getByRole('button', { name: 'Relancer' }));
    expect(api.nudgePage).toHaveBeenCalledWith('c');
    expect(await screen.findByText('Relance envoyée à Théo.')).toBeInTheDocument();

    vi.mocked(api.nudgePage).mockRejectedValueOnce({ statusCode: 429, message: 'Cette planche a déjà été relancée il y a moins d’une heure.', error: '' });
    await user.click(screen.getByRole('button', { name: 'Relancer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('déjà été relancée');
  });

  it('cell « Étape » moves the stage; Validé is blocked while corrections are open', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    const r2 = screen.getByRole('row', { name: 'Planche 02' });
    await user.click(within(r2).getByRole('button', { name: 'Corrections' }));
    const menu = screen.getByRole('menu', { name: 'Étape, Pl. 02' });
    expect(within(menu).getByRole('menuitem', { name: /Validé/ })).toHaveAttribute('aria-disabled', 'true');
    expect(within(menu).getByText('3 corrections ouvertes empêchent le passage en Validé.')).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Scénario.*fait/ })).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: /Propre/ }));
    expect(api.updatePageStage).toHaveBeenCalledWith('b', 'propre');
  });

  it('« Ouvrir ▾ » routes to the planche, its scenario, the chapter scenario, files and the chemin de fer', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    await user.click(screen.getByRole('button', { name: /^Ouvrir/ }));
    await user.click(screen.getByRole('menuitem', { name: /Scénario de la planche/ }));
    expect(push).toHaveBeenCalledWith('/projet/lame-de-fond/editeur/c');
    await user.click(screen.getByRole('button', { name: /^Ouvrir/ }));
    await user.click(screen.getByRole('menuitem', { name: /Ouvrir les fichiers/ }));
    expect(push).toHaveBeenCalledWith('/projet/lame-de-fond?tab=fichiers&ch=2');
    await user.click(screen.getByRole('button', { name: /^Ouvrir/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Voir dans le chemin de fer' }));
    expect(push).toHaveBeenCalledWith('/projet/lame-de-fond?ch=2');
  });

  it('cell « Statut » → « Fixer une échéance » writes the page dueDate', async () => {
    const user = userEvent.setup();
    render(<RelaisTab />);
    const r3 = screen.getByRole('row', { name: 'Planche 03' });
    await user.click(within(r3).getByRole('button', { name: 'Scénario à figer' }));
    const menu = screen.getByRole('menu', { name: 'Statut, Pl. 03' });
    expect(within(menu).getByText(/Échéance dépassée/)).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Relancer Théo' })).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: 'Fixer une échéance' }));
    const input = screen.getByLabelText('Échéance de la planche');
    await user.clear(input);
    await user.type(input, '2027-01-15');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updatePage).toHaveBeenCalledWith('c', { dueDate: '2027-01-15' });
  });

  it('shows the load per member and the journal, newest first, with planche numbers', async () => {
    render(<RelaisTab />);
    const load = screen.getByRole('region', { name: 'Charge par personne' });
    expect(within(load).getByText('Toi').closest('li')).toHaveTextContent('Toi dessin');
    expect(within(load).getByText('Théo').closest('li')).toHaveTextContent('Théo scénario');
    const j = screen.getByRole('region', { name: 'Journal du relais' });
    await waitFor(() => expect(within(j).getAllByRole('listitem')).toHaveLength(2));
    expect(within(j).getAllByRole('listitem')[0]).toHaveTextContent(/Maya a passé P\.04 à Théo/);
    expect(within(j).getAllByRole('listitem')[1]).toHaveTextContent(/Théo a renvoyé P\.02 en corrections/);
    expect(screen.getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '230');
  });

  it('renders no status legend — it was a design note, not app UI (owner 2026-12-13)', () => {
    render(<RelaisTab />);
    expect(screen.queryByRole('table', { name: /Les valeurs possibles de Statut/ })).toBeNull();
  });
});
