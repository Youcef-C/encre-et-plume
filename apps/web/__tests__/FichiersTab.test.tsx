// Studio 5A « Ce qui pèse » — the chapter's files in two groups (current / previous), the row data
// (type, planche number, tags), the storage card, and the import modal's type → destination mapping.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssetHistoryResponse, AssetItem, AssetListResponse, AssetUsageResponse, ProjectWorkspaceResponse, WorkspacePage } from '@encre-et-plume/shared';

vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'me', displayName: 'Maya Chen' }, loading: false }) }));

const asset = (o: Partial<AssetItem>): AssetItem => ({
  id: 'a', type: 'dessin', filename: 'f.png', currentVersion: 1, size: 1000, thumbnailUrl: null, previewable: true,
  linkedPages: [], updatedAt: new Date().toISOString(), kind: null, chapterId: null, openNoteCount: 0, frozen: false,
  uploadedBy: 'Maya', ...o,
});
const list: AssetListResponse = {
  items: [
    asset({ id: 'enc', filename: 'P02_encrage.psd', kind: 'encrage', currentVersion: 5, linkedPages: [{ id: 'p2', title: 'Il ne viendra pas' }] }),
    asset({ id: 'ann', filename: 'P01_corrections.pdf', kind: 'annotations', type: 'texte', openNoteCount: 3, linkedPages: [{ id: 'p1', title: 'x' }], uploadedBy: 'Théo' }),
    asset({ id: 'scn', filename: 'CH2_scenario.docx', kind: 'scenario', type: 'scenario', frozen: true }),
    asset({ id: 'old', filename: 'notes.txt', type: 'texte', pendingCount: 2 }),
  ],
  total: 4, page: 1, pageSize: 24, totalPages: 1,
};
const history: AssetHistoryResponse = {
  items: [{ assetId: 'enc', filename: 'P02_encrage.psd', type: 'dessin', kind: 'encrage', version: 4, mediaId: 'm4', size: 900, authorName: 'Maya', createdAt: new Date().toISOString(), thumbnailUrl: null, linkedPages: [{ id: 'p2', title: 'x' }] }],
  total: 1, page: 1, pageSize: 24, totalPages: 1,
};
const usage: AssetUsageResponse = { usedBytes: 3 * 1024 ** 2, quotaBytes: 5 * 1024 ** 3, byKind: { encrage: 2 * 1024 ** 2, nemu: 0, scenario: 1024 ** 2 } };

vi.mock('../lib/api', () => ({
  listProjectAssets: vi.fn(() => Promise.resolve(list)),
  listAssetHistory: vi.fn(() => Promise.resolve(history)),
  getAssetUsage: vi.fn(() => Promise.resolve(usage)),
  deleteAsset: vi.fn().mockResolvedValue(undefined),
  setAssetActiveVersion: vi.fn().mockResolvedValue({}),
  getMediaSignedUrl: vi.fn(),
  createProjectAsset: vi.fn().mockResolvedValue({}),
  createProjectAssetFromUrl: vi.fn().mockResolvedValue({}),
  addAssetVersion: vi.fn().mockResolvedValue({}),
  requestUpload: vi.fn().mockResolvedValue({ mediaId: 'm9', uploadUrl: 'https://s3/put' }),
  finalizeMedia: vi.fn().mockResolvedValue({ id: 'm9', status: 'ready' }),
  getMedia: vi.fn(),
}));

const page = (o: Partial<WorkspacePage>): WorkspacePage => ({
  id: 'p', chapterId: 'c2', title: 'Planche', stage: 'scenario', kind: 'simple', position: 0, fileTags: [],
  linkedFileIds: [], linkedFiles: [], dueDate: null, labels: [], assignees: [], checklistDone: 0,
  checklistTotal: 0, commentCount: 0, openCorrectionCount: 0, openCorrectionTypes: [], createdById: 'me',
  handoff: null, scenarioUnsaved: false, ...o,
});
const pages = [page({ id: 'p1', position: 0, title: 'Le quai' }), page({ id: 'p2', position: 1, title: 'Il ne viendra pas', assignees: [{ accountId: 'me', displayName: 'Maya', avatar: null }] })];
const chapter = { id: 'c2', number: 2, title: 'La rencontre', status: 'draft', plancheCount: 2, targetPages: 8, progressPct: 0 };
let canWrite = true;
let canMerge = true;
const workspace = () => ({ chapters: [chapter], pages, viewer: { isMember: true, isOwner: true, canWrite, canManage: true, canMerge } }) as unknown as ProjectWorkspaceResponse;
vi.mock('../components/studio/StudioProject', () => ({
  useStudioProject: () => ({ slug: 'lame-de-fond', workspace: workspace(), reload: vi.fn(), chapter, setChapterId: vi.fn(), chapterPages: pages }),
}));

// The presigned PUT goes through XHR — answer it at once.
class FakeXhr {
  status = 200;
  upload = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  open() {}
  setRequestHeader() {}
  send() {
    setTimeout(() => this.onload?.(), 0);
  }
}
vi.stubGlobal('XMLHttpRequest', FakeXhr);

import * as api from '../lib/api';
import FichiersTab from '../components/studio/FichiersTab';

// A group row (« Version courante » + its count, two parts of one line).
const groupRow = async (label: string) => (await screen.findByText(label)).closest('[role="row"]');

describe('FichiersTab (5A « Ce qui pèse »)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canWrite = true;
    canMerge = true;
  });

  it('lists the chapter’s current files then the previous versions, with type, planche, tags and storage', async () => {
    render(<FichiersTab />);
    expect(screen.getByText('Fichiers').closest('.ep-eyebrow')).toHaveTextContent('Fichiers Chapitre 2');
    expect(screen.getByRole('heading', { name: 'Ce qui pèse' })).toBeInTheDocument();
    expect(await groupRow('Version courante')).toHaveTextContent('Version courante 4 fichiers');
    expect(api.listProjectAssets).toHaveBeenCalledWith('lame-de-fond', expect.objectContaining({ chapterId: 'c2', sort: 'recent' }));
    expect(api.listAssetHistory).toHaveBeenCalledWith('lame-de-fond', expect.objectContaining({ chapterId: 'c2' }));
    expect(await groupRow('Versions précédentes')).toHaveTextContent('Versions précédentes 1 fichier');
    expect(within(screen.getByRole('complementary', { name: 'Espace et règles' })).getByRole('separator', { name: 'Redimensionner la colonne de droite' })).toHaveAttribute('aria-valuenow', '262');

    const rows = screen.getAllByRole('row').filter((r) => r.hasAttribute('data-asset-card'));
    expect(within(rows[0]!).getByText('Encrage')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('02')).toBeInTheDocument(); // planche number in the chapter's numbering
    expect(within(rows[1]!).getByText('3 NOTES')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Théo')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('FIGÉ')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('–')).toBeInTheDocument(); // a chapter file sits on no planche
    expect(within(rows[3]!).getByText('Texte')).toBeInTheDocument(); // pre-rework file → its type
    expect(within(rows[3]!).getByText('2 PROPOSITIONS')).toBeInTheDocument(); // CS-19: waiting for a Fusion holder
    expect(within(rows[0]!).queryByText(/PROPOSITION/)).not.toBeInTheDocument();

    const prev = screen.getAllByRole('row').find((r) => r.hasAttribute('data-asset-version'))!;
    expect(within(prev).getByText('v4')).toBeInTheDocument();

    expect(screen.getByText('Espace du projet')).toBeInTheDocument();
    expect(screen.getByText('3,0 Mo / 5 Go')).toBeInTheDocument();
    expect(screen.getByText(/Seul le rôle/)).toBeInTheDocument();
  });

  it('CS-19 Q3: a file proposed for a planche counts as a proposal and names that planche as proposed', async () => {
    vi.mocked(api.listProjectAssets).mockResolvedValueOnce({
      ...list,
      items: [asset({ id: 'new', filename: 'P01_encrage_b.png', kind: 'encrage', proposedLinks: [{ pageId: 'p1', title: 'Le quai', authorId: 'u2', authorName: 'Théo', createdAt: new Date().toISOString() }] })],
      total: 1,
    });
    render(<FichiersTab />);
    const row = await screen.findByText('P01_encrage_b.png').then((el) => el.closest('[role="row"]') as HTMLElement);
    expect(within(row).getByText('1 PROPOSITION')).toBeInTheDocument();
    expect(within(row).getByText('01 (proposée)')).toBeInTheDocument();
  });

  it('« Filtrer » re-queries by kind', async () => {
    render(<FichiersTab />);
    expect(await groupRow('Version courante')).toHaveTextContent('Version courante 4 fichiers');
    await userEvent.click(screen.getByRole('combobox', { name: 'Filtrer les fichiers' }));
    await userEvent.click(screen.getByRole('option', { name: 'Filtrer : nemu' }));
    await waitFor(() => expect(api.listProjectAssets).toHaveBeenLastCalledWith('lame-de-fond', expect.objectContaining({ kind: 'nemu' })));
  });

  it('« Restaurer cette version » repoints the file to that version', async () => {
    render(<FichiersTab />);
    expect(await groupRow('Versions précédentes')).toHaveTextContent('Versions précédentes 1 fichier');
    await userEvent.click(screen.getByRole('button', { name: 'Actions pour P02_encrage.psd v4' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Restaurer la version 4 de P02_encrage.psd' }));
    expect(api.setAssetActiveVersion).toHaveBeenCalledWith('enc', 4);
  });

  // CS-19 — repointing the head IS a merge: only a « Fusion » holder restores.
  it('a member without « Fusion » cannot restore a previous version', async () => {
    canMerge = false;
    render(<FichiersTab />);
    expect(await groupRow('Versions précédentes')).toHaveTextContent('Versions précédentes 1 fichier');
    expect(screen.queryByRole('button', { name: 'Actions pour P02_encrage.psd v4' })).not.toBeInTheDocument();
  });

  // CS-19 Q3 fix round 1: deleting a file a planche uses takes it off the planche, so it needs « Fusion » (server-enforced).
  it('without « Fusion », « Supprimer » is offered only on files no planche uses', async () => {
    canMerge = false;
    render(<FichiersTab />);
    expect(await groupRow('Version courante')).toHaveTextContent('Version courante 4 fichiers');
    await userEvent.click(screen.getByRole('button', { name: 'Actions pour P02_encrage.psd' }));
    expect(screen.queryByRole('menuitem', { name: /Supprimer/ })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Actions pour notes.txt' }));
    expect(screen.getByRole('menuitem', { name: 'Supprimer notes.txt' })).toBeInTheDocument();
  });

  it('a reader sees no « Importer » and no destructive action', async () => {
    canWrite = false;
    render(<FichiersTab />);
    expect(await groupRow('Version courante')).toHaveTextContent('Version courante 4 fichiers');
    expect(screen.queryByRole('button', { name: '＋ Importer' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Actions pour P02_encrage.psd' }));
    expect(screen.queryByRole('menuitem', { name: /Supprimer/ })).not.toBeInTheDocument();
  });

  // Owner (task 28, item 6): each version section is collapsible from its whole header, and the header
  // stands apart from the rows (the design system's table head: --paper fill, 2px ink rule).
  it('a section header folds and unfolds only its own rows, keeping its name and count', async () => {
    render(<FichiersTab />);
    await groupRow('Versions précédentes');
    const prevHead = screen.getByRole('button', { name: /^Versions précédentes 1 fichier/ });
    const currentHead = screen.getByRole('button', { name: /^Version courante 4 fichiers/ });
    for (const head of [prevHead, currentHead]) expect(head).toHaveAttribute('aria-expanded', 'true'); // all open at first
    const body = document.getElementById(prevHead.getAttribute('aria-controls')!)!;
    const prevRow = screen.getAllByRole('row').find((r) => r.hasAttribute('data-asset-version'))!;
    expect(body).toContainElement(prevRow);

    await userEvent.click(prevHead);
    expect(prevHead).toHaveAttribute('aria-expanded', 'false');
    expect(prevRow).not.toBeVisible();
    expect(prevHead).toHaveTextContent('Versions précédentes 1 fichier'); // still named and counted
    expect(screen.getAllByRole('row').find((r) => r.hasAttribute('data-asset-card'))).toBeVisible(); // the other section stays

    prevHead.focus();
    await userEvent.keyboard('{Enter}'); // a real button: the keyboard opens it again
    expect(prevHead).toHaveAttribute('aria-expanded', 'true');
    expect(prevRow).toBeVisible();
  });

  it('a section header takes the table-head treatment (paper fill, 2px ink rule)', () => {
    const css = readFileSync(join(__dirname, '../components/studio/fichiers.css'), 'utf8');
    const at = css.indexOf('.ep-fichiers-group {');
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toMatch(/background: var\(--paper\);/);
    expect(rule).toMatch(/border-bottom: 2px solid var\(--ink\);/);
  });

  describe('« Importer des fichiers »', () => {
    async function openImport() {
      render(<FichiersTab />);
      expect(await groupRow('Version courante')).toHaveTextContent('Version courante 4 fichiers');
      await userEvent.click(screen.getByRole('button', { name: '＋ Importer' }));
      return screen.getByRole('dialog', { name: 'Importer des fichiers' });
    }

    it('a planche type attaches to the chosen planche (the one I hold by default)', async () => {
      const dialog = await openImport();
      expect(within(dialog).getByRole('radio', { name: 'Encrage' })).toBeChecked();
      expect(within(dialog).getByRole('combobox', { name: 'Planche' })).toHaveTextContent('Planche 02 : Il ne viendra pas');
      expect(within(dialog).getByText(/Format imposé pour les types « planche »/)).toBeInTheDocument();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['x'], 'P02.png', { type: 'image/png' }));
      // An encrage already exists on that planche → « Remplacer » is offered (v5 → v6); unchecked → a new file.
      await within(dialog).findByText('(v5 → v6)');
      await userEvent.click(within(dialog).getByRole('checkbox', { name: /Remplacer la version courante/ }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      await waitFor(() =>
        expect(api.createProjectAsset).toHaveBeenCalledWith('lame-de-fond', { mediaId: 'm9', filename: 'P02.png', kind: 'encrage', pageId: 'p2' }),
      );
    });

    it('« Remplacer la version courante » versions the existing file instead of adding one', async () => {
      const dialog = await openImport();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['x'], 'P02.png', { type: 'image/png' }));
      await within(dialog).findByText('(v5 → v6)');
      expect(within(dialog).getByRole('checkbox', { name: /Remplacer la version courante/ })).toBeChecked();
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Prévenir le groupe' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      await waitFor(() => expect(api.addAssetVersion).toHaveBeenCalledWith('lame-de-fond', 'enc', { mediaId: 'm9', notifyGroup: true }));
      expect(api.createProjectAsset).not.toHaveBeenCalled();
    });

    it('CS-19: a version imported without « Fusion » says it waits for validation', async () => {
      vi.mocked(api.addAssetVersion).mockResolvedValueOnce({ ...list.items[0]!, proposedVersion: 6 });
      const dialog = await openImport();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['x'], 'P02.png', { type: 'image/png' }));
      await within(dialog).findByText('(v5 → v6)');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Version proposée : en attente de validation');
    });

    // Owner decision 2026-12-15 (Q3): a NEW file for a planche, imported without « Fusion », is only proposed for it.
    it('CS-19 Q3: a new file proposed for the planche says it waits for validation', async () => {
      vi.mocked(api.createProjectAsset).mockResolvedValueOnce(
        asset({ id: 'new', filename: 'P02.png', kind: 'encrage', proposedLinks: [{ pageId: 'p2', title: 'Il ne viendra pas', authorId: 'me', authorName: 'Maya', createdAt: new Date().toISOString() }] }),
      );
      const dialog = await openImport();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['x'], 'P02.png', { type: 'image/png' }));
      await within(dialog).findByText('(v5 → v6)');
      await userEvent.click(within(dialog).getByRole('checkbox', { name: /Remplacer la version courante/ }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Fichier proposé pour la planche : en attente de validation');
    });

    it('CS-19: in a multi-file import, one proposed file is enough for the notice', async () => {
      vi.mocked(api.createProjectAsset).mockResolvedValueOnce({ ...list.items[0]!, proposedVersion: 6 }).mockResolvedValueOnce(list.items[1]!);
      const dialog = await openImport();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), [
        new File(['x'], 'P02.png', { type: 'image/png' }),
        new File(['y'], 'P02-bis.png', { type: 'image/png' }),
      ]);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 2 fichiers' }));
      await waitFor(() => expect(api.createProjectAsset).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole('status')).toHaveTextContent('Version proposée : en attente de validation');
    });

    it('a chapter type attaches to the chapter, a project type to nothing', async () => {
      const dialog = await openImport();
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Références' }));
      expect(within(dialog).getByText('Ch. 2 entier')).toBeInTheDocument();
      expect(within(dialog).queryByText(/Format imposé/)).not.toBeInTheDocument();
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['x'], 'ref.pdf', { type: 'application/pdf' }));
      // References start unchecked (a chapter keeps many) → a NEW file.
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      await waitFor(() =>
        expect(api.createProjectAsset).toHaveBeenCalledWith('lame-de-fond', { mediaId: 'm9', filename: 'ref.pdf', kind: 'references', chapterId: 'c2' }),
      );

      const again = await (async () => {
        await userEvent.click(screen.getByRole('button', { name: '＋ Importer' }));
        return screen.getByRole('dialog', { name: 'Importer des fichiers' });
      })();
      await userEvent.click(within(again).getByRole('radio', { name: 'Ressource' }));
      expect(within(again).getByText('Tout le projet')).toBeInTheDocument();
      await userEvent.upload(within(again).getByLabelText('Fichiers à importer'), new File(['x'], 'trames.png', { type: 'image/png' }));
      await userEvent.click(within(again).getByRole('button', { name: 'Importer 1 fichier' }));
      await waitFor(() =>
        expect(api.createProjectAsset).toHaveBeenLastCalledWith('lame-de-fond', { mediaId: 'm9', filename: 'trames.png', kind: 'ressource' }),
      );
    });

    it('CS-3 « Depuis un lien »: imports a URL into the same destination, nothing uploaded', async () => {
      const dialog = await openImport();
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Références' }));
      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Depuis un lien' }), 'https://exemple.fr/decor.png');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      await waitFor(() =>
        expect(api.createProjectAssetFromUrl).toHaveBeenCalledWith('lame-de-fond', { url: 'https://exemple.fr/decor.png', kind: 'references', chapterId: 'c2' }),
      );
      expect(api.requestUpload).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Importer des fichiers' })).not.toBeInTheDocument());
    });

    it('CS-3 « Depuis un lien »: a refused link stays in the dialog with the server message', async () => {
      vi.mocked(api.createProjectAssetFromUrl).mockRejectedValueOnce({ statusCode: 400, message: 'Format non pris en charge', error: 'Bad Request' });
      const dialog = await openImport();
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Ressource' }));
      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Depuis un lien' }), 'https://exemple.fr/archive.zip');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Format non pris en charge');
      expect(within(dialog).getByRole('textbox', { name: 'Depuis un lien' })).toHaveValue('https://exemple.fr/archive.zip');
    });

    it('rejects an unsupported file inline before any upload', async () => {
      const dialog = await openImport();
      await userEvent
        .setup({ applyAccept: false })
        .upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['MZ'], 'malware.exe', { type: 'application/octet-stream' }));
      expect(within(dialog).getByRole('alert')).toHaveTextContent(/Format non pris en charge/);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importer 1 fichier' }));
      expect(api.requestUpload).not.toHaveBeenCalled();
      // A second pick ADDS to the list (the input's live FileList is emptied after each pick).
      await userEvent.click(within(dialog).getByRole('button', { name: 'Retirer malware.exe' }));
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['a'], 'a.png', { type: 'image/png' }));
      await userEvent.upload(within(dialog).getByLabelText('Fichiers à importer'), new File(['b'], 'b.png', { type: 'image/png' }));
      expect(within(dialog).getByText('a.png')).toBeInTheDocument();
      expect(within(dialog).getByText('b.png')).toBeInTheDocument();
    });
  });
});
