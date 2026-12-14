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
    restoreDeletedProject: vi.fn(),
    updateProjectInfo: vi.fn(),
    updateCollection: vi.fn(),
    deleteCollection: vi.fn(),
  };
});

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push, prefetch: vi.fn() }),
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
});

describe('ProjetsClient (Studio 3A « Ce que tu produis »)', () => {
  it('renders the eyebrow, the title, Importer, the sort control and the five column heads', async () => {
    serve(response([project()]));
    renderClient();
    expect(screen.getByText('mes projets').closest('.ep-eyebrow')).toHaveTextContent('Studio mes projets');
    expect(screen.getByRole('heading', { level: 1, name: 'Ce que tu produis' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Importer' })).toBeInTheDocument();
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
    // No backend yet → not offered (reported as gaps), and a project cannot be deleted (CS-16 not built).
    for (const absent of ['Dupliquer', 'Exporter le projet', 'Retirer de la vitrine', 'Supprimer']) {
      expect(within(menu).queryByRole('menuitem', { name: absent })).not.toBeInTheDocument();
    }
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
  it('CS-16: « Supprimés » lists the deleted projects with their purge date; Restaurer moves one back', async () => {
    const gone = project({ id: 'p-del', title: 'Carnets de la marée', slug: 'carnets', deletedAt: '2026-12-09T10:00:00.000Z', purgeAt: '2027-01-08T10:00:00.000Z' });
    serve(response([]), response([]), response([gone]));
    (api.restoreDeletedProject as ReturnType<typeof vi.fn>).mockResolvedValue({ deletedAt: null, purgeAt: null });
    renderClient();
    const list = await screen.findByRole('list', { name: 'Projets supprimés' });
    expect(list).toHaveTextContent('Supprimé le 9 décembre, purge le 8 janvier');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Restaurer Carnets de la marée' }));
    expect(api.restoreDeletedProject).toHaveBeenCalledWith('carnets');
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Projets supprimés' })).toBeNull());
  });
  it('CS-16: the Supprimés count is the total, a row past its window reads « En cours de purge » without Restaurer, and Charger plus pages', async () => {
    const fresh = project({ id: 'p-a', title: 'Récent', slug: 'recent', deletedAt: '2026-12-09T10:00:00.000Z', purgeAt: '2999-01-08T10:00:00.000Z' });
    const stale = project({ id: 'p-b', title: 'Périmé', slug: 'perime', deletedAt: '2025-01-01T10:00:00.000Z', purgeAt: '2025-01-31T10:00:00.000Z' });
    const next = project({ id: 'p-c', title: 'Page deux', slug: 'deux', deletedAt: '2026-12-10T10:00:00.000Z', purgeAt: '2999-01-09T10:00:00.000Z' });
    getMine().mockImplementation((p: MyProjectsQuery) =>
      Promise.resolve(p.deleted ? (p.page === 2 ? response([next], { total: 3, page: 2 }) : response([fresh, stale], { total: 3 })) : p.archived ? response([]) : response([])),
    );
    renderClient();
    const list = await screen.findByRole('list', { name: 'Projets supprimés' });
    expect(screen.getByText('Supprimés').closest('div')).toHaveTextContent('3');
    expect(within(list).getByRole('button', { name: 'Restaurer Récent' })).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Restaurer Périmé' })).toBeNull();
    expect(within(list).getByText('En cours de purge')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByText('Page deux')).toBeInTheDocument();
  });

  it('CS-16: restoring a project that was archived before it was deleted puts it back under Archivés, not in the active list', async () => {
    const gone = project({ id: 'p-arch', title: 'Ancien', slug: 'ancien', archivedAt: '2026-10-01T10:00:00.000Z', deletedAt: '2026-12-09T10:00:00.000Z', purgeAt: '2999-01-08T10:00:00.000Z' });
    serve(response([]), response([]), response([gone]));
    (api.restoreDeletedProject as ReturnType<typeof vi.fn>).mockResolvedValue({ deletedAt: null, purgeAt: null });
    renderClient();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Restaurer Ancien' }));
    const archived = await screen.findByRole('list', { name: 'Projets archivés' });
    expect(within(archived).getByText('Ancien')).toBeInTheDocument();
  });
});
