// Studio 1E « Tout le tome » — the table de montage: every planche of every chapter, grouped per chapter
// (a finished chapter collapsed), the four filters, the tome's progress, the « Bloqué » list, the density
// grid, « ＋ Ajouter une planche » and the CS-6 « Couverture » toggle (now in the chapter row's ⋯ menu).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse, WorkspacePage } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'me', displayName: 'Maya Chen' }, loading: false }) }));
vi.mock('../lib/api', () => ({
  createPage: vi.fn(),
  updateChapter: vi.fn(),
  createChapter: vi.fn(),
  deleteChapter: vi.fn(),
  deletePage: vi.fn(),
  updatePage: vi.fn(),
  updatePageStage: vi.fn(),
}));

/** 'YYYY-MM-DD' `days` from today, in local time (the screen compares calendar days). */
function dayIn(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const page = (o: Partial<WorkspacePage>): WorkspacePage => ({
  id: 'p', chapterId: 'c2', title: 'Planche', stage: 'scenario', kind: 'simple', position: 0, fileTags: [],
  linkedFileIds: [], linkedFiles: [], dueDate: null, labels: [], assignees: [], checklistDone: 0,
  checklistTotal: 0, commentCount: 0, openCorrectionCount: 0, openCorrectionTypes: [], createdById: 'me',
  handoff: { assetId: 'a', version: 1, headVersion: 1, stale: false }, scenarioUnsaved: false, ...o,
});
const MAYA = { accountId: 'me', displayName: 'Maya Chen', avatar: null };
const THEO = { accountId: 'theo', displayName: 'Théo Lambert', avatar: null };
const file = (id: string) => ({ id, name: `${id}.png`, type: 'dessin', version: 1 }) as unknown as WorkspacePage['linkedFiles'][number];

const pages: WorkspacePage[] = [
  // Ch. 1 — finished: two validated planches.
  page({ id: 'a1', chapterId: 'c1', position: 0, title: 'Le départ', stage: 'valide', assignees: [MAYA] }),
  page({ id: 'a2', chapterId: 'c1', position: 1, title: 'Le retour', stage: 'valide', assignees: [MAYA] }),
  // Ch. 2 — in production.
  page({ id: 'b1', position: 0, title: 'Le quai, au matin', stage: 'valide', assignees: [MAYA], linkedFiles: [file('f1'), file('f2')] }),
  page({ id: 'b2', position: 1, title: 'Il ne viendra pas', stage: 'encrage', assignees: [MAYA], dueDate: dayIn(9) }),
  page({ id: 'b3', position: 2, title: 'Champ / contrechamp', stage: 'corrections', openCorrectionCount: 3, assignees: [THEO], dueDate: dayIn(-4) }),
  page({ id: 'b4', position: 3, title: 'La marée monte', stage: 'nemu', fileTags: ['double'], assignees: [THEO], handoff: null }),
  page({ id: 'b5', position: 4, title: '', stage: 'scenario', handoff: null }),
];

let workspace: ProjectWorkspaceResponse;
const reload = vi.fn();
const setWorkspace = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({
    slug: 'lame-de-fond',
    workspace,
    reload,
    setWorkspace,
    chapter: workspace.chapters[1],
    setChapterId: vi.fn(),
    chapterPages: [],
  }),
}));

import * as api from '../lib/api';
import ToutLeTome from '../components/studio/ToutLeTome';

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

function makeWorkspace(canWrite = true): ProjectWorkspaceResponse {
  return {
    title: 'Lame de fond',
    chapters: [
      { id: 'c1', number: 1, title: 'Le port', status: 'published', plancheCount: 2, targetPages: 2, progressPct: 100, hasCover: false },
      { id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 5, targetPages: 8, progressPct: 0, hasCover: true },
    ],
    pages,
    members: [{ ...MAYA, roles: [] }, { ...THEO, roles: [] }],
    viewer: { isMember: true, isOwner: canWrite, canWrite, canManage: canWrite },
  } as unknown as ProjectWorkspaceResponse;
}

beforeEach(() => {
  vi.clearAllMocks();
  workspace = makeWorkspace();
});

const row = (name: RegExp) => screen.getByRole('link', { name });

describe('ToutLeTome — table', () => {
  it('draws the header, the column heads and one group row per chapter', () => {
    render(<ToutLeTome />);
    expect(screen.getByText('Table de montage')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Tout le tome' })).toBeInTheDocument();
    for (const h of ['Pl.', 'Titre', 'Étape', 'La main', 'Échéance', 'Fichiers']) expect(screen.getByText(h)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ch\. 1 Le port/ })).toHaveTextContent('2 planches terminé');
    // The double counts as two planches, like everywhere a planche is numbered.
    expect(screen.getByRole('button', { name: /Ch\. 2 La rencontre/ })).toHaveTextContent('6 planches 1 validée');
  });

  it('collapses a finished chapter and expands the open one; the group row toggles it', async () => {
    const user = userEvent.setup();
    render(<ToutLeTome />);
    const ch1 = screen.getByRole('button', { name: /Ch\. 1 Le port/ });
    expect(ch1).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /Le départ/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Ch\. 2 La rencontre/ })).toHaveAttribute('aria-expanded', 'true');
    await user.click(ch1);
    expect(ch1).toHaveAttribute('aria-expanded', 'true');
    expect(row(/Le départ/)).toBeInTheDocument();
  });

  it('numbers each chapter from 1 (a double spans two numbers) and links every row to the Atelier', () => {
    render(<ToutLeTome />);
    expect(row(/^Planche 01 : Le quai, au matin/)).toHaveAttribute('href', '/projet/lame-de-fond/revision/b1');
    expect(row(/^Planche 04–05 : La marée monte/)).toHaveAttribute('href', '/projet/lame-de-fond/revision/b4');
    expect(row(/^Planche 06 : Sans titre/)).toHaveAttribute('href', '/projet/lame-de-fond/revision/b5');
  });

  it('shows stage, holder, échéance, file count and the CORRECTIONS / DOUBLE / COUV. tags', () => {
    render(<ToutLeTome />);
    const quai = row(/Le quai, au matin/);
    expect(within(quai).getByText('Validé')).toBeInTheDocument();
    expect(within(quai).getByText('Maya')).toBeInTheDocument();
    expect(within(quai).getByText('2')).toBeInTheDocument();
    // The chapter opens on a cover → its first planche carries the tag.
    expect(within(quai).getByText('Couv.')).toBeInTheDocument();
    const champ = row(/Champ \/ contrechamp/);
    expect(within(champ).getByText('3 corrections')).toBeInTheDocument();
    expect(within(champ).getByText('En retard')).toBeInTheDocument();
    expect(within(champ).getByText('Théo')).toBeInTheDocument();
    expect(within(row(/La marée monte/)).getByText('Double')).toBeInTheDocument();
    expect(within(row(/Il ne viendra pas/)).getByText('Encrage')).toBeInTheDocument();
    expect(within(row(/Sans titre/)).getByText('–', { selector: '.ep-tome-who' })).toBeInTheDocument();
  });

  it('draws a 6-segment stage bar: done stages ink, the current one red when it needs attention', () => {
    render(<ToutLeTome />);
    const segs = (name: RegExp) =>
      [...row(name).querySelectorAll<HTMLElement>('.ep-tome-seg')].map((s) => s.style.background);
    expect(segs(/Le quai/)).toEqual([...Array(5).fill('var(--stage-d)'), 'var(--green-pale)']); // validated reads pale green (owner 2026-12-13)
    expect(segs(/Champ/)).toEqual(['var(--stage-d)', 'var(--stage-d)', 'var(--red)', 'var(--line)', 'var(--line)', 'var(--line)']);
    expect(segs(/Il ne viendra pas/)).toEqual([...Array(4).fill('var(--stage-d)'), 'var(--stage-c)', 'var(--line)']);
  });
});

describe('ToutLeTome — filters', () => {
  it('auto-applies on click: En retard, Corrections, À moi, then back to Tout', async () => {
    const user = userEvent.setup();
    render(<ToutLeTome />);
    expect(screen.getByRole('button', { name: 'Tout' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'En retard' }));
    expect(screen.getByRole('button', { name: 'En retard' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('link', { name: /^Planche/ }).map((l) => l.getAttribute('href'))).toEqual(['/projet/lame-de-fond/revision/b3']);

    await user.click(screen.getByRole('button', { name: 'Corrections' }));
    expect(screen.getAllByRole('link', { name: /^Planche/ })).toHaveLength(1);

    // « À moi » = the planches the viewer holds and still has to work on (not the validated ones).
    await user.click(screen.getByRole('button', { name: 'À moi' }));
    expect(screen.getAllByRole('link', { name: /^Planche/ }).map((l) => l.getAttribute('href'))).toEqual(['/projet/lame-de-fond/revision/b2']);
    // A chapter with nothing matching drops out of the table.
    expect(screen.queryByRole('button', { name: /Ch\. 1 Le port/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Tout' }));
    expect(screen.getAllByRole('link', { name: /^Planche/ })).toHaveLength(5);
  });
});

describe('ToutLeTome — side column', () => {
  it('« Avancement du tome »: a planche counts for every stage it has reached, out of the planned total', () => {
    render(<ToutLeTome />);
    const card = screen.getByRole('region', { name: 'Avancement du tome' });
    // planned = Ch. 1 max(2, 2) + Ch. 2 max(8, 6) = 10 ; numbered planches = 8 (the double counts two).
    expect(within(card).getByText('Scénario').nextSibling).toHaveTextContent('8 / 10');
    expect(within(card).getByText('Nemu').nextSibling).toHaveTextContent('7 / 10');
    expect(within(card).getByText('Encrage').nextSibling).toHaveTextContent('4 / 10');
    expect(within(card).getByText('Validé').nextSibling).toHaveTextContent('3 / 10');
    expect(within(screen.getByRole('complementary', { name: 'Synthèse du tome' })).getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '242');
  });

  it('« Bloqué » lists corrections, lateness, an unfrozen scenario and a missing holder', () => {
    render(<ToutLeTome />);
    const card = screen.getByRole('region', { name: 'Bloqué' });
    const lines = within(card).getAllByRole('link').map((l) => l.textContent);
    expect(lines).toEqual([
      'P.03 3 corrections, en retard de 4 j',
      'P.04–05 scénario jamais figé',
      'P.06 sans main',
    ]);
    expect(within(card).getAllByRole('link')[0]).toHaveAttribute('href', '/projet/lame-de-fond/revision/b3');
  });

  it('« Densité du tome »: one square per planned planche, coloured by its stage', () => {
    render(<ToutLeTome />);
    const card = screen.getByRole('region', { name: 'Densité du tome' });
    const squares = [...card.querySelectorAll<HTMLElement>('.ep-tome-dot')].map((s) => s.style.background);
    expect(squares).toEqual([
      'var(--green-pale)', 'var(--green-pale)', // Ch. 1 — validated reads pale green (owner 2026-12-13)
      'var(--green-pale)', 'var(--stage-c)', 'var(--red)', 'var(--stage-b)', 'var(--stage-b)', 'var(--stage-a)', // Ch. 2
      'var(--chip)', 'var(--chip)', // still to come
    ]);
    expect(within(card).getByText("Une case = une planche. La couleur suit l'étape la plus avancée.")).toBeInTheDocument();
  });
});

describe('ToutLeTome — writes', () => {
  it('« ＋ Ajouter une planche » creates a planche in the current chapter, then reloads', async () => {
    const user = userEvent.setup();
    mocked.createPage.mockResolvedValue({});
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: /Ajouter une planche/ }));
    expect(api.createPage).toHaveBeenCalledWith('lame-de-fond', { chapterId: 'c2' });
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  // CS-6 (user, 2026-08-01) — « Couverture » is a per-CHAPTER toggle on the ordinary chapter PATCH.
  it('toggles the chapter cover from the ⋯ menu, optimistically', async () => {
    const user = userEvent.setup();
    mocked.updateChapter.mockResolvedValue({ id: 'c2', hasCover: false });
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 2' }));
    const menu = screen.getByRole('menu', { name: 'Options du chapitre 2' });
    await user.click(within(menu).getByRole('menuitem', { name: 'Retirer la couverture' }));
    expect(api.updateChapter).toHaveBeenCalledWith('c2', { hasCover: false });
    expect(setWorkspace.mock.calls[0]![0].chapters[1].hasCover).toBe(false);
    expect(await screen.findByRole('status')).toHaveTextContent('Couverture retirée');
  });

  it('puts the cover back and says why when the save fails', async () => {
    const user = userEvent.setup();
    mocked.updateChapter.mockRejectedValue({ message: 'Boom' });
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 2' }));
    await user.click(screen.getByRole('menuitem', { name: 'Retirer la couverture' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom');
    expect(setWorkspace).toHaveBeenLastCalledWith(workspace);
  });

  it('offers « Ouvrir sur une couverture » on a chapter without one', async () => {
    const user = userEvent.setup();
    mocked.updateChapter.mockResolvedValue({ id: 'c1', hasCover: true });
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Ouvrir sur une couverture' }));
    expect(api.updateChapter).toHaveBeenCalledWith('c1', { hasCover: true });
  });

  it('a read-only viewer gets no add button and no chapter menu', () => {
    workspace = makeWorkspace(false);
    render(<ToutLeTome />);
    expect(screen.queryByRole('button', { name: /Ajouter une planche/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Options du chapitre/ })).toBeNull();
    expect(screen.getAllByRole('link', { name: /^Planche/ }).length).toBeGreaterThan(0);
  });
});

describe('ToutLeTome — CS-7 « Supprimer le chapitre »', () => {
  it('deletes an empty draft chapter after a confirmation', async () => {
    workspace = makeWorkspace();
    workspace.chapters.push({ id: 'c3', number: 3, title: 'Le large', status: 'draft', plancheCount: 0, targetPages: 8, progressPct: 0, hasCover: true } as never);
    mocked.deleteChapter.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 3' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le chapitre' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer le chapitre' }));
    expect(api.deleteChapter).toHaveBeenCalledWith('c3');
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it('states the blocker instead of a delete button: planches still inside, or the chapter is online', async () => {
    const user = userEvent.setup();
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 2' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le chapitre' }));
    let dialog = screen.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' });
    expect(dialog).toHaveTextContent('Ce chapitre contient 5 planches. Déplacez-les ou supprimez-les d’abord.');
    expect(within(dialog).queryByRole('button', { name: 'Supprimer le chapitre' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Fermer' }));

    await user.click(screen.getByRole('button', { name: 'Options du chapitre 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le chapitre' }));
    dialog = screen.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' });
    expect(dialog).toHaveTextContent('Un chapitre déjà paru ne se supprime pas : dépubliez-le, il reste dans le projet.');
    expect(api.deleteChapter).not.toHaveBeenCalled();
  });

  it('PUB-1: a chapter that was online once (since unpublished) is never deleted; a scheduled one is cancelled first', async () => {
    workspace = makeWorkspace();
    workspace.chapters.push(
      { id: 'c3', number: 3, title: 'Le large', status: 'draft', firstPublishedAt: '2026-11-01T10:00:00Z', plancheCount: 0, targetPages: 8, progressPct: 0, hasCover: true } as never,
      { id: 'c4', number: 4, title: 'La côte', status: 'scheduled', plancheCount: 0, targetPages: 8, progressPct: 0, hasCover: true } as never,
    );
    const user = userEvent.setup();
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 3' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le chapitre' }));
    expect(screen.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' })).toHaveTextContent('Un chapitre déjà paru ne se supprime pas');
    await user.click(screen.getByRole('button', { name: 'Fermer' }));
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 4' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer le chapitre' }));
    expect(screen.getByRole('alertdialog', { name: 'Supprimer le chapitre ?' })).toHaveTextContent('Ce chapitre est programmé : annulez d’abord sa sortie depuis Publier.');
    expect(api.deleteChapter).not.toHaveBeenCalled();
  });

  it('deleting a chapter is the leadership\'s: a writer outside it gets no delete entry', async () => {
    workspace = makeWorkspace();
    (workspace.viewer as { canManage: boolean }).canManage = false;
    const user = userEvent.setup();
    render(<ToutLeTome />);
    await user.click(screen.getByRole('button', { name: 'Options du chapitre 2' }));
    expect(screen.queryByRole('menuitem', { name: 'Supprimer le chapitre' })).toBeNull();
  });
});

describe('ToutLeTome — house rules', () => {
  it('renders no check/cross glyph and no emoji as text', () => {
    const { container } = render(<ToutLeTome />);
    expect(container.textContent).not.toMatch(/[✓✔✅✕✖❌✗]/u);
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('hand-styles no button colour', () => {
    const { container } = render(<ToutLeTome />);
    for (const b of container.querySelectorAll<HTMLButtonElement>('button')) {
      expect(b.style.background).toBe('');
      expect(b.style.backgroundColor).toBe('');
      expect(b.style.color).toBe('');
    }
  });
});
