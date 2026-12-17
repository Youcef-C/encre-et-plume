// Studio 1D « Atelier » — one planche: cases from its scenario, the canvas pins, the stage bar (CS-26
// gate), « Passer la main », the corrections panel (CS-5 resolve / assign, CS-24 verify / reopen /
// deep link), « Nouvelle correction » (correction | commentaire) and the Versions tab.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CorrectionDto, ProjectWorkspaceResponse, ReviewPayload, WorkspacePage } from '@encre-et-plume/shared';

const router = { push: vi.fn(), replace: vi.fn() };
let searchParams = new URLSearchParams('ch=2');
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => searchParams }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'me', displayName: 'Maya Chen' }, loading: false }) }));
vi.mock('../lib/api', () => ({
  getReview: vi.fn(),
  getEditorDocument: vi.fn(),
  getPageDetail: vi.fn(),
  getAssetVersions: vi.fn(),
  listProjectAssets: vi.fn(),
  getAssetPreview: vi.fn(),
  listCorrections: vi.fn(),
  createCorrection: vi.fn(),
  updateCorrection: vi.fn(),
  verifyCorrection: vi.fn(),
  replyToCorrection: vi.fn(),
  listCorrectionReplies: vi.fn(),
  deleteCorrection: vi.fn(),
  validateReview: vi.fn(),
  addCaseComment: vi.fn(),
  addPageComment: vi.fn(),
  deletePageComment: vi.fn(),
  deleteCaseComment: vi.fn(),
  updatePage: vi.fn(),
  updatePageStage: vi.fn(),
  acknowledgeHandoff: vi.fn(),
}));

const page = (o: Partial<WorkspacePage> = {}): WorkspacePage => ({
  id: 'p7', chapterId: 'c2', title: 'Planche 7', stage: 'encrage', kind: 'simple', position: 6, fileTags: [],
  linkedFileIds: [], linkedFiles: [], dueDate: null, labels: [], assignees: [], checklistDone: 0, checklistTotal: 0,
  commentCount: 0, openCorrectionCount: 1, openCorrectionTypes: ['dessin'], createdById: 'me', handoff: null,
  scenarioUnsaved: false, ...o,
});
const MAYA = { accountId: 'me', displayName: 'Maya Chen', avatar: null, roles: ['dessinateur'] };
const THEO = { accountId: 'theo', displayName: 'Théo Lambert', avatar: null, roles: ['scenariste'] };

let workspace: ProjectWorkspaceResponse;
const setBarExtra = vi.fn();
const setWorkspace = vi.fn();
const reload = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({
    slug: 'lame-de-fond', workspace, setWorkspace, reload, setChapterId: vi.fn(), setBarExtra,
    chapter: workspace.chapters[0], chapterPages: workspace.pages,
  }),
}));

import * as api from '../lib/api';
import Atelier from '../components/studio/Atelier';

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const correction = (o: Partial<CorrectionDto> = {}): CorrectionDto => ({
  id: 'corr-1', pageId: 'p7', assetId: 'enc', type: 'dessin', anchor: { region: { x: 0.1, y: 0.4, w: 0.2, h: 0.2 } },
  caseRef: 'Case 2', description: 'La bulle déborde sur le décor.', status: 'a_corriger', authorId: 'theo',
  authorName: 'Théo Lambert', assigneeId: 'me', filedAgainstVersion: 5, resolvedInVersion: null, resolvedById: null,
  resolvedByName: null, verifiedAt: null, createdAt: '2026-12-12T10:00:00.000Z', ...o,
});

const payload = (items: CorrectionDto[] = [correction()], over: Partial<NonNullable<ReviewPayload['selected']>> = {}): ReviewPayload => ({
  pageId: 'p7', pageTitle: 'Planche 7', stage: 'encrage', project: { slug: 'lame-de-fond', title: 'Lame de fond' },
  members: [],
  files: [
    { assetId: 'enc', filename: 'p07-encrage.png', type: 'dessin', surface: 'dessin', currentVersion: 5, kind: 'encrage' },
    { assetId: 'nemu', filename: 'p07-nemu.png', type: 'dessin', surface: 'dessin', currentVersion: 4, kind: 'nemu' },
  ],
  selected: {
    assetId: 'enc', surface: 'dessin', fromVersion: 4, toVersion: 5, versions: [], fromHtml: null, toHtml: null,
    fromImageUrl: 'https://img/v4', toImageUrl: 'https://img/v5', ...over,
  },
  corrections: { items, total: items.length, page: 1, pageSize: 50, totalPages: 1 },
});

const version = (v: number, author = 'Maya Chen') => ({
  version: v, mediaId: `m${v}`, size: 1, note: null, authorId: 'me', authorName: author,
  createdAt: '2026-12-13T08:00:00.000Z', thumbnailUrl: null, active: v === 5,
});

beforeEach(() => {
  vi.clearAllMocks();
  searchParams = new URLSearchParams('ch=2');
  workspace = {
    title: 'Lame de fond',
    chapters: [{ id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 1, targetPages: 8, progressPct: 0 }],
    // Six planches before it: this one is « Planche 07 ».
    pages: [...['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => page({ id, position: i, stage: 'valide', openCorrectionCount: 0 })), page()],
    members: [MAYA, THEO],
    viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
  } as unknown as ProjectWorkspaceResponse;
  mocked.getReview.mockResolvedValue(payload());
  mocked.getEditorDocument.mockResolvedValue({
    asset: { id: 'scn', filename: 's.html', currentVersion: 4 }, documentId: 'doc-1', comments: [],
    cases: [
      { no: 1, description: 'Plan large sur le quai désert.', dialogue: '' },
      { no: 2, description: 'Gros plan sur les mains d’Aya.', dialogue: 'AYA (off) · « Il ne viendra pas. »' },
    ],
  });
  mocked.getPageDetail.mockResolvedValue({ comments: [] });
  mocked.getAssetVersions.mockImplementation((id: string) => Promise.resolve(id === 'enc' ? [version(5), version(4)] : [version(4, 'Sofiane B.')]));
});

const ready = () => screen.findByRole('button', { name: /Case 2 : La bulle déborde/ });

describe('Atelier — left: the planche’s cases', () => {
  it('lists the cases with their dialogue and highlights the case carrying an open correction with its first line', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    const left = screen.getByRole('complementary', { name: 'Scénario de la planche' });
    expect(within(left).getByText('Plan large sur le quai désert.')).toBeInTheDocument();
    expect(within(left).getByText('AYA (off) · « Il ne viendra pas. »')).toBeInTheDocument();
    const c2 = within(left).getByText('C.2').closest('button')!;
    expect(c2.className).toContain('has-correction');
    expect(within(c2).getByText('« La bulle déborde sur le décor. »').closest('.ep-atelier-case-corr')).toHaveTextContent('Théo « La bulle déborde sur le décor. »');
    expect(within(left).getByRole('link', { name: 'Éditer les cases de la planche' })).toHaveAttribute('href', '/projet/lame-de-fond/editeur/p7');
    expect(within(left).getByRole('link', { name: 'Ouvrir le scénario du chapitre' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=scenario&ch=2');
    // Both side panels are resizable (owner 2026-12-13).
    expect(within(left).getByRole('separator', { name: 'Redimensionner le panneau des cases' })).toHaveAttribute('aria-valuenow', '268');
    const right = screen.getByRole('complementary', { name: 'Corrections et versions' });
    expect(within(right).getByRole('separator', { name: 'Redimensionner le panneau des corrections' })).toHaveAttribute('aria-valuenow', '216');
  });

  it('puts « Planche 07 » and the displayed file in the Studio bar', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    await waitFor(() => expect(setBarExtra).toHaveBeenLastCalledWith(expect.anything()));
    const last = setBarExtra.mock.calls.at(-1)![0];
    const { getByText, getByRole } = render(<>{last}</>);
    expect(getByText('Planche 07')).toBeInTheDocument();
    expect(getByRole('button', { name: 'Fichier affiché : ENCRAGE, v5' })).toBeInTheDocument();
    // Owner 2026-12-17: a « Retour » back to the planches strip of the same chapter.
    expect(getByRole('link', { name: 'Retour aux planches' })).toHaveAttribute('href', '/projet/lame-de-fond?ch=2');
  });

  it('opens on the most advanced drawing (encrage over nemu) and pins the open corrections with their case number', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.getByRole('img', { name: 'Planche (v5)' })).toHaveAttribute('src', 'https://img/v5');
    expect(screen.getByRole('button', { name: 'Correction 2, À corriger' })).toBeInTheDocument();
  });
});

describe('Atelier — stage bar + « Passer la main »', () => {
  it('blocks Validé while corrections are open against the current version (CS-26) and says so', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.getByText('1 correction bloque la validation')).toBeInTheDocument();
    const valide = screen.getByRole('button', { name: 'Validé' });
    expect(valide).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(valide);
    expect(api.updatePageStage).not.toHaveBeenCalled();
  });

  it('a stage click moves the planche; Corrections → Propre keeps the CS-5 « every correction resolved » gate', async () => {
    mocked.updatePageStage.mockResolvedValue(page({ stage: 'nemu' }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'Nemu' }));
    expect(api.updatePageStage).toHaveBeenCalledWith('p7', 'nemu');
    expect(setWorkspace).toHaveBeenCalled();

    workspace = { ...workspace, pages: [...workspace.pages.slice(0, 6), page({ stage: 'corrections' })] };
    mocked.validateReview.mockRejectedValue({ message: 'Corrections non résolues', unresolved: 2 });
    render(<Atelier pageId="p7" />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Propre' }).length).toBe(2));
    await userEvent.click(screen.getAllByRole('button', { name: 'Propre' })[1]!);
    expect(api.validateReview).toHaveBeenCalledWith('p7');
    expect(await screen.findByRole('alert')).toHaveTextContent('2 corrections bloquent le passage.');
  });

  it('CS-20: leaving Scénario with an unversioned draft offers « Créer une version »; « Passer sans version » still moves', async () => {
    workspace = { ...workspace, pages: [...workspace.pages.slice(0, 6), page({ stage: 'scenario', scenarioUnsaved: true, openCorrectionCount: 0 })] };
    mocked.updatePageStage.mockResolvedValue(page({ stage: 'nemu' }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'Nemu' }));
    const offer = screen.getByRole('alertdialog', { name: 'Scénario non enregistré' });
    expect(within(offer).getByRole('link', { name: 'Créer une version' })).toHaveAttribute('href', '/projet/lame-de-fond/editeur/p7');
    expect(api.updatePageStage).not.toHaveBeenCalled();
    await userEvent.click(within(offer).getByRole('button', { name: 'Passer sans version' }));
    expect(api.updatePageStage).toHaveBeenCalledWith('p7', 'nemu');
  });

  it('« Passer la main » hands the planche to a member (with role and held count) through the page API', async () => {
    mocked.updatePage.mockResolvedValue(page({ assignees: [THEO] }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /Passer la main/ }));
    const dialog = screen.getByRole('dialog', { name: 'Passer la main, Pl. 07' });
    expect(within(dialog).getByRole('radio', { name: /Validée bloqué 1 correction/ })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Théo scénario 0/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Passer la main' }));
    expect(api.updatePage).toHaveBeenCalledWith('p7', { assigneeIds: ['theo'] });
    expect(api.updatePageStage).not.toHaveBeenCalled(); // « rester dessus »
  });
});

describe('Atelier — corrections (CS-5 / CS-24)', () => {
  it('the assignee resolves through the existing status route', async () => {
    mocked.updateCorrection.mockResolvedValue(correction({ status: 'corrige', resolvedById: 'me', resolvedByName: 'Maya Chen' }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'Résoudre' }));
    expect(api.updateCorrection).toHaveBeenCalledWith('corr-1', { status: 'corrige' });
    expect(await screen.findByText(/Résolu par Maya/)).toBeInTheDocument();
  });

  it('hides « Résoudre » and the assignee menu from a member who is neither author nor assignee', async () => {
    mocked.getReview.mockResolvedValue(payload([correction({ assigneeId: 'theo' })]));
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.queryByRole('button', { name: 'Résoudre' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Assignée à/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Supprimer la demande' })).toBeNull();
  });

  it('reassigns from « Assignée à … ▾ », and « Non assignée » unassigns', async () => {
    mocked.updateCorrection.mockResolvedValue(correction({ assigneeId: 'theo' }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /Assignée à Maya/ }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Assignée à' })).getByRole('menuitem', { name: 'Théo Lambert' }));
    expect(api.updateCorrection).toHaveBeenCalledWith('corr-1', { assigneeId: 'theo' });
  });

  it('CS-24: selects the correction named by ?correction=', async () => {
    searchParams = new URLSearchParams('ch=2&correction=corr-1');
    const { container } = render(<Atelier pageId="p7" />);
    await ready();
    await waitFor(() => expect(container.querySelector('[data-correction-id="corr-1"][data-selected="true"]')).not.toBeNull());
  });

  it('CS-24: the filer sees « en attente de vérification », « Vu » verifies without touching the status, « Rouvrir » reopens', async () => {
    const closed = correction({ authorId: 'me', authorName: 'Maya Chen', assigneeId: 'theo', status: 'corrige', resolvedById: 'theo', resolvedByName: 'Théo Lambert', resolvedInVersion: 6 });
    mocked.getReview.mockResolvedValue(payload([closed]));
    mocked.verifyCorrection.mockResolvedValue({ ...closed, verifiedAt: '2026-12-13T09:00:00.000Z' });
    mocked.updateCorrection.mockResolvedValue({ ...closed, status: 'a_corriger' });
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.getByText(/en attente de vérification/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Vu' }));
    expect(api.verifyCorrection).toHaveBeenCalledWith('corr-1');
    await waitFor(() => expect(screen.queryByText(/en attente de vérification/)).toBeNull());
    expect(api.updateCorrection).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Rouvrir' }));
    expect(api.updateCorrection).toHaveBeenCalledWith('corr-1', { status: 'a_corriger' });
  });

  it('CS-24: a refused verification surfaces on the card', async () => {
    const closed = correction({ authorId: 'me', status: 'corrige', resolvedById: 'theo', resolvedByName: 'Théo' });
    mocked.getReview.mockResolvedValue(payload([closed]));
    mocked.verifyCorrection.mockRejectedValue({ message: 'Vérification impossible' });
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'Vu' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vérification impossible');
  });

  // CS-19 — the fix was resolved in a version still waiting for a responsable: say so on the card.
  it('a correction resolved in a not-yet-integrated version says so', async () => {
    const pending = correction({ status: 'corrige', filedAgainstVersion: 5, resolvedInVersion: 6, resolvedById: 'theo', resolvedByName: 'Théo Lambert', addressed: false });
    mocked.getReview.mockResolvedValue(payload([pending, { ...pending, id: 'corr-2', description: 'Trame du ciel.', addressed: true }]));
    render(<Atelier pageId="p7" />);
    await ready();
    const lines = screen.getAllByText(/^Résolu par Théo/).map((el) => el.closest('.ep-atelier-resolved')!);
    expect(lines[0]).toHaveTextContent('pas encore intégrée');
    expect(lines[1]).not.toHaveTextContent('pas encore intégrée');
  });

  it('shows « Aucune demande » on an untouched planche', async () => {
    mocked.getReview.mockResolvedValue(payload([]));
    render(<Atelier pageId="p7" />);
    expect(await screen.findByText('Aucune demande')).toBeInTheDocument();
  });
});

// Redesign 1D: a thread under each correction (« Maya il y a 2 h · Je redécoupe la bulle en deux »), the
// « Répondre » action beside « Résoudre », and « Résolu par Maya · 1 réponse » once closed.
describe('Atelier — « Répondre » (Studio 1D)', () => {
  const REPLY = { id: 'r1', authorId: 'me', authorName: 'Maya Chen', authorAvatar: null, text: 'Je redécoupe la bulle en deux, ça tient.', createdAt: '2026-12-15T08:00:00.000Z' };

  it('draws the thread under the correction, oldest first', async () => {
    mocked.getReview.mockResolvedValue(payload([correction({ replies: [REPLY, { ...REPLY, id: 'r2', authorId: 'theo', authorName: 'Théo Lambert', text: 'Parfait.' }] })]));
    render(<Atelier pageId="p7" />);
    await ready();
    const items = within(screen.getByRole('list', { name: 'Réponses' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Je redécoupe la bulle en deux, ça tient.'), expect.stringContaining('Parfait.')]);
    expect(items[0]).toHaveTextContent('Maya');
  });

  it('« Répondre » opens a focused field; Enter sends through the API and the reply joins the thread', async () => {
    const user = userEvent.setup();
    mocked.replyToCorrection.mockResolvedValue({ ...REPLY, id: 'r9', text: 'On coupe après « désolé ».' });
    render(<Atelier pageId="p7" />);
    await ready();
    await user.click(screen.getByRole('button', { name: 'Répondre' }));
    const field = screen.getByRole('textbox', { name: 'Répondre à la correction' });
    expect(field).toHaveFocus();
    await user.type(field, 'On coupe après « désolé ».{Enter}');
    expect(api.replyToCorrection).toHaveBeenCalledWith('corr-1', { text: 'On coupe après « désolé ».' });
    expect(await within(screen.getByRole('list', { name: 'Réponses' })).findByText('On coupe après « désolé ».')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Répondre à la correction' })).toBeNull();
  });

  it('a refused reply keeps the text and says why', async () => {
    const user = userEvent.setup();
    mocked.replyToCorrection.mockRejectedValue({ message: 'La réponse ne peut pas être vide' });
    render(<Atelier pageId="p7" />);
    await ready();
    await user.click(screen.getByRole('button', { name: 'Répondre' }));
    await user.type(screen.getByRole('textbox', { name: 'Répondre à la correction' }), 'Oui{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('La réponse ne peut pas être vide');
    expect(screen.getByRole('textbox', { name: 'Répondre à la correction' })).toHaveValue('Oui');
  });

  it('any member replies, even one who can neither resolve nor reassign', async () => {
    mocked.getReview.mockResolvedValue(payload([correction({ assigneeId: 'theo' })]));
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.queryByRole('button', { name: 'Résoudre' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Répondre' })).toBeInTheDocument();
  });

  it('past the latest replies, « Voir les réponses précédentes » pages the older ones in front', async () => {
    const user = userEvent.setup();
    mocked.getReview.mockResolvedValue(payload([correction({ replies: [{ ...REPLY, id: 'r60', text: 'La dernière.' }], replyCount: 3 })]));
    mocked.listCorrectionReplies.mockResolvedValue({
      items: [{ ...REPLY, id: 'r1', text: 'La première.' }, { ...REPLY, id: 'r2', text: 'La deuxième.' }],
      nextCursor: null,
    });
    render(<Atelier pageId="p7" />);
    await ready();
    await user.click(screen.getByRole('button', { name: 'Voir les réponses précédentes' }));
    expect(api.listCorrectionReplies).toHaveBeenCalledWith('corr-1', 'r60');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Réponses' })).getAllByRole('listitem')).toHaveLength(3));
    expect(within(screen.getByRole('list', { name: 'Réponses' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      expect.stringContaining('La première.'),
      expect.stringContaining('La deuxième.'),
      expect.stringContaining('La dernière.'),
    ]);
    expect(screen.queryByRole('button', { name: 'Voir les réponses précédentes' })).toBeNull(); // all 3 shown
  });

  it('a resolved correction counts its replies', async () => {
    const closed = correction({ status: 'corrige', resolvedById: 'me', resolvedByName: 'Maya Chen', replies: [REPLY], replyCount: 4 });
    mocked.getReview.mockResolvedValue(payload([closed]));
    render(<Atelier pageId="p7" />);
    await ready();
    expect(screen.getByText(/^Résolu par Maya/).closest('.ep-atelier-resolved')).toHaveTextContent('4 réponses'); // the count, not the page
    expect(screen.queryByRole('button', { name: 'Répondre' })).toBeNull();
  });
});

describe('Atelier — « Nouvelle correction »', () => {
  it('requires a description', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: '＋ Corriger' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle correction' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ouvrir la correction' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Description requise');
    expect(api.createCorrection).not.toHaveBeenCalled();
  });

  it('files a correction on the case picked in the list, on the whole planche when no zone is drawn, with its assignee', async () => {
    mocked.createCorrection.mockResolvedValue(correction({ id: 'corr-2', caseRef: 'Case 1' }));
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByText('C.1').closest('button')!);
    await userEvent.click(screen.getByRole('button', { name: '＋ Corriger' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle correction' });
    expect(within(dialog).getByText('Case 1')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Décrivez ce qui doit changer'), 'Agrandir le plan');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Assignée à' }));
    await userEvent.click(screen.getByRole('option', { name: 'Théo Lambert' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ouvrir la correction' }));
    expect(api.createCorrection).toHaveBeenCalledWith('p7', {
      type: 'dessin',
      assetId: 'enc',
      anchor: { region: { x: 0, y: 0, w: 1, h: 1 } },
      description: 'Agrandir le plan',
      caseRef: 'Case 1',
      assigneeId: 'theo',
    });
  });

  it('a commentaire on a case is a scenario case comment; on the whole planche it is a planche comment — neither blocks', async () => {
    mocked.addCaseComment.mockResolvedValue({ id: 'cc', caseNo: 2, authorId: 'me', authorName: 'Maya Chen', text: 'Joli cadrage', createdAt: '2026-12-13T10:00:00.000Z', correction: null });
    mocked.addPageComment.mockResolvedValue({ id: 'pc', authorId: 'me', authorName: 'Maya Chen', authorAvatar: null, body: 'Trame du ciel ?', createdAt: '2026-12-13T10:00:00.000Z', editedAt: null });
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(screen.getByText('C.2').closest('button')!);
    await userEvent.click(screen.getByRole('button', { name: '＋ Corriger' }));
    let dialog = screen.getByRole('dialog', { name: 'Nouvelle correction' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Commentaire' }));
    await userEvent.type(within(dialog).getByLabelText('Décrivez ce qui doit changer'), 'Joli cadrage');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ajouter le commentaire' }));
    expect(api.addCaseComment).toHaveBeenCalledWith('p7', 2, { text: 'Joli cadrage' }, 'scn');
    expect(await screen.findByText('Joli cadrage')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '＋ Corriger' }));
    dialog = screen.getByRole('dialog', { name: 'Nouvelle correction' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'toute la planche' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Commentaire' }));
    await userEvent.type(within(dialog).getByLabelText('Décrivez ce qui doit changer'), 'Trame du ciel ?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ajouter le commentaire' }));
    expect(api.addPageComment).toHaveBeenCalledWith('p7', { body: 'Trame du ciel ?' });
    expect(api.createCorrection).not.toHaveBeenCalled();
  });
});

describe('Atelier — versions', () => {
  it('lists every drawing version; « Sélectionner » shows an older one read-only, with the way back', async () => {
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(await screen.findByRole('tab', { name: 'Versions 3' }));
    expect(screen.getByText('Nemu v4')).toBeInTheDocument();
    mocked.getReview.mockResolvedValue(payload([correction()], { fromVersion: 4, toVersion: 4, fromImageUrl: 'https://img/v4', toImageUrl: 'https://img/v4' }));
    const v4 = screen.getByText('Encrage v4').closest('li')!;
    await userEvent.click(within(v4).getByRole('button', { name: 'Sélectionner' }));
    expect(api.getReview).toHaveBeenLastCalledWith('p7', { file: 'enc', from: 4, to: 4 });
    expect((await screen.findByText('Lecture seule')).parentElement).toHaveTextContent('Lecture seule Encrage v4');
    expect(screen.queryByRole('application', { name: 'Tracer une zone de correction' })).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /^Corrections/ }));
    expect(screen.getByRole('button', { name: '＋ Corriger' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Revenir sur v5' }));
    expect(api.getReview).toHaveBeenLastCalledWith('p7', { file: 'enc' });
  });

  // CS-19 — a proposed drawing version is listed with its state, so nobody mistakes it for the current one.
  it('a proposed version says it waits for « Fusion »', async () => {
    mocked.getAssetVersions.mockImplementation((id: string) =>
      Promise.resolve(id === 'enc' ? [{ ...version(6, 'Yuki M.'), status: 'proposee' }, version(5), version(4)] : [version(4, 'Sofiane B.')]),
    );
    render(<Atelier pageId="p7" />);
    await ready();
    await userEvent.click(await screen.findByRole('tab', { name: 'Versions 4' }));
    const rows = screen.getAllByRole('listitem').filter((li) => li.classList.contains('ep-atelier-version'));
    expect(rows.find((li) => li.textContent?.includes('Encrage v6'))).toHaveTextContent('en attente de fusion');
    expect(rows.find((li) => li.textContent?.includes('Encrage v5'))).not.toHaveTextContent('en attente de fusion');
  });
});

// Owner 2026-12-17: « Ouvrir le scénario du chapitre » read faded next to « Éditer les cases de la planche ».
// Both footer buttons carry ink text; only the white fill tells the main one apart.
describe('Atelier left footer buttons', () => {
  it('draws the secondary button in ink, not the muted grey', () => {
    const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../components/studio/atelier.css'), 'utf8') as string;
    const base = css.match(/\.ep-atelier-left-btn \{[^}]*\}/)?.[0] ?? '';
    expect(base).toContain('color: var(--ink)');
    expect(base).not.toContain('var(--muted)');
  });
});

// Owner 2026-12-17: « Cases / Scénario » is a tab selector splitting the panel head in two equal halves.
describe('Atelier left panel tabs', () => {
  const css = () => require('node:fs').readFileSync(require('node:path').join(__dirname, '../components/studio/atelier.css'), 'utf8') as string;
  it('splits the strip in two equal halves, edge to edge', () => {
    const strip = css().match(/\.ep-atelier-seg-tabs \{[^}]*\}/)?.[0] ?? '';
    const tab = css().match(/\.ep-atelier-seg-tabs button \{[^}]*\}/)?.[0] ?? '';
    expect(strip).toMatch(/padding: 0/);
    expect(tab).toContain('flex: 1 1 0');
  });
  it('marks the selected tab with the 2px ink rule', () => {
    const sel = css().match(/\.ep-atelier-seg-tabs button\[aria-selected='true'\] \{[^}]*\}/)?.[0] ?? '';
    expect(sel).toContain('border-bottom-color: var(--ink)');
  });
});

