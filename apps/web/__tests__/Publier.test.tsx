// Studio 5F « Publier » — the « Avant de publier » checklist derived from the workspace, the publish
// gate (blocking points; « version de lecture » lifts only the non-validated-planches one; leadership
// only), « Enregistrer le brouillon », and the « Exporter » menu (CS-9: each entry queues its export).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse, WorkspaceChapter, WorkspacePage } from '@encre-et-plume/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../lib/api', () => ({ publishChapter: vi.fn(), unpublishChapter: vi.fn(), updateChapter: vi.fn(), updateProjectInfo: vi.fn(), createProjectExport: vi.fn() }));
vi.mock('../lib/projectJobs', () => ({ runProjectJob: vi.fn(), downloadFile: vi.fn() }));

const encrage = (n: number) =>
  ({ assetId: `a${n}`, type: 'dessin', kind: 'encrage', filename: `p${n}.png`, version: 1 }) as WorkspacePage['linkedFiles'][number];
const page = (o: Partial<WorkspacePage>): WorkspacePage => ({
  id: 'p', chapterId: 'c2', title: 'Planche', stage: 'valide', kind: 'simple', position: 0, fileTags: [],
  linkedFileIds: [], linkedFiles: [encrage(1)], dueDate: null, labels: [], assignees: [], checklistDone: 0,
  checklistTotal: 0, commentCount: 0, openCorrectionCount: 0, openCorrectionTypes: [], createdById: 'me',
  handoff: null, scenarioUnsaved: false, ...o,
});

let workspace: ProjectWorkspaceResponse;
let chapterPages: WorkspacePage[];
const reload = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({ slug: 'lame-de-fond', workspace, reload, chapter: workspace.chapters[1], chapterPages }),
}));

import * as api from '../lib/api';
import * as jobs from '../lib/projectJobs';
import Publier from '../components/studio/Publier';

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const READY: Partial<WorkspaceChapter> = { coverImage: 'https://cdn.test/c.webp', resume: 'r'.repeat(130) };

function makeWorkspace(ch2: Partial<WorkspaceChapter> = {}, canManage = true): ProjectWorkspaceResponse {
  return {
    title: 'Lame de fond',
    workSlug: 'lame-de-fond',
    chapters: [
      { id: 'c1', number: 1, title: 'Le port', status: 'published', publishAt: '2026-03-14T10:00:00.000Z', plancheCount: 0, readerPageCount: 24, targetPages: 24, progressPct: 100 },
      { id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 2, targetPages: 18, progressPct: 0, warnings: ['Noyade'], allowComments: true, ...ch2 },
    ],
    pages: [],
    members: [],
    credits: [
      { accountId: 'me', displayName: 'Maya', avatar: null, roles: [], role: 'scenariste' },
      { accountId: 'theo', displayName: 'Théo', avatar: null, roles: [], role: 'dessinateur' },
    ],
    warnings: ['Violence'],
    audienceRating: '16+',
    favoriteCount: 1240,
    viewer: { isMember: true, isOwner: canManage, canWrite: true, canManage },
  } as unknown as ProjectWorkspaceResponse;
}

const check = (key: string) => document.querySelector(`[data-check="${key}"]`) as HTMLElement;
const publishBtn = () => screen.getByRole('button', { name: 'Publier le chapitre' });

beforeEach(() => {
  vi.clearAllMocks();
  workspace = makeWorkspace(READY);
  chapterPages = [page({ id: 'b1', position: 0 }), page({ id: 'b2', position: 1, linkedFiles: [encrage(2)] })];
});

describe('Publier — CS-9 rythme', () => {
  const ahead = (ws: ProjectWorkspaceResponse, rhythm: string | null) => {
    ws.chapters[0] = { ...ws.chapters[0]!, status: 'scheduled', publishAt: '2099-01-05T10:00:00.000Z' };
    (ws as unknown as { rhythm: string | null }).rhythm = rhythm;
    return ws;
  };

  it('prefills « Quand » with the slot after the latest release at the announced rhythm', () => {
    workspace = ahead(makeWorkspace(READY), 'Un chapitre par semaine');
    render(<Publier />);
    expect((screen.getByLabelText('Quand') as HTMLInputElement).value).toMatch(/^2099-01-12T/);
  });

  it('saves a changed rhythm on the project and moves the date', async () => {
    workspace = ahead(makeWorkspace(READY), null);
    mocked.updateProjectInfo!.mockResolvedValue({});
    const user = userEvent.setup();
    render(<Publier />);
    await user.click(screen.getByRole('combobox', { name: 'Rythme' }));
    await user.click(await screen.findByRole('option', { name: 'Un chapitre toutes les deux semaines' }));
    await waitFor(() => expect(mocked.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { rhythm: 'Un chapitre toutes les deux semaines' }));
    await waitFor(() => expect((screen.getByLabelText('Quand') as HTMLInputElement).value).toMatch(/^2099-01-19T/));
  });
});

describe('Publier — CS-9 autres chapitres', () => {
  const withThird = (ws: ProjectWorkspaceResponse, rhythm: string | null) => {
    ws.chapters.push({ id: 'c3', number: 3, title: 'Le large', status: 'draft', plancheCount: 1, targetPages: 18, progressPct: 0 } as WorkspaceChapter);
    ws.chapters[0] = { ...ws.chapters[0]!, status: 'scheduled', publishAt: '2099-01-05T10:00:00.000Z' };
    (ws as unknown as { rhythm: string | null }).rhythm = rhythm;
    return ws;
  };

  it('lists the other chapters; « Programmer » without a rhythm asks for one and publishes nothing', async () => {
    workspace = withThird(makeWorkspace(READY), null);
    const user = userEvent.setup();
    render(<Publier />);
    const list = screen.getByRole('region', { name: 'Autres chapitres' });
    await user.click(within(list).getAllByRole('button', { name: 'Programmer' })[0]!);
    expect(await screen.findByText(/Choisissez un rythme/)).toBeInTheDocument();
    expect(mocked.publishChapter).not.toHaveBeenCalled();
  });

  it('« Programmer » sends the rhythm slot and the cadence; « Publier maintenant » sends no date', async () => {
    workspace = withThird(makeWorkspace(READY), 'Un chapitre par semaine');
    mocked.publishChapter!.mockResolvedValue({ status: 'scheduled', publishAt: '2099-01-12T10:00:00.000Z', planches: 1 });
    const user = userEvent.setup();
    render(<Publier />);
    const list = screen.getByRole('region', { name: 'Autres chapitres' });
    await user.click(within(list).getAllByRole('button', { name: 'Programmer' })[1]!);
    await waitFor(() => expect(mocked.publishChapter).toHaveBeenCalledWith('c3', expect.objectContaining({ cadence: 'Un chapitre par semaine', publishAt: expect.stringMatching(/^2099-01-1[12]/) })));
    await user.click(within(list).getAllByRole('button', { name: 'Publier maintenant' })[1]!);
    const last = mocked.publishChapter!.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(last['publishAt']).toBeUndefined();
  });
});

describe('Publier — checklist', () => {
  it('draws the head, every row, and an enabled « Publier le chapitre » when nothing blocks', () => {
    render(<Publier />);
    expect(screen.getByText('Publier').closest('.ep-eyebrow')).toHaveTextContent('Publier Chapitre 2');
    expect(screen.getByRole('heading', { name: 'Mettre en ligne' })).toBeInTheDocument();
    expect(screen.getByText('Aucun point bloquant')).toBeInTheDocument();
    expect(check('planches')).toHaveTextContent('2 planches validées');
    expect(check('planches')).toHaveTextContent('2 sur 2');
    expect(check('avertissements')).toHaveTextContent('2 avertissements âge 16+');
    expect(check('credits')).toHaveTextContent('2 crédités scénario, dessin');
    expect(check('fichiers')).toHaveTextContent('2 planches en B5');
    expect(publishBtn()).toBeEnabled();
  });

  it('names what blocks: planches not validated, corrections, cover, résumé, files', () => {
    workspace = makeWorkspace({ coverImage: null, resume: 'Court.' });
    chapterPages = [
      page({ id: 'b1', position: 0 }),
      page({ id: 'b2', position: 1, stage: 'encrage', openCorrectionCount: 3, linkedFiles: [] }),
    ];
    render(<Publier />);
    expect(screen.getByText('5 points bloquants')).toBeInTheDocument();
    expect(check('planches')).toHaveTextContent('1 sur 2 P.02');
    expect(check('corrections')).toHaveTextContent('3 sur la planche 02');
    expect(within(check('corrections')).getByRole('link', { name: 'Ouvrir' })).toHaveAttribute('href', '/projet/lame-de-fond/revision/b2');
    expect(check('couverture')).toHaveTextContent('Manquante');
    expect(within(check('couverture')).getByRole('link', { name: 'Importer' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=infos&view=chapitre&ch=2');
    expect(check('resume')).toHaveTextContent('6 caractères sur 120 minimum');
    expect(check('fichiers')).toHaveTextContent('1 sans image publiable P.02');
    for (const k of ['planches', 'corrections', 'couverture', 'resume', 'fichiers']) expect(check(k)).toHaveAttribute('data-blocking', 'true');
    expect(publishBtn()).toBeDisabled();
  });

  it('CS-11: a member still to accept the rights & licence blocks, linked to the section; « version de lecture » never lifts it', async () => {
    workspace = { ...makeWorkspace(READY), rightsPending: 1 };
    chapterPages = [page({ id: 'b1', stage: 'encrage' })];
    render(<Publier />);
    expect(check('droits')).toHaveTextContent('Droits & licence acceptés');
    expect(check('droits')).toHaveTextContent('1 acceptation en attente');
    expect(check('droits')).toHaveAttribute('data-blocking', 'true');
    expect(within(check('droits')).getByRole('link', { name: 'Voir' })).toHaveAttribute('href', '/projet/lame-de-fond/groupe#droits');
    await userEvent.click(screen.getByText('Marquer comme version de lecture'));
    expect(publishBtn()).toBeDisabled();
  });

  it('CS-11: once everyone accepted, the rights row is in order', () => {
    const member = (accountId: string) => ({ accountId, displayName: accountId, avatar: null, roles: [], role: 'scenariste' });
    workspace = { ...makeWorkspace(READY), rightsPending: 0, members: [member('a'), member('b')] };
    render(<Publier />);
    expect(check('droits')).toHaveTextContent('Accord complet');
    expect(check('droits')).toHaveAttribute('data-blocking', 'false');
    expect(publishBtn()).toBeEnabled();
  });

  it('« Marquer comme version de lecture » lifts ONLY the non-validated-planches blocker', async () => {
    chapterPages = [page({ id: 'b1', stage: 'encrage' })];
    render(<Publier />);
    expect(publishBtn()).toBeDisabled();
    await userEvent.click(screen.getByText('Marquer comme version de lecture'));
    expect(publishBtn()).toBeEnabled();
  });

  it('an open correction is never lifted by « version de lecture »', async () => {
    chapterPages = [page({ id: 'b1', stage: 'encrage', openCorrectionCount: 1 })];
    render(<Publier />);
    await userEvent.click(screen.getByText('Marquer comme version de lecture'));
    expect(publishBtn()).toBeDisabled();
  });
});

describe('Publier — mise en ligne', () => {
  it('publishes now with the options and the follower notice, then reloads the workspace', async () => {
    mocked.publishChapter.mockResolvedValue({ status: 'published', publishAt: new Date().toISOString(), planches: 2 });
    render(<Publier />);
    expect(screen.getByText('Les 1 240 personnes qui suivent l’œuvre')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Autoriser le téléchargement hors-ligne'));
    await userEvent.click(publishBtn());
    expect(mocked.publishChapter).toHaveBeenCalledWith('c2', {
      premium: false,
      allowComments: true,
      allowOffline: true,
      readingVersion: false,
      notifyFollowers: true,
    });
    expect(await screen.findByText('Le chapitre est en ligne.')).toBeInTheDocument();
    expect(reload).toHaveBeenCalled();
  });

  // PUB-1 × MR-1: premium gating is live; the hint states the real rule, not a « coming soon ».
  it('the access hint tells who reads a supporters-only chapter', async () => {
    render(<Publier />);
    expect(screen.getByText('Gratuit pour tout le lectorat.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Accès' }));
    await userEvent.click(screen.getByRole('option', { name: 'Soutiens seulement' }));
    expect(screen.getByText('Réservé aux personnes qui soutiennent l’œuvre : pour le reste du lectorat, le chapitre reste verrouillé.')).toBeInTheDocument();
    expect(screen.getByText(/reste dans l’historique du lectorat\./)).toBeInTheDocument();
    expect(screen.queryByText(/arrive avec les abonnements/)).not.toBeInTheDocument();
  });

  it('shows the server’s refusal (the checklist is re-run there)', async () => {
    mocked.publishChapter.mockRejectedValue({ statusCode: 409, message: 'Ce chapitre ne peut pas encore être publié.' });
    render(<Publier />);
    await userEvent.click(publishBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce chapitre ne peut pas encore être publié.');
  });

  it('« Enregistrer le brouillon » saves the options without publishing', async () => {
    mocked.updateChapter.mockResolvedValue({});
    render(<Publier />);
    await userEvent.click(screen.getByText('Autoriser les commentaires'));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }));
    await waitFor(() =>
      expect(mocked.updateChapter).toHaveBeenCalledWith('c2', { premium: false, allowComments: false, allowOffline: false, readingVersion: false }),
    );
    expect(mocked.publishChapter).not.toHaveBeenCalled();
    expect(await screen.findByText('Brouillon enregistré.')).toBeInTheDocument();
  });

  it('is read-only for a member outside the leadership', () => {
    workspace = makeWorkspace(READY, false);
    render(<Publier />);
    expect(publishBtn()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Enregistrer le brouillon' })).toBeDisabled();
    expect(screen.getByText('Seule la direction du groupe peut publier un chapitre.')).toBeInTheDocument();
  });

  it('an online chapter shows its date and cannot be published again; the reader preview opens', () => {
    workspace = makeWorkspace({ ...READY, status: 'published', publishAt: '2026-03-14T10:00:00.000Z' });
    render(<Publier />);
    expect(screen.getByText(/En ligne depuis le 14 mars/)).toBeInTheDocument();
    expect(publishBtn()).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Aperçu lecteur' })).toHaveAttribute('href', '/lecteur/lame-de-fond?chapitre=2');
  });
});

describe('Publier — aside', () => {
  it('« Ce que verra le lectorat » and « Dernière publication » come from the workspace', () => {
    render(<Publier />);
    const aside = screen.getByRole('complementary', { name: 'Aperçu de la publication' });
    expect(within(aside).getByRole('heading', { name: 'Ce que verra le lectorat' })).toBeInTheDocument();
    const line = (text: string) => within(aside).getByText(text).closest('.ep-parts');
    expect(line('La rencontre')).toHaveTextContent(/^Ch\. 2 La rencontre$/);
    expect(line('Lame de fond')).toHaveTextContent(/^Lame de fond 2 planches$/);
    expect(line('16+')).toHaveTextContent(/^16\+ violence, noyade$/);
    expect(line('Le port')).toHaveTextContent(/^Ch\. 1 Le port$/);
    expect(line('14 mars')).toHaveTextContent(/^14 mars 24 planches$/);
    expect(within(screen.getByRole('complementary', { name: 'Aperçu de la publication' })).getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '290');
  });

  it('« Exporter ▾ » lists the seven exports of the redesign, none disabled, no « bientôt »', async () => {
    render(<Publier />);
    await userEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    const menu = screen.getByRole('menu', { name: 'Exporter' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.firstChild?.textContent)).toEqual([
      'PDF planches', 'Images PNG', 'Scénario', 'Scénario découpé en cases', 'PDF prêt-presse', 'Dossier éditeur', 'Sources complètes',
    ]);
    for (const it of items) expect(it).not.toHaveAttribute('aria-disabled');
    expect(menu).not.toHaveTextContent(/bientôt/);
    expect(within(menu).getByText('2 p.').closest('.ep-parts')).toHaveTextContent(/^2 p\. B5$/);
  });

  it('CS-9 · an export is queued for the current chapter, then downloaded once ready', async () => {
    const pending = { id: 'j1', format: 'chapter-pdf', status: 'pending', url: null, projectSlug: null, error: null, createdAt: '' } as const;
    mocked.createProjectExport!.mockResolvedValue(pending);
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', url: 'https://s3/planches.pdf' }));
    render(<Publier />);
    await userEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /PDF planches/ }));
    await waitFor(() => expect(jobs.downloadFile).toHaveBeenCalledWith('https://s3/planches.pdf'));
    expect(mocked.createProjectExport).toHaveBeenCalledWith('lame-de-fond', { format: 'chapter-pdf', chapterId: 'c2' });
  });

  it('CS-9 · a tome export carries no chapter; a refusal is shown in the menu', async () => {
    vi.mocked(jobs.runProjectJob).mockRejectedValue({ statusCode: 409, message: 'L’export prêt-presse demande toutes les planches validées.', error: 'Conflict' });
    render(<Publier />);
    await userEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /PDF prêt-presse/ }));
    const menu = screen.getByRole('menu', { name: 'Exporter' });
    expect(await within(menu).findByRole('alert')).toHaveTextContent('L’export prêt-presse demande toutes les planches validées.');
    await vi.mocked(jobs.runProjectJob).mock.calls[0]![0]().catch(() => undefined);
    expect(mocked.createProjectExport).toHaveBeenCalledWith('lame-de-fond', { format: 'tome-print' });
    expect(jobs.downloadFile).not.toHaveBeenCalled();
  });
});

describe('Publier — PUB-1 « Dépublier »', () => {
  const online = (hoursAgo: number) => makeWorkspace({ ...READY, status: 'published', publishAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });

  it('an online chapter (past its first 24 h) is unpublished in two steps, then the workspace reloads', async () => {
    workspace = online(48);
    mocked.unpublishChapter!.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<Publier />);
    await user.click(screen.getByRole('button', { name: 'Dépublier le chapitre' }));
    expect(mocked.unpublishChapter).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirmer : dépublier' }));
    await waitFor(() => expect(mocked.unpublishChapter).toHaveBeenCalledWith('c2'));
    expect(reload).toHaveBeenCalled();
    expect(await screen.findByText('Le chapitre est retiré : il repasse en brouillon.')).toBeInTheDocument();
  });

  it('the lock counts from the real go-live (a release held for rights went out later than announced)', () => {
    workspace = makeWorkspace({ ...READY, status: 'published', publishAt: new Date(Date.now() - 72 * 3_600_000).toISOString(), onlineAt: new Date(Date.now() - 3_600_000).toISOString() });
    render(<Publier />);
    expect(screen.getByRole('button', { name: 'Dépublier le chapitre' })).toBeDisabled();
  });

  it('is locked for the first 24 hours, and absent for a draft or a member outside the leadership', () => {
    workspace = online(2);
    const { unmount } = render(<Publier />);
    expect(screen.getByRole('button', { name: 'Dépublier le chapitre' })).toBeDisabled();
    unmount();
    workspace = makeWorkspace(READY);
    const r2 = render(<Publier />);
    expect(screen.queryByRole('button', { name: 'Dépublier le chapitre' })).toBeNull();
    r2.unmount();
    workspace = makeWorkspace({ ...READY, status: 'published', publishAt: '2026-01-01T10:00:00.000Z' }, false);
    render(<Publier />);
    expect(screen.queryByRole('button', { name: 'Dépublier le chapitre' })).toBeNull();
  });

  it('a scheduled release is cancelled the same way', async () => {
    workspace = makeWorkspace({ ...READY, status: 'scheduled', publishAt: '2099-02-01T10:00:00.000Z' });
    mocked.unpublishChapter!.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<Publier />);
    await user.click(screen.getByRole('button', { name: 'Annuler la sortie' }));
    await user.click(screen.getByRole('button', { name: 'Confirmer : annuler la sortie' }));
    await waitFor(() => expect(mocked.unpublishChapter).toHaveBeenCalledWith('c2'));
  });
});
