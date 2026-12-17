import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, MyProjectItem, MyProjectsQuery, MyProjectsResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getMyProjects: vi.fn(),
    archiveProject: vi.fn(),
    restoreProject: vi.fn(),
    updateProjectInfo: vi.fn(),
    updateCollection: vi.fn(),
    deleteCollection: vi.fn(),
    createProjectExport: vi.fn(),
    duplicateProject: vi.fn(),
    importProject: vi.fn(),
  };
});
vi.mock('../lib/projectJobs', () => ({ runProjectJob: vi.fn(), downloadFile: vi.fn() }));
vi.mock('../lib/assetUpload', () => ({ uploadAssetFile: vi.fn(), validateAssetFile: vi.fn(() => null) }));

const push = vi.fn();
const replace = vi.fn();
let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  useRouter: () => ({ replace, push, prefetch: vi.fn() }),
  usePathname: () => '/projets',
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import * as api from '../lib/api';
import * as jobs from '../lib/projectJobs';
import * as upload from '../lib/assetUpload';
import ProjetsClient from '../components/projets/ProjetsClient';

const account: AccountSummary = {
  id: 'u1',
  displayName: 'Camille R.',
  email: 'c@example.com',
  role: 'utilisateur',
  verified: false,
  slug: 'camille-roux',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

// « Lame de fond » from the redesign: 30 / 62, 3 chez toi, Ch. 1 en ligne, working on Ch. 2.
const project = (over: Partial<MyProjectItem> = {}): MyProjectItem => ({
  id: 'p1',
  title: 'Lame de fond',
  meta: 'Manga · Seinen · en cours',
  cover: null,
  slug: 'lame-de-fond',
  type: 'Manga',
  status: 'en cours',
  kind: 'project',
  illustrationCount: null,
  pageCount: 62,
  validatedCount: 30,
  heldByMe: 3,
  memberCount: 4,
  currentChapter: { number: 2, title: 'La rencontre' },
  publishedChapter: 1,
  readyToPublish: false,
  online: true,
  archivedAt: null,
  canManage: true,
  canWrite: true,
  ...over,
});

const collection = (over: Partial<MyProjectItem> = {}): MyProjectItem =>
  project({
    id: 'c1',
    title: 'Carnet du port',
    slug: 'carnet-du-port',
    type: 'Illustration(s)',
    status: null,
    kind: 'collection',
    illustrationCount: 24,
    pageCount: 24,
    validatedCount: 24,
    heldByMe: 0,
    memberCount: 1,
    currentChapter: null,
    publishedChapter: null,
    online: true,
    canManage: false,
    canWrite: true,
    ...over,
  });

const response = (items: MyProjectItem[], over: Partial<MyProjectsResponse> = {}): MyProjectsResponse => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  ...over,
});

const getMine = () => api.getMyProjects as ReturnType<typeof vi.fn>;

/** Active list + « Archivés » list — the component asks for each separately. */
function serve(active: MyProjectsResponse, archived: MyProjectsResponse = response([]), deleted: MyProjectsResponse = response([])) {
  getMine().mockImplementation((p: MyProjectsQuery) => Promise.resolve(p.deleted ? deleted : p.archived ? archived : active));
}

function renderClient(acc: AccountSummary | null = account) {
  return render(
    <SessionContext.Provider value={{ account: acc, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <ProjetsClient />
    </SessionContext.Provider>,
  );
}

const rowOf = (title: string) => screen.getByText(title).closest('li')!;

async function openMenu(title: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: `Actions pour ${title}` }));
  return { user, menu: screen.getByRole('menu', { name: `Actions pour ${title}` }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  search = new URLSearchParams();
});

describe('ProjetsClient (Studio 3A « Ce que tu produis »)', () => {
  it('renders the eyebrow, the title, Importer, the sort control and the five column heads', async () => {
    serve(response([project()]));
    renderClient();
    expect(screen.getByText('mes projets').closest('.ep-eyebrow')).toHaveTextContent('Studio mes projets');
    expect(screen.getByRole('heading', { level: 1, name: 'Ce que tu produis' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Importer' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Trier les projets' })).toHaveTextContent('Trier : activité');
    await screen.findByText('Lame de fond');
    for (const head of ['Projet', 'À faire', 'Avancement', 'Publication', 'Action']) {
      expect(screen.getAllByText(head).length).toBeGreaterThanOrEqual(1);
    }
    // Studio list = projects + collections (no standalone illustrations).
    expect(getMine()).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all', type: 'studio', sort: 'activite' }));
    expect(getMine()).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all', archived: true }));
  });

  it('a project row: meta, « N chez toi », validées / total with a bar, publication, dark Ouvrir', async () => {
    serve(response([project()]));
    renderClient();
    await screen.findByText('Lame de fond');
    const row = rowOf('Lame de fond');
    expect(within(row).getByText('La rencontre').parentElement).toHaveTextContent('Ch. 2 La rencontre 4 membres');
    expect(within(row).getByText('3 chez toi')).toBeInTheDocument();
    expect(within(row).getByText('30 / 62')).toBeInTheDocument();
    expect(within(row).getByTestId('progress-fill')).toHaveStyle({ width: `${(30 / 62) * 100}%` });
    expect(within(row).getByText('Ch. 1 en ligne')).toBeInTheDocument();
    const open = within(row).getByRole('link', { name: 'Ouvrir Lame de fond' });
    expect(open).toHaveAttribute('href', '/projet/lame-de-fond');
    expect(open).toHaveClass('ep-btn-compact--dark');
  });

  it('nothing held → «–»; every card validated → « Prêt à publier » with a dark Ouvrir', async () => {
    serve(
      response([
        project({
          id: 'p2',
          title: 'Les Jours blancs',
          slug: 'les-jours-blancs',
          heldByMe: 0,
          pageCount: 88,
          validatedCount: 88,
          memberCount: 2,
          currentChapter: { number: 5, title: 'Fin' },
          readyToPublish: true,
        }),
      ]),
    );
    renderClient();
    await screen.findByText('Les Jours blancs');
    const row = rowOf('Les Jours blancs');
    expect(within(row).getByText('Fin').parentElement).toHaveTextContent('Ch. 5 Fin 2 membres');
    expect(within(row).getByText('–')).toBeInTheDocument();
    expect(within(row).getByText('Prêt à publier')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Ouvrir Les Jours blancs' })).toHaveClass('ep-btn-compact--dark');
  });

  it('a collection row: « Collection » + « N illustrations », En ligne, outline Ouvrir to its manage view', async () => {
    serve(response([collection()]));
    renderClient();
    await screen.findByText('Carnet du port');
    const row = rowOf('Carnet du port');
    expect(within(row).getByText('24 illustrations').parentElement).toHaveTextContent('Collection 24 illustrations');
    expect(within(row).getByText('24 / 24')).toBeInTheDocument();
    expect(within(row).getByText('En ligne')).toBeInTheDocument();
    const open = within(row).getByRole('link', { name: 'Ouvrir Carnet du port' });
    expect(open).toHaveAttribute('href', '/collection/c1/gerer');
    expect(open).toHaveClass('ep-btn-compact--secondary');
  });

  it('a published row lists its counters with accessible names; an unpublished one lists none', async () => {
    serve(
      response([
        project({ stats: { views: 1240, likes: 85, favorites: 12, rating: 4.5, reviews: 12 } }),
        collection({ stats: { views: 1, likes: 1, favorites: 1, rating: null, reviews: 0 } }),
        project({ id: 'p2', title: 'Brouillon', slug: 'brouillon', publishedChapter: null, online: false, stats: { views: 0, likes: 0, favorites: 0, rating: null, reviews: 0 } }),
      ]),
    );
    renderClient();
    await screen.findByText('Lame de fond');
    const row = rowOf('Lame de fond');
    expect(within(row).getByLabelText('1 240 vues')).toBeInTheDocument();
    expect(within(row).getByLabelText('85 j\u2019aime')).toBeInTheDocument();
    expect(within(row).getByLabelText('12 favoris')).toBeInTheDocument();
    expect(within(row).getByLabelText('Note moyenne 4,5 sur 5')).toBeInTheDocument();
    expect(within(row).getByLabelText('12 avis')).toBeInTheDocument();
    const col = rowOf('Carnet du port');
    expect(within(col).getByLabelText('1 vue')).toBeInTheDocument();
    expect(within(col).getByLabelText('1 favori')).toBeInTheDocument();
    expect(within(col).getByLabelText('1 j\u2019aime')).toBeInTheDocument();
    expect(within(col).getByLabelText('0 avis')).toBeInTheDocument();
    expect(within(col).getByLabelText('Note moyenne 0 sur 5')).toBeInTheDocument();
    expect(within(rowOf('Brouillon')).queryByLabelText(/vue|favori/)).toBeNull();
  });

  it('a project that never went online reads « Jamais publié »', async () => {
    serve(response([project({ publishedChapter: null, online: false })]));
    renderClient();
    await screen.findByText('Lame de fond');
    expect(within(rowOf('Lame de fond')).getByText('Jamais publié')).toBeInTheDocument();
  });

  it('the ⋯ menu lists the drawn actions, wired to the project routes', async () => {
    serve(response([project()]));
    renderClient();
    await screen.findByText('Lame de fond');
    const { menu } = await openMenu('Lame de fond');
    expect(within(menu).getByText('Lame de fond').parentElement).toHaveTextContent('⋯ Lame de fond');
    expect(within(menu).getByRole('menuitem', { name: 'Ouvrir le projet' })).toHaveAttribute('href', '/projet/lame-de-fond');
    expect(within(menu).getByRole('menuitem', { name: /Tout le tome/ })).toHaveAttribute('href', '/projet/lame-de-fond/arrangement');
    expect(within(menu).getByText('62 planches')).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Membres & rôles/ })).toHaveAttribute('href', '/projet/lame-de-fond?tab=groupe');
    expect(within(menu).getByRole('menuitem', { name: 'Publier un chapitre' })).toHaveAttribute('href', '/projet/lame-de-fond/publier');
    expect(within(menu).getByRole('menuitem', { name: 'Renommer' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Archiver' })).toBeInTheDocument();
    // CS-12: Dupliquer and Exporter le projet sit with Renommer, as drawn.
    expect(within(menu).getByRole('menuitem', { name: 'Dupliquer' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Exporter le projet' })).toBeInTheDocument();
    // « Retirer de la vitrine » and the row's « Supprimer » are outside this package (reported).
    for (const absent of ['Retirer de la vitrine', 'Supprimer']) {
      expect(within(menu).queryByRole('menuitem', { name: absent })).not.toBeInTheDocument();
    }
  });

  it('CS-12 « Exporter le projet » downloads the project archive once the worker built it', async () => {
    serve(response([project()]));
    (api.createProjectExport as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'j1', status: 'pending' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', url: 'https://s3/sources.zip' }));
    renderClient();
    await screen.findByText('Lame de fond');
    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Exporter le projet' }));
    expect(api.createProjectExport).toHaveBeenCalledWith('lame-de-fond', { format: 'project-archive' });
    await waitFor(() => expect(jobs.downloadFile).toHaveBeenCalledWith('https://s3/sources.zip'));
  });

  it('CS-12 « Dupliquer » queues a private copy (a solo draft), then lists it', async () => {
    serve(response([project()]));
    (api.duplicateProject as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'j2', status: 'pending' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', projectSlug: 'lame-de-fond-copie' }));
    renderClient();
    await screen.findByText('Lame de fond');
    const before = getMine().mock.calls.length;
    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Dupliquer' }));
    expect(api.duplicateProject).toHaveBeenCalledWith('lame-de-fond');
    expect(await screen.findByRole('status')).toHaveTextContent('La copie est prête.');
    expect(screen.getByRole('status')).not.toHaveTextContent('scénario partagé');
    expect(screen.getByRole('link', { name: 'Ouvrir la copie' })).toHaveAttribute('href', '/projet/lame-de-fond-copie');
    await waitFor(() => expect(getMine().mock.calls.length).toBeGreaterThan(before)); // the list reloads
  });

  it('« Dupliquer » says when the shared scenario was not copied (it holds someone else’s writing)', async () => {
    serve(response([project()]));
    (api.duplicateProject as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'j2', status: 'pending' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', projectSlug: 'lame-de-fond-copie', note: 'Le scénario partagé n’est pas copié.' }));
    renderClient();
    await screen.findByText('Lame de fond');
    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Dupliquer' }));
    expect(await screen.findByRole('status')).toHaveTextContent('La copie est prête. Le scénario partagé n’est pas copié.');
  });

  it('any member is offered « Dupliquer » (the copy holds only their own files), not only the leadership', async () => {
    serve(response([project({ canManage: false, canWrite: false })]));
    renderClient();
    await screen.findByText('Lame de fond');
    const { menu } = await openMenu('Lame de fond');
    expect(within(menu).getByRole('menuitem', { name: 'Dupliquer' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Exporter le projet' })).toBeInTheDocument();
  });

  it('CS-12 search: a debounced title search re-queries both lists and lands in the URL', async () => {
    serve(response([project()]));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un projet' }), 'lame');
    const calls = () => getMine().mock.calls.map(([p]) => p as MyProjectsQuery);
    await waitFor(() => expect(calls().some((p) => p.q === 'lame' && !p.archived)).toBe(true));
    expect(calls().some((p) => p.q === 'lame' && p.archived)).toBe(true);
    expect(calls().filter((p) => p.q && p.q !== 'lame' && !p.archived)).toEqual([]); // debounced: not one call per key
    expect(replace).toHaveBeenLastCalledWith('/projets?q=lame', { scroll: false });
  });

  it('CS-12 filters: type and status auto-apply, an empty result reads « Aucun résultat »', async () => {
    serve(response([project()]));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    serve(response([]));
    await user.click(screen.getByRole('combobox', { name: 'Filtrer par type' }));
    await user.click(screen.getByRole('option', { name: 'Collections' }));
    await user.click(screen.getByRole('combobox', { name: 'Filtrer par statut' }));
    await user.click(screen.getByRole('option', { name: 'En pause' }));
    const calls = () => getMine().mock.calls.map(([p]) => p as MyProjectsQuery);
    await waitFor(() => expect(calls().some((p) => p.type === 'collections' && p.status === 'en-pause' && !p.archived)).toBe(true));
    expect(await screen.findByText('Aucun résultat')).toBeInTheDocument();
  });

  it('reads the search and the filters back from the URL', async () => {
    search = new URLSearchParams('q=brume&type=manga&statut=publies');
    serve(response([project()]));
    renderClient();
    await screen.findByText('Lame de fond');
    expect(getMine()).toHaveBeenCalledWith(expect.objectContaining({ q: 'brume', type: 'manga', status: 'publies' }));
    expect(screen.getByRole('searchbox', { name: 'Rechercher un projet' })).toHaveValue('brume');
  });

  it('CS-12 « Importer »: planche images become a new manga project (a job), then the Studio opens', async () => {
    serve(response([project()]));
    vi.mocked(upload.uploadAssetFile).mockResolvedValueOnce('m2').mockResolvedValueOnce('m1');
    (api.importProject as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'j3', format: 'import', status: 'pending' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', projectSlug: 'carnet-de-route' }));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    const dialog = screen.getByRole('dialog', { name: 'Importer un projet' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Titre du projet' }), 'Carnet de route');
    await user.upload(within(dialog).getByLabelText('Planches à importer'), [
      new File(['b'], 'P10.png', { type: 'image/png' }),
      new File(['a'], 'P2.png', { type: 'image/png' }),
    ]);
    // Reading order = file names in natural order (P2 before P10).
    expect(within(dialog).getAllByRole('listitem').map((li) => li.firstChild?.textContent)).toEqual(['P2.png', 'P10.png']);
    await user.click(within(dialog).getByRole('button', { name: 'Importer 2 planches' }));
    await waitFor(() =>
      expect(api.importProject).toHaveBeenCalledWith({
        title: 'Carnet de route',
        files: [{ mediaId: 'm2', filename: 'P2.png' }, { mediaId: 'm1', filename: 'P10.png' }],
        idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith('/projet/carnet-de-route'));
  });

  it('« Importer »: a retry after a refusal re-sends the same key and never re-uploads what went up', async () => {
    serve(response([project()]));
    vi.mocked(upload.uploadAssetFile).mockResolvedValue('m1');
    (api.importProject as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce({ statusCode: 503, message: 'Les imports sont momentanément indisponibles.', error: 'X' })
      .mockResolvedValueOnce({ id: 'j4', format: 'import', status: 'pending' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => ({ ...(await start()), status: 'ready', projectSlug: 'x' }));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    const dialog = screen.getByRole('dialog', { name: 'Importer un projet' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Titre du projet' }), 'X');
    await user.upload(within(dialog).getByLabelText('Planches à importer'), new File(['a'], 'P1.png', { type: 'image/png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Importer 1 planche' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('momentanément indisponibles');
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/projet/x'));
    expect(upload.uploadAssetFile).toHaveBeenCalledTimes(1);
    const [first, second] = vi.mocked(api.importProject).mock.calls.map((c) => (c[0] as { idempotencyKey: string }).idempotencyKey);
    expect(first).toBe(second);
  });

  it('« Importer »: after a WORKER-side failure, « Réessayer » re-runs that import (same key: the server resumes its job, never a second project)', async () => {
    serve(response([project()]));
    vi.mocked(upload.uploadAssetFile).mockResolvedValue('m1');
    (api.importProject as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'j5', format: 'import', status: 'pending' });
    vi.mocked(jobs.runProjectJob)
      .mockImplementationOnce(async (start) => {
        await start();
        throw { statusCode: 422, message: 'L’import a échoué. Réessayez dans un instant.', error: 'Failed' };
      })
      .mockImplementationOnce(async (start) => ({ ...(await start()), status: 'ready', projectSlug: 'carnet' }));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    const dialog = screen.getByRole('dialog', { name: 'Importer un projet' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Titre du projet' }), 'Carnet');
    await user.upload(within(dialog).getByLabelText('Planches à importer'), new File(['a'], 'P1.png', { type: 'image/png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Importer 1 planche' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('L’import a échoué');
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/projet/carnet'));
    const keys = vi.mocked(api.importProject).mock.calls.map((c) => (c[0] as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('« Importer »: past 200 planches it says so and does not import (nothing silently dropped)', async () => {
    serve(response([project()]));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    const dialog = screen.getByRole('dialog', { name: 'Importer un projet' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Titre du projet' }), 'X');
    await user.upload(
      within(dialog).getByLabelText('Planches à importer'),
      Array.from({ length: 201 }, (_, i) => new File(['a'], `P${i}.png`, { type: 'image/png' })),
    );
    expect(within(dialog).getByText(/200 planches au plus par import/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Importer 201 planches' })).toBeDisabled();
  });

  it('« Importer »: a refused planche keeps the dialog open with the reason', async () => {
    serve(response([project()]));
    vi.mocked(upload.uploadAssetFile).mockResolvedValue('m1');
    (api.importProject as ReturnType<typeof vi.fn>).mockRejectedValue({ statusCode: 400, message: 'P1.png n’a pas le format d’une planche (B5, rapport 3:4 ou 3:2).', error: 'Bad Request' });
    vi.mocked(jobs.runProjectJob).mockImplementation(async (start) => start());
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    const dialog = screen.getByRole('dialog', { name: 'Importer un projet' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Titre du projet' }), 'X');
    await user.upload(within(dialog).getByLabelText('Planches à importer'), new File(['a'], 'P1.png', { type: 'image/png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Importer 1 planche' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('format d’une planche');
    expect(push).not.toHaveBeenCalled();
  });

  it('hides Renommer without « Écriture » and Archiver without leadership', async () => {
    serve(response([project({ canWrite: false, canManage: false })]));
    renderClient();
    await screen.findByText('Lame de fond');
    const { menu } = await openMenu('Lame de fond');
    expect(within(menu).queryByRole('menuitem', { name: 'Renommer' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Archiver' })).not.toBeInTheDocument();
  });

  it('Archiver moves the row into « Archivés » + N (hors ligne, modifiables); Restaurer brings it back', async () => {
    serve(response([project(), collection()]));
    (api.archiveProject as ReturnType<typeof vi.fn>).mockResolvedValue({ archivedAt: '2026-12-13T10:00:00.000Z' });
    (api.restoreProject as ReturnType<typeof vi.fn>).mockResolvedValue({ archivedAt: null });
    renderClient();
    await screen.findByText('Lame de fond');
    expect(screen.queryByText('Archivés')).not.toBeInTheDocument();

    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Archiver' }));
    expect(api.archiveProject).toHaveBeenCalledWith('lame-de-fond');

    expect((await screen.findByText('Archivés')).parentElement).toHaveTextContent('Archivés 1');
    expect(screen.getByText('Hors ligne, modifiables')).toBeInTheDocument();
    const archived = screen.getByRole('list', { name: 'Projets archivés' });
    expect(within(archived).getByText('Lame de fond')).toBeInTheDocument();
    expect(within(archived).getByText('Abandonné en Ch. 2')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Projets actifs' })).queryByText('Lame de fond')).not.toBeInTheDocument();

    await user.click(within(archived).getByRole('button', { name: 'Restaurer Lame de fond' }));
    expect(api.restoreProject).toHaveBeenCalledWith('lame-de-fond');
    await waitFor(() => expect(screen.queryByText('Archivés')).not.toBeInTheDocument());
    expect(within(screen.getByRole('list', { name: 'Projets actifs' })).getByText('Lame de fond')).toBeInTheDocument();
  });

  it('renders the archived list the API returns, with Restaurer for leadership only', async () => {
    serve(
      response([project()]),
      response([
        project({ id: 'p9', title: 'Onze heures du soir', slug: 'onze-heures', archivedAt: '2026-04-01T00:00:00.000Z', currentChapter: { number: 1, title: null } }),
        project({ id: 'p8', title: 'Prêté', slug: 'prete', archivedAt: '2026-04-01T00:00:00.000Z', canManage: false }),
      ]),
    );
    renderClient();
    expect((await screen.findByText('Archivés')).parentElement).toHaveTextContent('Archivés 2');
    const archived = screen.getByRole('list', { name: 'Projets archivés' });
    expect(within(archived).getByText('Abandonné en Ch. 1')).toBeInTheDocument();
    expect(within(archived).getByRole('button', { name: 'Restaurer Onze heures du soir' })).toBeInTheDocument();
    expect(within(archived).queryByRole('button', { name: 'Restaurer Prêté' })).not.toBeInTheDocument();
    expect(within(archived).getByRole('link', { name: 'Ouvrir Prêté' })).toHaveAttribute('href', '/projet/prete');
  });

  it('Renommer edits the title inline and saves it through PATCH /projects/:slug', async () => {
    serve(response([project()]));
    (api.updateProjectInfo as ReturnType<typeof vi.fn>).mockResolvedValue({ title: 'Lame de fond II' });
    renderClient();
    await screen.findByText('Lame de fond');
    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Renommer' }));
    const input = screen.getByRole('textbox', { name: 'Nouveau titre' });
    await user.clear(input);
    await user.type(input, 'Lame de fond II{Enter}');
    expect(api.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { title: 'Lame de fond II' });
    expect(await screen.findByText('Lame de fond II')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Nouveau titre' })).not.toBeInTheDocument();
  });

  it('Escape cancels a rename without saving', async () => {
    serve(response([project()]));
    renderClient();
    await screen.findByText('Lame de fond');
    const { user, menu } = await openMenu('Lame de fond');
    await user.click(within(menu).getByRole('menuitem', { name: 'Renommer' }));
    await user.type(screen.getByRole('textbox', { name: 'Nouveau titre' }), 'zzz{Escape}');
    expect(api.updateProjectInfo).not.toHaveBeenCalled();
    expect(screen.getByText('Lame de fond')).toBeInTheDocument();
  });

  it('a collection is renamed through its own PATCH and deleted in two steps', async () => {
    serve(response([collection()]));
    (api.updateCollection as ReturnType<typeof vi.fn>).mockResolvedValue({});
    (api.deleteCollection as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderClient();
    await screen.findByText('Carnet du port');

    let { user, menu } = await openMenu('Carnet du port');
    expect(within(menu).getByRole('menuitem', { name: 'Ouvrir la collection' })).toHaveAttribute('href', '/collection/c1/gerer');
    expect(within(menu).queryByRole('menuitem', { name: 'Archiver' })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: 'Renommer' }));
    const input = screen.getByRole('textbox', { name: 'Nouveau titre' });
    await user.clear(input);
    await user.type(input, 'Carnet du large');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(api.updateCollection).toHaveBeenCalledWith('c1', { title: 'Carnet du large' });
    await screen.findByText('Carnet du large');

    ({ user, menu } = await openMenu('Carnet du large'));
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer' }));
    expect(api.deleteCollection).not.toHaveBeenCalled(); // first click only arms it
    await user.click(screen.getByRole('menuitem', { name: 'Confirmer la suppression' }));
    expect(api.deleteCollection).toHaveBeenCalledWith('c1');
    await waitFor(() => expect(screen.queryByText('Carnet du large')).not.toBeInTheDocument());
  });

  it('changing the sort refetches both lists with it', async () => {
    serve(response([project()]));
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('combobox', { name: 'Trier les projets' }));
    await user.click(screen.getByRole('option', { name: 'Trier : titre' }));
    const calls = () => getMine().mock.calls.map(([p]) => p as MyProjectsQuery);
    await waitFor(() => expect(calls().some((p) => p.sort === 'titre' && !p.archived)).toBe(true));
    expect(calls().some((p) => p.sort === 'titre' && p.archived)).toBe(true);
  });

  it('« ＋ Nouveau projet » row links to the /creer wizard (CS-1)', async () => {
    serve(response([project()]));
    renderClient();
    await screen.findByText('Lame de fond');
    expect(screen.getByRole('link', { name: '＋ Nouveau projet' })).toHaveAttribute('href', '/creer');
  });

  it('loads the next page of active rows with « Charger plus »', async () => {
    getMine().mockImplementation((p: MyProjectsQuery) =>
      Promise.resolve(
        p.archived || p.deleted
          ? response([])
          : p.page === 2
            ? response([project({ id: 'p21', title: 'Vingt-et-un', slug: 'p21' })], { total: 2, page: 2 })
            : response([project()], { total: 2 }),
      ),
    );
    const user = userEvent.setup();
    renderClient();
    await screen.findByText('Lame de fond');
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByText('Vingt-et-un')).toBeInTheDocument();
    expect(screen.getByText('Lame de fond')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Charger plus' })).not.toBeInTheDocument();
  });

  it('shows a loading skeleton, then an empty state with the ＋ Nouveau projet row', async () => {
    let resolve!: (r: MyProjectsResponse) => void;
    getMine().mockImplementation((p: MyProjectsQuery) =>
      (p.archived || p.deleted) ? Promise.resolve(response([])) : new Promise<MyProjectsResponse>((r) => (resolve = r)),
    );
    renderClient();
    expect(screen.getByRole('status', { name: /chargement/i })).toBeInTheDocument();
    await act(async () => {
      resolve(response([]));
      await Promise.resolve();
    });
    expect(await screen.findByText('Aucun projet, créez-en un')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '＋ Nouveau projet' })).toBeInTheDocument();
  });

  it('a terminal failure shows the error with Réessayer, which reloads', async () => {
    getMine().mockImplementation((p: MyProjectsQuery) =>
      (p.archived || p.deleted) ? Promise.resolve(response([])) : Promise.reject({ statusCode: 403, message: 'boom', error: 'FORBIDDEN' }),
    );
    renderClient();
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    serve(response([project()]));
    fireEvent.click(retry);
    await screen.findByText('Lame de fond');
  });

  // DR-14 F1 — a 5xx keeps the skeleton and retries; no red block.
  it('keeps the skeleton and retries on a transient failure', async () => {
    let calls = 0;
    getMine().mockImplementation((p: MyProjectsQuery) => {
      if (p.archived || p.deleted) return Promise.resolve(response([]));
      calls += 1;
      return calls === 1 ? Promise.reject({ statusCode: 500, message: 'boom', error: 'X' }) : Promise.resolve(response([project()]));
    });
    renderClient();
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByText('Lame de fond')).toBeInTheDocument();
  });

  it('prompts to sign in when logged out', () => {
    renderClient(null);
    expect(screen.getByRole('heading', { name: 'Mes projets' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /se connecter/i })).toHaveAttribute('href', '/connexion?redirect=/projets');
  });
  // Owner decision 2026-12-15 (Q1): « No restore for now ». The leaders still see the deleted projects until the purge.
  it('CS-16: « Supprimés » lists the deleted projects with their purge date, and offers no restore', async () => {
    const gone = project({ id: 'p-del', title: 'Carnets de la marée', slug: 'carnets', deletedAt: '2026-12-09T10:00:00.000Z', purgeAt: '2027-01-08T10:00:00.000Z' });
    serve(response([]), response([]), response([gone]));
    renderClient();
    const list = await screen.findByRole('list', { name: 'Projets supprimés' });
    expect(list).toHaveTextContent('Supprimé le 9 décembre, purge le 8 janvier');
    expect(within(list).queryByRole('button', { name: /Restaurer/ })).toBeNull();
    expect(screen.getByText('Supprimés').closest('div')).not.toHaveTextContent(/restaur/i);
  });
  it('CS-16: the Supprimés count is the total, a row past its window reads « En cours de purge », and Charger plus pages', async () => {
    const fresh = project({ id: 'p-a', title: 'Récent', slug: 'recent', deletedAt: '2026-12-09T10:00:00.000Z', purgeAt: '2999-01-08T10:00:00.000Z' });
    const stale = project({ id: 'p-b', title: 'Périmé', slug: 'perime', deletedAt: '2025-01-01T10:00:00.000Z', purgeAt: '2025-01-31T10:00:00.000Z' });
    const next = project({ id: 'p-c', title: 'Page deux', slug: 'deux', deletedAt: '2026-12-10T10:00:00.000Z', purgeAt: '2999-01-09T10:00:00.000Z' });
    getMine().mockImplementation((p: MyProjectsQuery) =>
      Promise.resolve(p.deleted ? (p.page === 2 ? response([next], { total: 3, page: 2 }) : response([fresh, stale], { total: 3 })) : p.archived ? response([]) : response([])),
    );
    renderClient();
    const list = await screen.findByRole('list', { name: 'Projets supprimés' });
    expect(screen.getByText('Supprimés').closest('div')).toHaveTextContent('3');
    expect(within(list).getByText('En cours de purge')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByText('Page deux')).toBeInTheDocument();
  });

  describe('row click, public page, hover', () => {
    it('clicking the row opens the project in the Studio; its controls do not', async () => {
      serve(response([project()]));
      renderClient();
      await screen.findByText('Lame de fond');
      const row = rowOf('Lame de fond');
      const user = userEvent.setup();
      await user.click(within(row).getByText('3 chez toi'));
      expect(push).toHaveBeenCalledWith('/projet/lame-de-fond');
      push.mockClear();
      await user.click(within(row).getByRole('button', { name: 'Actions pour Lame de fond' }));
      expect(push).not.toHaveBeenCalled();
    });

    it('a click that ends a text selection does not open the project; a plain click does', async () => {
      serve(response([project()]));
      renderClient();
      await screen.findByText('Lame de fond');
      const row = rowOf('Lame de fond');
      const user = userEvent.setup();
      const sel = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Ch. 2' } as Selection);
      await user.click(within(row).getByText('3 chez toi'));
      expect(push).not.toHaveBeenCalled();
      sel.mockRestore();
      await user.click(within(row).getByText('3 chez toi'));
      expect(push).toHaveBeenCalledWith('/projet/lame-de-fond');
    });

    it('the title is a link to the Studio; the row carries the hover classes', async () => {
      serve(response([project()]));
      renderClient();
      await screen.findByText('Lame de fond');
      expect(screen.getByRole('link', { name: 'Lame de fond' })).toHaveAttribute('href', '/projet/lame-de-fond');
      expect(rowOf('Lame de fond')).toHaveClass('ep-row-hover', 'ep-row-hover--click');
    });

    it('an archived row does not open on click (it offers Restaurer) and has no title link', async () => {
      serve(response([]), response([project({ archivedAt: '2026-01-01T00:00:00.000Z' })]));
      renderClient();
      await screen.findByText('Lame de fond');
      await userEvent.setup().click(screen.getByText('Lame de fond'));
      expect(push).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: 'Lame de fond' })).toBeNull();
    });

    it('« Voir la page publique » points to the published œuvre, disabled « Pas encore publiée » otherwise', async () => {
      serve(response([project({ workSlug: 'lame-de-fond-oeuvre' }), project({ id: 'p2', title: 'Brouillon', slug: 'brouillon', workSlug: null })]));
      renderClient();
      await screen.findByText('Lame de fond');
      const first = await openMenu('Lame de fond');
      expect(within(first.menu).getByRole('menuitem', { name: 'Voir la page publique' })).toHaveAttribute('href', '/oeuvre/lame-de-fond-oeuvre');
      await first.user.keyboard('{Escape}');
      const second = await openMenu('Brouillon');
      const item = within(second.menu).getByRole('menuitem', { name: /Voir la page publique/ });
      expect(item).toBeDisabled();
      expect(item).toHaveTextContent('Pas encore publiée');
    });
  });
});
