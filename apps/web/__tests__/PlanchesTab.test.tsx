// Studio rework 1B — the chemin de fer: numbering (a double spans two numbers), the « À toi » bar, the
// right-click menu and its stage / main submenus wired to the page API.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectWorkspaceResponse, WorkspacePage } from '@encre-et-plume/shared';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'me', displayName: 'Maya Chen' }, loading: false }) }));
vi.mock('../lib/api', async (actual) => ({
  buildSrcSet: (await actual<typeof import('../lib/api')>()).buildSrcSet,
  createChapter: vi.fn(),
  createPage: vi.fn(),
  deletePage: vi.fn(),
  getDecoupage: vi.fn(),
  applyDecoupage: vi.fn().mockResolvedValue({ created: 2 }),
  updatePage: vi.fn().mockResolvedValue({}),
  updatePageStage: vi.fn().mockResolvedValue({}),
  updateChapter: vi.fn().mockResolvedValue({}),
}));

const page = (o: Partial<WorkspacePage>): WorkspacePage => ({
  id: 'p', chapterId: 'c2', title: 'Planche', stage: 'scenario', kind: 'simple', position: 0, fileTags: [],
  linkedFileIds: [], linkedFiles: [], dueDate: null, labels: [], assignees: [], checklistDone: 0,
  checklistTotal: 0, commentCount: 0, openCorrectionCount: 0, openCorrectionTypes: [], createdById: 'me',
  handoff: null, scenarioUnsaved: false, ...o,
});
const MAYA = { accountId: 'me', displayName: 'Maya Chen', avatar: null };
const THEO = { accountId: 'theo', displayName: 'Théo Lambert', avatar: null, roles: [] };

const ART = (m: string) => ({ thumb: `https://signed/${m}/thumb.webp`, web: `https://signed/${m}/web.webp` });
const pages = [
  page({ id: 'a', position: 0, stage: 'valide', art: ART('a') }),
  page({ id: 'b', position: 1, stage: 'valide', fileTags: ['double'], art: ART('b') }),
  page({ id: 'c', position: 2, stage: 'encrage', assignees: [MAYA] }),
  page({ id: 'd', position: 3, stage: 'corrections', openCorrectionCount: 3 }),
];
const workspace = {
  title: 'Lame de fond',
  chapters: [
    { id: 'c1', number: 1, title: 'Le port', status: 'published', plancheCount: 8, targetPages: 8, progressPct: 100 },
    { id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 4, targetPages: 8, progressPct: 0 },
    { id: 'c3', number: 3, title: null, status: 'draft', plancheCount: 0, targetPages: 20, progressPct: 0 },
  ],
  pages,
  members: [{ ...MAYA, roles: [] }, THEO],
  viewer: { isMember: true, isOwner: true, canWrite: true, canManage: true },
} as unknown as ProjectWorkspaceResponse;

const reload = vi.fn();
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({
    slug: 'lame-de-fond', workspace, reload, chapter: workspace.chapters[1], setChapterId: vi.fn(), chapterPages: pages,
  }),
}));

import * as api from '../lib/api';
import PlanchesTab from '../components/studio/PlanchesTab';

describe('PlanchesTab (1B chemin de fer)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('« À toi » expands into the planches you hold, with stage, status, échéance and links (owner 2026-12-13)', async () => {
    render(<PlanchesTab />);
    const toggle = screen.getByRole('button', { name: /À toi/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Planches qui t’attendent' })).toBeNull();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Planches qui t’attendent' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(1); // only « c » is held by me, and validated planches never count
    const row = rows[0]!;
    expect(row).toHaveTextContent('04');
    expect(within(row).getByText('Encrage')).toBeInTheDocument();
    expect(within(row).getByText('Encrage à commencer')).toBeInTheDocument(); // the Relais status
    expect(within(row).getByText('Sans échéance')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Scénario' })).toHaveAttribute('href', '/projet/lame-de-fond/editeur/c');
    expect(within(row).getByRole('link', { name: 'Ouvrir' })).toHaveAttribute('href', '/projet/lame-de-fond/revision/c');
    expect(within(row).getByRole('link', { name: 'Planche' })).toHaveAttribute('href', '/projet/lame-de-fond/revision/c'); // the title opens it too

    // Hovering the row spotlights that planche in the strip.
    fireEvent.mouseEnter(row);
    expect(screen.getByRole('link', { name: /^Planche 04 : Encrage/ })).toHaveClass('is-spot');

    await userEvent.click(toggle);
    expect(screen.queryByRole('list', { name: 'Planches qui t’attendent' })).toBeNull();
  });

  it('numbers the strip in reading order — a double takes two numbers — and shows what is still to come', () => {
    render(<PlanchesTab />);
    expect(screen.getByRole('link', { name: /^Planche 01 : Validé/ })).toHaveAttribute('href', '/projet/lame-de-fond/revision/a');
    expect(screen.getByRole('link', { name: /^Planche 02–03 : Validé, double/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Planche 04 : Encrage, Maya/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Planche 05 : Corrections, 3 corrections/ })).toBeInTheDocument();
    expect(screen.getByText('06–08 à venir')).toBeInTheDocument();
  });

  it('draws no « à venir » cell for a chapter with no planned length', () => {
    const ch = workspace.chapters[1] as { targetPages: number | null };
    ch.targetPages = null;
    try {
      render(<PlanchesTab />);
      expect(screen.queryByText(/à venir/)).toBeNull();
    } finally {
      ch.targetPages = 8;
    }
  });

  // Owner 2026-12-15 (CS7-E15 back): the tile shows the planche's artwork, F-10 derivatives in a plain
  // lazy <img> srcset; number, badges and stage border stay on top; no artwork → the empty state.
  it('draws the linked artwork in the tile as a lazy <img> srcset, and keeps the empty state without one', () => {
    render(<PlanchesTab />);
    const tile = screen.getByRole('link', { name: /^Planche 01 : / });
    const img = tile.querySelector('img.ep-planches-art')!;
    expect(img).toHaveAttribute('src', 'https://signed/a/thumb.webp');
    expect(img).toHaveAttribute('srcset', 'https://signed/a/thumb.webp 320w, https://signed/a/web.webp 1280w');
    expect(img).toHaveAttribute('sizes');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('alt', ''); // the link's label already names the planche
    expect(tile).toHaveClass('has-art');
    expect(within(tile).getByText('01')).toBeInTheDocument(); // the number stays on top
    // The double's image spans the whole two-column tile, its fold and badge over it.
    const double = screen.getByRole('link', { name: /^Planche 02–03 : / });
    expect(double.querySelector('img.ep-planches-art')).toHaveAttribute('src', 'https://signed/b/thumb.webp');
    expect(within(double).getByText('Double')).toBeInTheDocument();
    // No artwork: no <img>, the tile keeps its hatch / flat empty state.
    const bare = screen.getByRole('link', { name: /^Planche 05 : / });
    expect(bare.querySelector('img')).toBeNull();
    expect(bare).not.toHaveClass('has-art');
  });

  it('a failed image falls back to the hatch, and refetches the workspace for fresh URLs at most once a minute', () => {
    render(<PlanchesTab />);
    const tile = screen.getByRole('link', { name: /^Planche 01 : / });
    fireEvent.error(tile.querySelector('img')!);
    // Never a blank tile: the image goes, has-art goes, the hatch shows again.
    expect(tile.querySelector('img')).toBeNull();
    expect(tile).not.toHaveClass('has-art');
    fireEvent.error(screen.getByRole('link', { name: /^Planche 02–03 : / }).querySelector('img')!);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a drawing without a web derivative offers only its thumbnail in the srcset', () => {
    pages[0] = { ...pages[0]!, art: { thumb: 'https://signed/a/thumb.webp', web: null } };
    try {
      render(<PlanchesTab />);
      const img = screen.getByRole('link', { name: /^Planche 01 : / }).querySelector('img')!;
      expect(img).toHaveAttribute('srcset', 'https://signed/a/thumb.webp 320w');
    } finally {
      pages[0] = { ...pages[0]!, art: ART('a') };
    }
  });

  // Owner 2026-12-15 (CS7-E12/E14 back): « Déplacer vers un chapitre › » lists the OTHER chapters and
  // moves the planche through the page API: the move rule is R2-5 (R2-6, the delete rule, is untouched).
  it('« Déplacer vers un chapitre » lists the other chapters and moves the planche', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Planche 04/ }), { clientX: 100, clientY: 100 });
    const row = within(screen.getByRole('menu', { name: 'Planche 04' })).getByRole('menuitem', { name: /Déplacer vers un chapitre/ });
    expect(row).toHaveTextContent('›');
    await user.click(row);
    const sub = screen.getByRole('menu', { name: 'Planche 04' });
    expect(within(sub).queryByRole('menuitem', { name: /Ch\. 2/ })).toBeNull(); // never its own chapter
    expect(within(sub).getByRole('menuitem', { name: 'Ch. 1 Le port' })).toBeInTheDocument();
    await user.click(within(sub).getByRole('menuitem', { name: 'Ch. 3' }));
    expect(api.updatePage).toHaveBeenCalledWith('c', { chapterId: 'c3' });
    expect(reload).toHaveBeenCalled();
  });

  it('the move is reachable from the keyboard: Shift+F10 on the vignette, then Enter', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    const tile = screen.getByRole('link', { name: /^Planche 04/ });
    tile.focus();
    fireEvent.keyDown(tile, { key: 'F10', shiftKey: true });
    const row = within(screen.getByRole('menu', { name: 'Planche 04' })).getByRole('menuitem', { name: /Déplacer vers un chapitre/ });
    row.focus();
    await user.keyboard('{Enter}');
    within(screen.getByRole('menu', { name: 'Planche 04' })).getByRole('menuitem', { name: 'Ch. 1 Le port' }).focus();
    await user.keyboard('{Enter}');
    expect(api.updatePage).toHaveBeenCalledWith('c', { chapterId: 'c1' });
  });

  // Redesign 1B, the « ＋ » card's menu: « Découper » lit la prose du chapitre et propose une planche par bloc.
  it('« Découper depuis le scénario du chapitre » proposes one planche per block, numbered after the last, then adds them', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDecoupage).mockResolvedValue({ blocks: ['Le quai, au matin.', 'AYA : « Il ne viendra pas. »'], revision: '5.r1' });
    render(<PlanchesTab />);
    await user.click(screen.getByRole('button', { name: '＋' }));
    expect(screen.getByText('« Découper » lit la prose du chapitre et propose une planche par bloc.')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Découper depuis le scénario du chapitre' }));

    const dialog = await screen.findByRole('dialog', { name: 'Découper le scénario' });
    expect(api.getDecoupage).toHaveBeenCalledWith('c2');
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['06 Le quai, au matin.', '07 AYA : « Il ne viendra pas. »']); // 01, 02–03, 04, 05 exist
    await user.click(within(dialog).getByRole('button', { name: 'Créer 2 planches' }));
    // The revision it showed, and one idempotency key for this dialog (a retry never cuts twice).
    expect(api.applyDecoupage).toHaveBeenCalledWith('c2', { revision: '5.r1', key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(reload).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Découper le scénario' })).toBeNull();
  });

  it('a proposal that went stale (409) says so and shows the fresh one, keeping the same key', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDecoupage)
      .mockResolvedValueOnce({ blocks: ['Le quai, au matin.'], revision: '5.r1' })
      .mockResolvedValueOnce({ blocks: ['Le quai, au matin.', 'Kenji arrive.'], revision: '5.r2' });
    vi.mocked(api.applyDecoupage).mockRejectedValueOnce({ status: 409, message: 'Le scénario a changé : relisez la proposition.' });
    render(<PlanchesTab />);
    await user.click(screen.getByRole('button', { name: '＋' }));
    await user.click(screen.getByRole('menuitem', { name: 'Découper depuis le scénario du chapitre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Découper le scénario' });
    await user.click(await within(dialog).findByRole('button', { name: 'Créer 1 planche' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le scénario a changé');
    expect(await within(dialog).findByRole('button', { name: 'Créer 2 planches' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Créer 2 planches' }));
    const [first, second] = vi.mocked(api.applyDecoupage).mock.calls;
    expect(second![1]).toEqual({ revision: '5.r2', key: first![1].key });
  });

  it('an empty chapter scenario proposes nothing and points to the scenario', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDecoupage).mockResolvedValue({ blocks: [], revision: '5.e' });
    render(<PlanchesTab />);
    await user.click(screen.getByRole('button', { name: '＋' }));
    await user.click(screen.getByRole('menuitem', { name: 'Découper depuis le scénario du chapitre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Découper le scénario' });
    expect(await within(dialog).findByText(/Le scénario du chapitre est vide/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Ouvrir le scénario' })).toHaveAttribute('href', '/projet/lame-de-fond?tab=scenario&ch=2');
    expect(within(dialog).queryByRole('button', { name: /^Créer/ })).toBeNull();
  });

  it('« À toi » lists the planches the viewer holds, with what is left to do', () => {
    render(<PlanchesTab />);
    expect(screen.getByText('1 planche à encrer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir la planche 04' })).toHaveAttribute('href', '/projet/lame-de-fond/revision/c');
  });

  it('right-click opens the planche menu; « Changer d’étape » moves it through the page API', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Planche 04/ }), { clientX: 100, clientY: 100 });
    const menu = screen.getByRole('menu', { name: 'Planche 04' });
    await user.click(within(menu).getByRole('menuitem', { name: /Changer d'étape/ }));
    await user.click(screen.getByRole('menuitem', { name: /Propre/ }));
    expect(api.updatePageStage).toHaveBeenCalledWith('c', 'propre');
    expect(reload).toHaveBeenCalled();
  });

  it('Validé is blocked while corrections are open', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Planche 05/ }), { clientX: 100, clientY: 100 });
    await user.click(screen.getByRole('menuitem', { name: /Changer d'étape/ }));
    expect(screen.getByRole('menuitem', { name: /Validé/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/3 corrections ouvertes empêchent le passage en Validé/)).toBeInTheDocument();
  });

  it('« Passer la main » hands the planche to a member', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Planche 04/ }), { clientX: 100, clientY: 100 });
    await user.click(screen.getByRole('menuitem', { name: /Passer la main/ }));
    await user.click(screen.getByRole('menuitem', { name: /Théo Lambert/ }));
    expect(api.updatePage).toHaveBeenCalledWith('c', { assigneeIds: ['theo'] });
  });

  it('the big chapter title is renamed in place from its pencil button (Enter saves, Escape cancels)', async () => {
    const user = userEvent.setup();
    render(<PlanchesTab />);
    await user.click(screen.getByRole('button', { name: 'Renommer le chapitre' }));
    const input = screen.getByRole('textbox', { name: 'Titre du chapitre' });
    expect(input).toHaveValue('La rencontre');
    await user.clear(input);
    await user.type(input, 'Le quai{Enter}');
    expect(api.updateChapter).toHaveBeenCalledWith('c2', { title: 'Le quai' });
    await user.click(screen.getByRole('button', { name: 'Renommer le chapitre' }));
    await user.type(screen.getByRole('textbox', { name: 'Titre du chapitre' }), 'xx{Escape}');
    expect(api.updateChapter).toHaveBeenCalledTimes(1);
  });
});

// Owner 2026-12-17: the collapsed rail's selected number keeps a straight red edge (the rounded corners bent it).
describe('planches mini rail', () => {
  it('squares the selected tile on the red side', () => {
    const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../components/studio/planches.css'), 'utf8') as string;
    const sel = css.match(/\.ep-planches-rail-mini-item\[aria-current='true'\] \{[^}]*\}/)?.[0] ?? '';
    expect(sel).toContain('inset 3px 0 0 var(--red)');
    expect(sel).toContain('border-top-left-radius: 0');
    expect(sel).toContain('border-bottom-left-radius: 0');
  });
});
