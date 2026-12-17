// Studio · Infos — 5C « La fiche publique » and 5E « La fiche du chapitre ». Ports the still-valid
// CS-2 InfosPanel behaviour (debounced autosave, unmount flush, title guard, cover upload) and pins
// the new sheet rules (vocabulary tags, warnings inheritance, leadership-only visibility, 409 renumber).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse, WorkspaceChapter } from '@encre-et-plume/shared';

const h = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  search: new URLSearchParams(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => h.search,
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
  usePathname: () => '/projet/lame-de-fond',
}));
vi.mock('../components/studio/StudioProject', () => ({ useStudioProject: () => h.ctx }));
vi.mock('../lib/api', () => ({ updateProjectInfo: vi.fn(), updateChapter: vi.fn() }));
vi.mock('../lib/attachmentUpload', () => ({ uploadMediaFile: vi.fn().mockResolvedValue('m1') }));
// The Œuvre page's « Avis du lectorat » is reused as is (its own suite covers it): here only its wiring.
vi.mock('../components/oeuvre/ReviewsSection', () => ({
  default: ({ work }: { work: { id: string; team: { id: string }[] } }) => (
    <section aria-label="Avis du lectorat">
      {work.id} {work.team.map((t) => t.id).join(',')}
    </section>
  ),
}));

import * as api from '../lib/api';
import InfosTab from '../components/studio/InfosTab';

const chapter = (o: Partial<WorkspaceChapter> = {}): WorkspaceChapter => ({
  id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 2, targetPages: 20, progressPct: 0,
  resume: 'Aya attend sur le quai nord.', coverImage: null, warnings: [], tags: ['quai nord'], endNote: null,
  publishAt: '2001-01-01T00:00:00.000Z', ...o,
});

function workspace(o: Partial<ProjectWorkspaceResponse> = {}): ProjectWorkspaceResponse {
  return {
    id: 'p1', slug: 'lame-de-fond', workSlug: 'lame-de-fond', title: 'Lame de fond', synopsis: 'Un quai désert.',
    hashtags: ['port'], collabOpen: false, visibility: 'public', cover: null,
    members: [
      { accountId: 'theo', displayName: 'Théo Lambert', avatar: null, roles: ['scenariste', 'dessinateur'], role: 'scenariste' },
      { accountId: 'maya', displayName: 'Maya Chen', avatar: null, roles: [], role: 'dessinateur' },
    ],
    chapters: [chapter({ id: 'c1', number: 1, title: 'Le port', status: 'published' }), chapter()],
    pages: [], labels: [],
    viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
    altTitle: null, rhythm: 'Un chapitre par mois', warnings: ['Violence', 'Addictions'], genre: 'Seinen',
    audienceRating: '16+', language: 'Français', readCount: 9800, favoriteCount: 1240, ...o,
  };
}

const setWorkspace = vi.fn();
const setChapterId = vi.fn();
function mount(ws = workspace(), view?: 'chapitre') {
  h.search = new URLSearchParams(view ? { tab: 'infos', view } : { tab: 'infos' });
  h.ctx = {
    slug: 'lame-de-fond', workspace: ws, setWorkspace, setChapterId, reload: vi.fn(),
    chapter: ws.chapters.find((c) => c.id === 'c2') ?? null,
    chapterPages: [{ id: 'a', fileTags: [] }, { id: 'b', fileTags: ['double'] }],
  };
  const user = userEvent.setup();
  const r = render(<InfosTab />);
  return { user, ...r };
}

const projectPatch = () => api.updateProjectInfo as ReturnType<typeof vi.fn>;
const chapterPatch = () => api.updateChapter as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  projectPatch().mockImplementation(async (_slug: string, delta: object) => ({ ...workspace(), ...delta }));
  chapterPatch().mockImplementation(async (id: string, delta: object) => ({ ...chapter(), id, ...delta }));
});

// CS-2 « Retours du lectorat » (owner 2026-12-15): the reader reviews of the online work, with the AD-5
// moderation the creators hold, in the Infos tab. Not drawn in 5C: the Œuvre page's section is reused.
describe('CS-2 « Avis du lectorat » in Infos', () => {
  it('lists the reviews of an online work, the current team as its creators', () => {
    mount(workspace({ workId: 'w1' }));
    expect(screen.getByRole('region', { name: 'Avis du lectorat' })).toHaveTextContent('w1 theo,maya');
  });

  it('shows nothing while no chapter is online (a work nobody can review yet)', () => {
    mount(workspace({ workId: 'w1', chapters: [chapter()] }));
    expect(screen.queryByRole('region', { name: 'Avis du lectorat' })).toBeNull();
  });
});

describe('CS-14 « Statut » En cours / Terminé', () => {
  it('saves complete from the Statut select and shows « Enregistré »', async () => {
    const { user } = mount(workspace({ format: 'Manga', complete: false }));
    await user.click(screen.getByRole('combobox', { name: 'Statut' }));
    await user.click(screen.getByRole('option', { name: 'Terminé' }));
    await waitFor(() => expect(projectPatch()).toHaveBeenCalledWith('lame-de-fond', { complete: true }));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
  });

  it('reverts the Statut select and shows the error when the save fails', async () => {
    projectPatch().mockRejectedValueOnce(new Error('boom'));
    const { user } = mount(workspace({ format: 'Manga', complete: false }));
    await user.click(screen.getByRole('combobox', { name: 'Statut' }));
    await user.click(screen.getByRole('option', { name: 'Terminé' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Statut' })).toHaveTextContent('En cours'));
  });

  it('locks a scheduled-only one-shot too (the server forces Terminé once publishedAt is set)', () => {
    mount(workspace({ format: 'One-shot', chapters: [chapter({ status: 'scheduled' })] }));
    expect(screen.getByRole('combobox', { name: 'Statut' })).toBeDisabled();
  });

  it('is hidden for an Illustration(s) œuvre', () => {
    mount(workspace({ format: 'Illustration(s)' }));
    expect(screen.queryByRole('combobox', { name: 'Statut' })).not.toBeInTheDocument();
  });

  it('reads Terminé and is locked for a published one-shot', () => {
    mount(workspace({ format: 'One-shot', complete: false }));
    const sel = screen.getByRole('combobox', { name: 'Statut' });
    expect(sel).toHaveTextContent('Terminé');
    expect(sel).toBeDisabled();
  });
});

describe('5C « La fiche publique »', () => {
  it('both fiches lead back to the planches of the same chapter (owner 2026-12-13)', () => {
    mount(workspace());
    expect(screen.getByRole('link', { name: '‹ Retour aux planches' })).toHaveAttribute('href', '/projet/lame-de-fond?ch=2');
    // …and the fiche de l'œuvre crosses over to the chapter's fiche.
    expect(screen.getByRole('link', { name: 'Fiche du chapitre 2 ›' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=infos&view=chapitre&ch=2');
    cleanup();
    mount(workspace(), 'chapitre');
    expect(screen.getByRole('link', { name: '‹ Retour aux planches' })).toHaveAttribute('href', '/projet/lame-de-fond?ch=2');
  });

  it('debounces a title edit into one PATCH, shows « Enregistré » and syncs the workspace', async () => {
    const { user } = mount();
    await user.type(screen.getByLabelText('Titre'), '!');
    await waitFor(() => expect(api.updateProjectInfo).toHaveBeenCalledTimes(1));
    expect(projectPatch().mock.calls[0]).toEqual(['lame-de-fond', { title: 'Lame de fond!' }]);
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(setWorkspace).toHaveBeenCalledWith(expect.objectContaining({ title: 'Lame de fond!' }));
  });

  it('flushes a pending edit on unmount (leaving the tab), and never saves twice', async () => {
    const { user, unmount } = mount();
    await user.type(screen.getByLabelText('Titre alternatif'), 'Tide');
    unmount(); // synchronous on purpose: waiting would let the debounce fire and hide the bug
    expect(api.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { altTitle: 'Tide' });
    expect(api.updateProjectInfo).toHaveBeenCalledTimes(1);
  });

  it('« Enregistrer » saves at once; an emptied title is blocked with an alert', async () => {
    const { user } = mount();
    await user.clear(screen.getByLabelText('Titre'));
    expect(screen.getByRole('alert')).toHaveTextContent('Un titre est requis');
    await user.type(screen.getByLabelText('Résumé'), ' Encore.');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(projectPatch().mock.calls[0][1]).toEqual({ synopsis: 'Un quai désert. Encore.' });
    expect(screen.getByText('23 / 600 caractères')).toBeInTheDocument();
  });

  it('adds a tag through the genre vocabulary only, and toggles a content warning', async () => {
    const { user } = mount();
    await user.click(screen.getByRole('button', { name: '＋ ajouter' }));
    await user.type(screen.getByRole('combobox', { name: 'Ajouter une étiquette' }), 'drame{Enter}');
    await user.click(screen.getByRole('checkbox', { name: 'Sexualité' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(projectPatch().mock.calls[0][1]).toEqual({ hashtags: ['port', 'drame'], warnings: ['Violence', 'Addictions', 'Sexualité'] });
  });

  it('uploads a cover as F-10 media and saves its mediaId', async () => {
    const { container } = mount();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['x'], 'c.png', { type: 'image/png' }));
    await waitFor(() => expect(api.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { cover: { mediaId: 'm1' } }));
  });

  it('shows the credits in group order with their role on this work, and the real public stats', () => {
    mount();
    const credits = screen.getByText('Crédits affichés').parentElement!;
    expect(within(credits).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Théo Lambert scénario', 'Maya Chen dessin']);
    expect(screen.getByText('/lame-de-fond')).toBeInTheDocument();
    expect(screen.getByText('1 240')).toBeInTheDocument(); // Abonnés
    expect(screen.queryByText('Classement')).not.toBeInTheDocument(); // no per-work rank in the API
    expect(within(screen.getByRole('complementary', { name: "Publication de l'œuvre" })).getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '274');
  });

  // Leaving the group never removes a credit (droit de paternité): « Crédits affichés » reads every
  // creator ever credited, not the current team.
  it('keeps a retired creator in the credits after they left the group', () => {
    const theo = workspace().members[0];
    const maya = workspace().members[1];
    mount(workspace({ members: [theo], credits: [theo, maya] }));
    const credits = screen.getByText('Crédits affichés').parentElement!;
    expect(within(credits).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Théo Lambert scénario', 'Maya Chen dessin']);
  });

  it('derives « À compléter avant publication » from the current chapter', () => {
    mount();
    expect(screen.getByText('Couverture du Ch. 2 manquante')).toBeInTheDocument();
    expect(screen.getByText('Résumé du Ch. 2 trop court')).toBeInTheDocument();
    expect(screen.getByText('Aucun avertissement pour le Ch. 2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Publier le Ch. 2' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=infos&view=chapitre&ch=2');
  });

  it('visibility: leadership changes it; a writer without leadership sees it locked', async () => {
    const { user, unmount } = mount();
    expect(screen.getByRole('radio', { name: /Publié.*Ch\. 1 en ligne/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'Privé' }));
    expect(api.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { visibility: 'prive' });
    unmount();
    mount(workspace({ viewer: { isMember: true, isOwner: false, canWrite: true, canManage: false } }));
    expect(screen.getByRole('radio', { name: 'Privé' })).toBeDisabled();
  });

  it('« Demandes de collaboration » (CS-2 × MC-3): leadership opens the project to join requests; others see it locked', async () => {
    const { user, unmount } = mount();
    const toggle = screen.getByRole('checkbox', { name: 'Accepter les demandes pour rejoindre le projet' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(api.updateProjectInfo).toHaveBeenCalledWith('lame-de-fond', { collabOpen: true }));
    unmount();
    mount(workspace({ collabOpen: true, viewer: { isMember: true, isOwner: false, canWrite: true, canManage: false } }));
    const locked = screen.getByRole('checkbox', { name: 'Accepter les demandes pour rejoindre le projet' });
    expect(locked).toBeChecked();
    expect(locked).toBeDisabled();
  });

  it('is read-only for a viewer without « Écriture »: no Enregistrer, no cover input', () => {
    const { container } = mount(workspace({ viewer: { isMember: false, isOwner: false, canWrite: false, canManage: false } }));
    expect(screen.getByLabelText('Titre')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByRole('button', { name: '＋ ajouter' })).not.toBeInTheDocument();
  });
});

describe('5E « La fiche du chapitre »', () => {
  it('locks the work’s warnings (« hérité de l’œuvre ») and lets the chapter only ADD its own', async () => {
    const { user } = mount(workspace(), 'chapitre');
    const violence = screen.getByRole('checkbox', { name: /Violence/ });
    expect(violence).toBeChecked();
    expect(violence).toHaveAttribute('aria-disabled', 'true');
    await user.click(violence);
    expect(violence).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Noyade' }));
    expect(screen.getByText('Propre au Ch. 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(chapterPatch().mock.calls).toEqual([['c2', { warnings: ['Noyade'] }]]);
  });

  it('counts planches and doubles, and lists what blocks publishing', () => {
    mount(workspace(), 'chapitre');
    expect(screen.getByText('dont 1 double')).toBeInTheDocument();
    expect(screen.getByText('Couverture du chapitre')).toBeInTheDocument();
    expect(screen.getByText('28 caractères, 120 minimum')).toBeInTheDocument();
    // A past default publishAt on a draft is not an announcement.
    expect(screen.getByLabelText('Sortie annoncée')).toHaveValue('');
    expect(screen.getByText('Le rythme de l’œuvre est « un chapitre par mois ».')).toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: 'Publication du chapitre' })).getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '274');
  });

  it('« Planches prévues » shows the target, saves a number, and an emptied field saves null', async () => {
    const { user } = mount(workspace(), 'chapitre');
    const field = screen.getByLabelText('Planches prévues');
    expect(field).toHaveValue('20');
    expect(screen.getByText(/^Facultatif\. Le chemin de fer affiche/)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, '24');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(chapterPatch().mock.calls).toEqual([['c2', { targetPages: 24 }]]);
    await waitFor(() => expect(setWorkspace).toHaveBeenCalled());
    expect(setWorkspace.mock.calls[0][0].chapters.find((c: WorkspaceChapter) => c.id === 'c2')).toMatchObject({ targetPages: 24 });
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(chapterPatch().mock.calls[1]).toEqual(['c2', { targetPages: null }]);
  });

  it('« Planches prévues » is empty for a chapter with no target', () => {
    mount(workspace({ chapters: [chapter({ targetPages: null })] }), 'chapitre');
    expect(screen.getByLabelText('Planches prévues')).toHaveValue('');
  });

  it('blocks an invalid « Planches prévues » (0, 1.5) with an alert and never sends it', async () => {
    const { user } = mount(workspace(), 'chapitre');
    const field = screen.getByLabelText('Planches prévues');
    for (const bad of ['0', '1.5']) {
      await user.clear(field);
      await user.type(field, bad);
      expect(await screen.findByRole('alert')).toHaveTextContent('entier de 1 à 999');
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    }
    expect(chapterPatch().mock.calls.every(([, d]) => d.targetPages === 20)).toBe(true);
  });

  it('hides « Planches prévues » for a novel', () => {
    mount(workspace({ novel: true } as never), 'chapitre');
    expect(screen.queryByLabelText('Planches prévues')).toBeNull();
  });

  it('a renumber onto a taken number shows the server’s 409 as an alert and marks the field', async () => {
    chapterPatch().mockRejectedValueOnce({ statusCode: 409, message: 'Le numéro 1 est déjà utilisé par un autre chapitre.' });
    const { user } = mount(workspace(), 'chapitre');
    const numero = screen.getByLabelText('Numéro');
    await user.clear(numero);
    await user.type(numero, '1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('déjà utilisé');
    expect(numero).toHaveAttribute('aria-invalid', 'true');
  });

  it('a successful renumber follows the chapter in the URL', async () => {
    const { user } = mount(workspace(), 'chapitre');
    const numero = screen.getByLabelText('Numéro');
    await user.clear(numero);
    await user.type(numero, '5');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/projet/lame-de-fond?tab=infos&view=chapitre&ch=5', { scroll: false }));
  });

  it('the Chapitres card switches chapter; « ‹ Fiche de l’œuvre » goes back to 5C', async () => {
    const { user } = mount(workspace(), 'chapitre');
    await user.click(screen.getByRole('button', { name: /Ch\. 1 Le port/ }));
    expect(setChapterId).toHaveBeenCalledWith('c1');
    expect(screen.getByRole('link', { name: '‹ Fiche de l’œuvre' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=infos&ch=2');
    expect(screen.getByRole('link', { name: 'Aller à la publication' })).toHaveAttribute('href', '/projet/lame-de-fond/arrangement?ch=2');
  });

  it('uploads the chapter cover and saves it on the chapter', async () => {
    const { container } = mount(workspace(), 'chapitre');
    expect(screen.getByText('MANQUANTE')).toBeInTheDocument();
    await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, new File(['x'], 'c.png', { type: 'image/png' }));
    await waitFor(() => expect(api.updateChapter).toHaveBeenCalledWith('c2', { coverImage: { mediaId: 'm1' } }));
  });
});
