// Studio 6B « Chemin de fer · romans » — one card per chapter (signes against the objective, la main),
// the « À toi » bar, and the right-click menu wired to PATCH /chapters/:id/manuscript.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { NovelChapterState, ProjectWorkspaceResponse } from '@encre-et-plume/shared';

const push = vi.fn();
let search = new URLSearchParams();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }), useSearchParams: () => search }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'theo', displayName: 'Théo Lambert' }, loading: false }) }));
vi.mock('../lib/api', () => ({
  createChapter: vi.fn().mockResolvedValue({ id: 'new' }),
  deleteChapter: vi.fn().mockResolvedValue(undefined),
  duplicateChapter: vi.fn().mockResolvedValue({ id: 'copy' }),
  updateManuscriptChapter: vi.fn().mockResolvedValue({}),
}));
vi.mock('../components/studio/NovelEditor', () => ({ default: () => <div>éditeur</div> }));

const ms = (o: Partial<NovelChapterState>): NovelChapterState => ({
  stage: 'plan', holderId: null, targetChars: 5000, signes: 0, openComments: 0, heldSince: null, stageSince: null, ...o,
});
const ch = (id: string, number: number, title: string | null, manuscript: NovelChapterState) =>
  ({ id, number, title, status: 'draft', plancheCount: 0, targetPages: 20, progressPct: 0, manuscript });
const THEO = { accountId: 'theo', displayName: 'Théo Lambert', avatar: null, roles: [] };
const NADIA = { accountId: 'nadia', displayName: 'Nadia K.', avatar: null, roles: [] };
const workspace = {
  title: 'Onze heures du soir',
  novel: true,
  targetChars: 200000,
  chapters: [
    ch('c1', 1, 'Le quai', ms({ stage: 'valide', holderId: 'theo', signes: 4800, stageSince: '2026-08-12T10:00:00Z' })),
    ch('c4', 4, 'Le fond du bassin', ms({ stage: 'corrections', holderId: 'theo', targetChars: 6000, signes: 4210, openComments: 1, heldSince: new Date(Date.now() - 3 * 86_400_000).toISOString() })),
    ch('c5', 5, null, ms({})),
  ],
  pages: [],
  members: [THEO, NADIA],
  viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
} as unknown as ProjectWorkspaceResponse;

const reload = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({ slug: 'onze-heures', workspace, reload, chapter: workspace.chapters[1], setChapterId: vi.fn(), chapterPages: [] }),
}));

import * as api from '../lib/api';
import NovelChaptersTab from '../components/studio/NovelChaptersTab';

describe('NovelChaptersTab (6B chemin de fer · romans)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    search = new URLSearchParams();
  });

  it('draws the manuscript header and one card per chapter, in signes', () => {
    render(<NovelChaptersTab />);
    expect(screen.getByText(/signes sur 200 000 visés/).closest('.ep-romans-sub')).toHaveTextContent(/signes sur 200 000 visés 1 chapitre validé sur 3$/);
    const c4 = screen.getByRole('listitem', { name: /^Chapitre 04 : Le fond du bassin, corrections à traiter/ });
    expect(within(c4).getByText('Corrections à traiter')).toBeInTheDocument();
    expect(within(c4).getByText('signes sur 6 000')).toBeInTheDocument();
    expect(within(c4).getByText('70 %')).toBeInTheDocument();
    expect(within(c4).getByText(/depuis 3 j/)).toBeInTheDocument();
    expect(within(c4).getByRole('link', { name: 'Reprendre le chapitre 04' })).toHaveAttribute('href', '/projet/onze-heures?view=editeur&ch=4');
    const c1 = screen.getByRole('listitem', { name: /^Chapitre 01/ });
    expect(within(c1).getByText('100 %')).toBeInTheDocument();
    expect(within(c1).getByText(/validé le 12 août/)).toBeInTheDocument();
    const c5 = screen.getByRole('listitem', { name: /^Chapitre 05 : Sans titre/ });
    expect(within(c5).getByText('Sans main')).toBeInTheDocument();
    expect(within(c5).getByRole('link', { name: 'Commencer le chapitre 05' })).toBeInTheDocument();
  });

  it('« À toi » sums what the viewer still has to write', () => {
    render(<NovelChaptersTab />);
    expect(screen.getByText('1 chapitre à écrire')).toBeInTheDocument();
    expect(screen.getByText('ch. 04').closest('.ep-planches-atoi-nums')).toHaveTextContent(/^ch\. 04 1 790 signes à écrire$/);
    expect(screen.getByRole('link', { name: 'Ouvrir le chapitre 04' })).toHaveAttribute('href', '/projet/onze-heures?view=editeur&ch=4');
  });

  it('« Changer d’étape » shows done / current / blocked, and Validé stays blocked by an open comment', async () => {
    const user = userEvent.setup();
    render(<NovelChaptersTab />);
    fireEvent.contextMenu(screen.getByRole('listitem', { name: /^Chapitre 04/ }), { clientX: 100, clientY: 100 });
    const menu = screen.getByRole('menu', { name: 'Chapitre 04' });
    await user.click(within(menu).getByRole('menuitem', { name: /Changer d'étape/ }));
    expect(screen.getByRole('menuitem', { name: /Plan.*fait/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Corrections.*actuelle/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Validé.*bloqué/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('1 commentaire ouvert empêche le passage en Validé.')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /Relecture/ }));
    expect(api.updateManuscriptChapter).toHaveBeenCalledWith('c4', { stage: 'relecture' });
    expect(reload).toHaveBeenCalled();
  });

  it('« Passer la main » hands the chapter to a member', async () => {
    const user = userEvent.setup();
    render(<NovelChaptersTab />);
    fireEvent.contextMenu(screen.getByRole('listitem', { name: /^Chapitre 05/ }), { clientX: 100, clientY: 100 });
    await user.click(screen.getByRole('menuitem', { name: /Passer la main/ }));
    await user.click(screen.getByRole('menuitem', { name: /Nadia K\./ }));
    expect(api.updateManuscriptChapter).toHaveBeenCalledWith('c5', { holderId: 'nadia' });
  });

  it('dropping a card on another moves it to that place', () => {
    render(<NovelChaptersTab />);
    fireEvent.dragStart(screen.getByRole('listitem', { name: /^Chapitre 05/ }));
    fireEvent.drop(screen.getByRole('listitem', { name: /^Chapitre 01/ }));
    expect(api.updateManuscriptChapter).toHaveBeenCalledWith('c5', { position: 1 });
  });

  it('the Table view lists the same chapters as rows; ?view=editeur mounts the éditeur', () => {
    search = new URLSearchParams('view=table');
    const { unmount } = render(<NovelChaptersTab />);
    expect(screen.getByRole('columnheader', { name: 'Signes' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Le fond du bassin' }).closest('tr')).toHaveClass('ep-row-hover');
    expect(screen.getByRole('link', { name: 'Le fond du bassin' })).toHaveAttribute('href', '/projet/onze-heures?view=editeur&ch=4');
    unmount();
    search = new URLSearchParams('view=editeur');
    render(<NovelChaptersTab />);
    expect(screen.getByText('éditeur')).toBeInTheDocument();
  });
});
