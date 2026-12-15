import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssetItem, AssetVersionItem, MediaResponse } from '@encre-et-plume/shared';

vi.mock('../lib/api', () => ({
  getAssetVersions: vi.fn(),
  addAssetVersion: vi.fn(),
  setAssetActiveVersion: vi.fn(),
  deleteAssetVersion: vi.fn(),
  integrateAssetVersion: vi.fn(),
  rejectAssetVersion: vi.fn(),
  integrateAssetLink: vi.fn(),
  rejectAssetLink: vi.fn(),
  getReview: vi.fn(),
  getChapterScenarioVersion: vi.fn(),
  requestUpload: vi.fn(),
  finalizeMedia: vi.fn(),
  getMedia: vi.fn(),
}));

vi.mock('../lib/session', () => ({ useSession: () => ({ account: { id: 'u1' } }) }));

import * as api from '../lib/api';
import AssetVersionsModal from '../components/projet/AssetVersionsModal';

const asset: AssetItem = {
  id: 'a1',
  type: 'dessin',
  filename: 'ruelle-nemu.png',
  currentVersion: 2,
  size: 2_400_000,
  thumbnailUrl: null,
  previewable: true,
  linkedPages: [],
  updatedAt: '2026-07-13T10:00:00.000Z',
};

const versions: AssetVersionItem[] = [
  {
    version: 2,
    mediaId: 'm2',
    size: 2_400_000,
    note: 'Encrage final',
    authorId: 'u1',
    authorName: 'Camille',
    createdAt: '2026-07-13T10:00:00.000Z',
    thumbnailUrl: null,
    active: true,
    status: 'integree',
  },
  {
    version: 1,
    mediaId: 'm1',
    size: 1_100_000,
    note: null,
    authorId: 'u1',
    authorName: 'Camille',
    createdAt: '2026-07-12T09:00:00.000Z',
    thumbnailUrl: null,
    active: false,
    status: 'integree',
  },
];

const readyMedia: MediaResponse = {
  id: 'm3',
  kind: 'asset',
  status: 'ready',
  visibility: 'private',
  width: 100,
  height: 100,
  variants: { orig: 'o', web: 'w', thumb: 't' },
  createdAt: '2026-07-13T11:00:00.000Z',
};

// XHR stub — resolves the PUT immediately on send().
let capturedXHR: { onload: (() => void) | null; status: number } | undefined;
const XHRMock = vi.fn().mockImplementation(function () {
  const xhr = {
    open: vi.fn(),
    setRequestHeader: vi.fn(),
    send: vi.fn().mockImplementation(function (this: { onload: (() => void) | null }) {
      queueMicrotask(() => xhr.onload?.());
    }),
    abort: vi.fn(),
    upload: { onprogress: null as ((e: Partial<ProgressEvent>) => void) | null },
    onload: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onabort: null as (() => void) | null,
    status: 200,
  };
  capturedXHR = xhr;
  return xhr;
});

describe('AssetVersionsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('XMLHttpRequest', XHRMock);
    vi.mocked(api.getAssetVersions).mockResolvedValue(versions);
    vi.mocked(api.requestUpload).mockResolvedValue({
      mediaId: 'm3',
      uploadUrl: 'https://minio.test/asset/m3.png',
      bucketKey: 'asset/m3.png',
      expiresIn: 300,
    });
    vi.mocked(api.finalizeMedia).mockResolvedValue(readyMedia);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists v1…vN with note, date and author', async () => {
    render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
    expect(await screen.findByText('v2')).toBeInTheDocument();
    expect(screen.getByText('v1')).toBeInTheDocument();
    expect(screen.getByText('Encrage final')).toBeInTheDocument();
    expect(screen.getAllByText(/Camille/).length).toBeGreaterThan(0);
  });

  it('uploads a new version ending in addAssetVersion', async () => {
    const updated: AssetItem = { ...asset, currentVersion: 3 };
    vi.mocked(api.addAssetVersion).mockResolvedValue(updated);
    const onUpdated = vi.fn();
    render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={onUpdated} />);
    await screen.findByText('v2');

    const file = new File(['x'], 'ruelle-nemu.png', { type: 'image/png' });
    const input = screen.getByLabelText('Choisir un fichier pour la nouvelle version');
    await userEvent.upload(input, file);

    await waitFor(() =>
      expect(api.addAssetVersion).toHaveBeenCalledWith(
        's1',
        'a1',
        expect.objectContaining({ mediaId: 'm3' }),
      ),
    );
    expect(onUpdated).toHaveBeenCalledWith(updated);
  });

  it('marks the active version and offers "Rendre active" only on the others', async () => {
    render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
    await screen.findByText('v2');
    // v2 is active → badge, no switch button; v1 is not → switch button, no badge.
    expect(screen.getByText('Version active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Rendre active la version 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Rendre active la version 2/ })).not.toBeInTheDocument();
  });

  it('switches the active version: calls setAssetActiveVersion, bubbles the asset, reloads the list', async () => {
    const updated: AssetItem = { ...asset, currentVersion: 1 };
    vi.mocked(api.setAssetActiveVersion).mockResolvedValue(updated);
    const onUpdated = vi.fn();
    render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={onUpdated} />);
    await screen.findByText('v2');

    await userEvent.click(screen.getByRole('button', { name: /Rendre active la version 1/ }));

    await waitFor(() => expect(api.setAssetActiveVersion).toHaveBeenCalledWith('a1', 1));
    expect(onUpdated).toHaveBeenCalledWith(updated);
    // The list is re-fetched so the active badge follows the switch.
    expect(api.getAssetVersions).toHaveBeenCalledTimes(2);
  });

  it('keeps focus inside the dialog after activating a version, so Escape still closes', async () => {
    const updated: AssetItem = { ...asset, currentVersion: 1 };
    vi.mocked(api.setAssetActiveVersion).mockResolvedValue(updated);
    // After the switch the list reloads with v1 active → v1's "Rendre active" button unmounts.
    const flipped: AssetVersionItem[] = [
      { ...versions[0], active: false },
      { ...versions[1], active: true },
    ];
    vi.mocked(api.getAssetVersions).mockResolvedValueOnce(versions).mockResolvedValue(flipped);
    const onClose = vi.fn();
    render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={onClose} onUpdated={vi.fn()} />);
    await screen.findByText('v2');

    await userEvent.click(screen.getByRole('button', { name: /Rendre active la version 1/ }));

    // The clicked row's button is replaced by the "Version active" badge…
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Rendre active la version 1/ })).not.toBeInTheDocument(),
    );
    // …but focus must stay inside the dialog, not drop to <body>.
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);

    // Escape still closes because the keydown reaches the dialog's onKeyDown.
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('read-only viewers cannot switch the active version', async () => {
    render(<AssetVersionsModal slug="s1" asset={asset} readOnly onClose={vi.fn()} onUpdated={vi.fn()} />);
    await screen.findByText('v2');
    expect(screen.getByText('Version active')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Rendre active/ })).not.toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    render(<AssetVersionsModal slug="s1" asset={asset} onClose={onClose} onUpdated={vi.fn()} />);
    await screen.findByText('v2');
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  describe('CS-18 compare + delete a version', () => {
    const scenario: AssetItem = { ...asset, type: 'scenario', filename: 'scenario.html', linkedPages: [{ id: 'p1', title: 'Ch. 1' }] };

    it('"Comparer" opens the diff between a version and its previous one', async () => {
      vi.mocked(api.getReview).mockImplementation((_p, o) =>
        Promise.resolve({ selected: { fromHtml: `<p>Avant ${o?.from}</p>`, toHtml: `<p>Après ${o?.to}</p>` } } as never),
      );
      render(<AssetVersionsModal slug="s1" asset={scenario} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      await userEvent.click(screen.getByRole('button', { name: 'Comparer la version 2 avec la précédente' }));
      await waitFor(() => expect(api.getReview).toHaveBeenCalledWith('p1', { file: 'a1', from: 1, to: 2 }));
      expect(await screen.findByText('Comparer les versions')).toBeInTheDocument();
    });

    it('the oldest version has no previous one to compare with', async () => {
      render(<AssetVersionsModal slug="s1" asset={scenario} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      expect(screen.queryByRole('button', { name: /Comparer la version 1/ })).not.toBeInTheDocument();
    });

    it('a single version disables compare with a hint', async () => {
      vi.mocked(api.getAssetVersions).mockResolvedValue([versions[1]!]);
      render(<AssetVersionsModal slug="s1" asset={scenario} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v1');
      expect(screen.getByText('Une seule version : rien à comparer.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Comparer/ })).not.toBeInTheDocument();
    });

    it('non-scenario files offer no compare', async () => {
      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      expect(screen.queryByRole('button', { name: /Comparer/ })).not.toBeInTheDocument();
    });

    it('the author deletes a version after confirming, and the list reloads', async () => {
      const updated: AssetItem = { ...asset, currentVersion: 1 };
      vi.mocked(api.deleteAssetVersion).mockResolvedValue(updated);
      const onUpdated = vi.fn();
      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={onUpdated} />);
      await screen.findByText('v2');
      await userEvent.click(screen.getByRole('button', { name: 'Supprimer la version 1' }));
      expect(api.deleteAssetVersion).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
      await waitFor(() => expect(api.deleteAssetVersion).toHaveBeenCalledWith('a1', 1));
      expect(onUpdated).toHaveBeenCalledWith(updated);
    });

    it('no trash for a member who is neither the author nor a leader, nor on the only version', async () => {
      vi.mocked(api.getAssetVersions).mockResolvedValue(versions.map((v) => ({ ...v, authorId: 'someone-else' })));
      const { unmount } = render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      expect(screen.queryByRole('button', { name: /Supprimer la version/ })).not.toBeInTheDocument();
      unmount();
      render(<AssetVersionsModal slug="s1" asset={asset} canManage canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      expect(await screen.findAllByRole('button', { name: /Supprimer la version/ })).toHaveLength(2);
    });

    // CS-19 review: deleting the ACTIVE version moves the head, a merge: « Fusion » only.
    it('an author without « Fusion » can delete an older version of theirs, not the active one', async () => {
      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      expect(screen.queryByRole('button', { name: 'Supprimer la version 2' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Supprimer la version 1' })).toBeInTheDocument();
    });

    it('a delete error is shown and the row stays', async () => {
      vi.mocked(api.deleteAssetVersion).mockRejectedValue(new Error('Impossible de supprimer la seule version du fichier.'));
      render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v2');
      await userEvent.click(screen.getByRole('button', { name: 'Supprimer la version 2' }));
      await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('seule version');
      expect(screen.getByText('v2')).toBeInTheDocument();
    });
  });
  describe('CS-19 Fusion des versions', () => {
    const proposal: AssetVersionItem = {
      version: 3, mediaId: 'm3', size: 10, note: 'Bulle recoupée', authorId: 'u2', authorName: 'Inès', createdAt: '2026-07-14T10:00:00.000Z',
      thumbnailUrl: null, active: false, status: 'proposee',
    };
    const chain = [proposal, ...versions];
    beforeEach(() => vi.mocked(api.getAssetVersions).mockResolvedValue(chain));

    it('a proposal shows its state as text, the proposer, and Intégrer / Rejeter for a « Fusion » holder only', async () => {
      const { unmount } = render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v3');
      expect(screen.getByText('En attente de fusion')).toBeInTheDocument();
      expect(screen.getByText('Bulle recoupée')).toBeInTheDocument();
      expect(screen.getByText('Inès')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Intégrer la version 3' })).toHaveClass('ep-btn-success');
      expect(screen.getByRole('button', { name: 'Rejeter la version 3' })).toHaveClass('ep-btn-danger-outline');
      // The head is only ever an integrated version: no « Rendre active » and no CS-18 trash on a proposal.
      expect(screen.queryByRole('button', { name: 'Rendre active la version 3' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Supprimer la version 3' })).not.toBeInTheDocument();
      unmount();

      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v3');
      expect(screen.getByText('En attente de fusion')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Intégrer/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Rejeter/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Rendre active/ })).not.toBeInTheDocument(); // repointing is a merge too
    });

    // CS-19 review: the head never moves backwards — an older proposal can only be rejected.
    it('a proposal older than the active version offers Rejeter but no Intégrer', async () => {
      vi.mocked(api.getAssetVersions).mockResolvedValue([
        { ...versions[0]!, version: 3, active: true },
        { ...proposal, version: 2 },
        versions[1]!,
      ]);
      render(<AssetVersionsModal slug="s1" asset={{ ...asset, currentVersion: 3 }} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v3');
      expect(screen.queryByRole('button', { name: 'Intégrer la version 2' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Rejeter la version 2' })).toBeInTheDocument();
    });

    it('the proposer without « Fusion » can withdraw their own proposal', async () => {
      vi.mocked(api.getAssetVersions).mockResolvedValue([{ ...proposal, authorId: 'u1' }, ...chain.slice(1)]);
      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Retirer la version 3' }));
      await userEvent.click(screen.getByRole('button', { name: 'Retirer' }));
      await waitFor(() => expect(api.rejectAssetVersion).toHaveBeenCalledWith('a1', 3));
    });

    it('Intégrer integrates, bubbles the new head and reloads the list', async () => {
      const updated: AssetItem = { ...asset, currentVersion: 3 };
      vi.mocked(api.integrateAssetVersion).mockResolvedValue(updated);
      const onUpdated = vi.fn();
      render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={onUpdated} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Intégrer la version 3' }));
      await waitFor(() => expect(api.integrateAssetVersion).toHaveBeenCalledWith('a1', 3));
      expect(onUpdated).toHaveBeenCalledWith(updated);
      expect(api.getAssetVersions).toHaveBeenCalledTimes(2);
    });

    it('Rejeter is two-step, then the row goes', async () => {
      vi.mocked(api.rejectAssetVersion).mockResolvedValue(asset);
      vi.mocked(api.getAssetVersions).mockResolvedValueOnce(chain).mockResolvedValue(chain.slice(1));
      render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Rejeter la version 3' }));
      expect(api.rejectAssetVersion).not.toHaveBeenCalled();
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Inès');
      await userEvent.click(screen.getByRole('button', { name: 'Rejeter' }));
      await waitFor(() => expect(api.rejectAssetVersion).toHaveBeenCalledWith('a1', 3));
      await waitFor(() => expect(screen.queryByText('v3')).not.toBeInTheDocument());
    });

    it('someone else got there first (409): the list refetches, no error is shown', async () => {
      vi.mocked(api.rejectAssetVersion).mockRejectedValue({ statusCode: 409, message: 'Cette version vient d’être intégrée ou retirée.' });
      render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Rejeter la version 3' }));
      await userEvent.click(screen.getByRole('button', { name: 'Rejeter' }));
      await waitFor(() => expect(api.getAssetVersions).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('an integrate error reverts the row and says so', async () => {
      vi.mocked(api.integrateAssetVersion).mockRejectedValue({ statusCode: 500, message: 'Erreur serveur' });
      render(<AssetVersionsModal slug="s1" asset={asset} canMerge onClose={vi.fn()} onUpdated={vi.fn()} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Intégrer la version 3' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Erreur serveur');
      expect(screen.getByText('En attente de fusion')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Intégrer la version 3' })).toBeEnabled();
    });

    it('a version saved without « Fusion » says it waits for validation', async () => {
      vi.mocked(api.addAssetVersion).mockResolvedValue({ ...asset, proposedVersion: 4 });
      render(<AssetVersionsModal slug="s1" asset={asset} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await screen.findByText('v3');
      await userEvent.upload(screen.getByLabelText('Choisir un fichier pour la nouvelle version'), new File(['x'], 'ruelle-nemu.png', { type: 'image/png' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Version proposée : en attente de validation');
    });

    it('a proposal compares against the active version (what integrating would change)', async () => {
      const scenario: AssetItem = { ...asset, type: 'scenario', filename: 'scenario.html', linkedPages: [{ id: 'p1', title: 'Ch. 1' }] };
      vi.mocked(api.getReview).mockResolvedValue({ selected: { fromHtml: '<p>a</p>', toHtml: '<p>b</p>' } } as never);
      render(<AssetVersionsModal slug="s1" asset={scenario} onClose={vi.fn()} onUpdated={vi.fn()} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Comparer la version 3 avec la version active' }));
      await waitFor(() => expect(api.getReview).toHaveBeenCalledWith('p1', { file: 'a1', from: 2, to: 3 }));
    });
  });
});

// Owner decision 2026-12-15 (Q3): a file linked to a planche without « Fusion » is a PROPOSED link, shown and settled
// here exactly like a proposed version (same chip, same Intégrer / Rejeter, same two-step confirm).
describe('AssetVersionsModal: links proposed without « Fusion » (CS-19 Q3)', () => {
  const link = { pageId: 'pg-7', title: 'Planche 7', authorId: 'u2', authorName: 'Théo', createdAt: '2026-12-15T09:00:00.000Z' };
  const proposedAsset: AssetItem = { ...asset, proposedLinks: [link] };
  const mount = (o: { canMerge?: boolean; a?: AssetItem } = {}) => {
    const onUpdated = vi.fn();
    render(<AssetVersionsModal slug="lames" asset={o.a ?? proposedAsset} canMerge={o.canMerge ?? true} onClose={vi.fn()} onUpdated={onUpdated} />);
    return onUpdated;
  };
  beforeEach(() => {
    vi.mocked(api.getAssetVersions).mockResolvedValue(versions);
  });

  it('shows the proposed planche, who proposed it, and « En attente de fusion »', async () => {
    mount();
    const row = (await screen.findByText('Proposé pour Planche 7')).closest('li') as HTMLElement;
    expect(row).toHaveTextContent('Théo');
    expect(row).toHaveTextContent('En attente de fusion');
  });

  it('a « Fusion » holder integrates it', async () => {
    const updated = { ...asset, proposedLinks: [], linkedPages: [{ id: 'pg-7', title: 'Planche 7' }] };
    vi.mocked(api.integrateAssetLink).mockResolvedValue(updated);
    const onUpdated = mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Intégrer le lien vers Planche 7' }));
    expect(api.integrateAssetLink).toHaveBeenCalledWith('a1', 'pg-7');
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updated));
  });

  it('a « Fusion » holder rejects it in two steps', async () => {
    vi.mocked(api.rejectAssetLink).mockResolvedValue({ ...asset, proposedLinks: [] });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Rejeter le lien vers Planche 7' }));
    expect(api.rejectAssetLink).not.toHaveBeenCalled();
    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent('ruelle-nemu.png ne sera pas lié à « Planche 7 ». Le fichier reste dans Fichiers.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Rejeter' }));
    expect(api.rejectAssetLink).toHaveBeenCalledWith('a1', 'pg-7');
  });

  it('the proposer without « Fusion » may withdraw it, nobody else may act', async () => {
    mount({ canMerge: false, a: { ...asset, proposedLinks: [{ ...link, authorId: 'u1' }] } });
    expect(await screen.findByRole('button', { name: 'Retirer le lien vers Planche 7' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Intégrer le lien/ })).toBeNull();
  });

  it('another member without « Fusion » sees the chip and no action', async () => {
    mount({ canMerge: false });
    expect(await screen.findByText('Proposé pour Planche 7')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /le lien vers Planche 7/ })).toBeNull();
  });

  it('still shows the proposed planches when the version list fails to load', async () => {
    vi.mocked(api.getAssetVersions).mockRejectedValue(new Error('réseau'));
    mount();
    expect(await screen.findByText('Impossible de charger les versions.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Proposé pour Planche 7')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Intégrer le lien vers Planche 7' })).toBeInTheDocument();
  });

  it('someone else settled it first (404/409): the row goes, no error', async () => {
    vi.mocked(api.integrateAssetLink).mockRejectedValue({ statusCode: 409, message: 'Cette proposition vient d’être intégrée ou retirée.' });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Intégrer le lien vers Planche 7' }));
    await waitFor(() => expect(screen.queryByText('Proposé pour Planche 7')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
