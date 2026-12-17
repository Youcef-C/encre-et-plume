'use client';

// Studio · Fichiers tab — 5A « Ce qui pèse » (redesign). The current chapter's sources: the current
// version of every file first (its planches', its own, the project-wide ones), the previous versions
// under it (restorable), and the project's storage on the side. Import goes through FichiersImport.
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  ASSET_KIND_META,
  ASSET_KINDS,
  chapterPageNumbers,
  type AssetHistoryItem,
  type AssetHistoryResponse,
  type AssetItem,
  type AssetKind,
  type AssetListResponse,
  type AssetSort,
  type AssetType,
  type AssetUsageResponse,
} from '@encre-et-plume/shared';
import { deleteAsset, getAssetUsage, getMediaSignedUrl, listAssetHistory, listProjectAssets, setAssetActiveVersion } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import { relativeTime } from '../../lib/notifications';
import { useSession } from '../../lib/session';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import AssetPreviewOverlay from '../projet/AssetPreviewOverlay';
import AssetVersionsModal from '../projet/AssetVersionsModal';
import ConfirmDialog from '../projet/ConfirmDialog';
import { CaretDownIcon } from '../icons';
import FichiersImport from './FichiersImport';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import './fichiers.css';

/** Pre-rework files have no kind — their CS-3 type names them. */
const TYPE_LABEL: Record<AssetType, string> = { dessin: 'Dessin', texte: 'Texte', scenario: 'Scénario', ref: 'Référence', page: 'Page' };
const kindLabel = (kind: AssetKind | null | undefined, type: AssetType) => (kind ? ASSET_KIND_META[kind].label : TYPE_LABEL[type]);
const pad = (n: number) => String(n).padStart(2, '0');
const plural = (n: number) => `${n} fichier${n > 1 ? 's' : ''}`;

export default function FichiersTab() {
  const aside = usePanelSize('fichiers-aside', 262, 200, 460); // the right column, resizable from 1280px
  const { slug, workspace, chapter, chapterPages } = useStudioProject();
  const { account } = useSession();
  const canWrite = workspace.viewer.canWrite;
  const canMerge = workspace.viewer.canMerge ?? false; // CS-19 « Fusion »: restore = repoint the head

  const [kind, setKind] = useState<AssetKind | ''>('');
  const [sort, setSort] = useState<AssetSort>('recent');
  const [page, setPage] = useState(1);
  const [histPage, setHistPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [data, setData] = useState<{ list: AssetListResponse; history: AssetHistoryResponse; usage: AssetUsageResponse } | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<AssetItem | null>(null);
  const [versionsTarget, setVersionsTarget] = useState<AssetItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AssetItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  const chapterId = chapter?.id;

  // A new chapter or filter starts both sections on their first page.
  useEffect(() => {
    setPage(1);
    setHistPage(1);
  }, [chapterId, kind, sort]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFetchError(false);
    const scope = { ...(chapterId ? { chapterId } : {}), ...(kind ? { kind } : {}) };
    Promise.all([
      listProjectAssets(slug, { ...scope, sort, page }),
      listAssetHistory(slug, { ...scope, page: histPage }),
      getAssetUsage(slug),
    ])
      .then(([list, history, usage]) => alive && setData({ list, history, usage }))
      .catch(() => alive && setFetchError(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [slug, chapterId, kind, sort, page, histPage, refreshKey]);

  // Planche number of a linked page, in the current chapter's numbering (« 07 », « 04–05 »).
  const plancheNo = useMemo(() => {
    const numbers = chapterPageNumbers(chapterPages);
    return new Map(chapterPages.map((p, i) => [p.id, numbers[i]!.from === numbers[i]!.to ? pad(numbers[i]!.from) : `${pad(numbers[i]!.from)}–${pad(numbers[i]!.to)}`]));
  }, [chapterPages]);
  const plancheOf = (links: { id: string }[]) => {
    const nos = links.map((l) => plancheNo.get(l.id)).filter((n): n is string => !!n);
    return nos.length === 0 ? '–' : nos.length === 1 ? nos[0]! : `${nos[0]} +${nos.length - 1}`;
  };
  // CS-19 Q3: a file only PROPOSED for a planche names it, marked as proposed, until a Fusion holder integrates it.
  const plancheCell = (a: AssetItem) => {
    if (a.linkedPages.length > 0 || !a.proposedLinks?.length) return plancheOf(a.linkedPages);
    const proposed = plancheOf(a.proposedLinks.map((l) => ({ id: l.pageId })));
    return proposed === '–' ? proposed : `${proposed} (proposée)`;
  };

  async function confirmDelete() {
    if (!deleteTarget) return;
    setActionError(null);
    try {
      await deleteAsset(deleteTarget.id);
      setDeleteTarget(null);
      refresh();
    } catch (e) {
      setActionError(errMsg(e, 'Échec de la suppression. Réessayez.'));
    }
  }

  async function restore(v: AssetHistoryItem) {
    setActionError(null);
    try {
      await setAssetActiveVersion(v.assetId, v.version);
      refresh();
    } catch (e) {
      setActionError(errMsg(e, 'La restauration n’a pas abouti. Réessayez.'));
    }
  }

  // A previous version has no preview route of its own — open its signed download in a new tab. The tab
  // opens synchronously (popup blockers), then follows the short-lived URL once it is signed.
  function openVersion(v: AssetHistoryItem) {
    const w = window.open('', '_blank');
    getMediaSignedUrl(v.mediaId)
      .then(({ url }) => {
        if (w) {
          w.opener = null;
          w.location.href = url;
        }
      })
      .catch(() => w?.close());
  }

  const chapterName = chapter ? (chapter.number === 0 ? 'Prologue' : `Chapitre ${chapter.number}`) : 'Tout le projet';
  const list = data?.list;
  const history = data?.history;

  return (
    <div className="ep-fichiers">
      <div className="ep-fichiers-head">
        <div className="ep-fichiers-head-title">
          <div className="ep-eyebrow">
            <Parts lead items={['Fichiers', chapterName]} />
          </div>
          <h1 className="ep-page-title" style={{ fontSize: 34 }}>
            Ce qui pèse
          </h1>
        </div>
        <div className="ep-fichiers-head-tools">
          <OnBrandSelect aria-label="Filtrer les fichiers" value={kind} onChange={(e) => setKind(e.target.value as AssetKind | '')}>
            <option value="">Filtrer : tout</option>
            {ASSET_KINDS.map((k) => (
              <option key={k} value={k}>{`Filtrer : ${ASSET_KIND_META[k].label.toLowerCase()}`}</option>
            ))}
          </OnBrandSelect>
          <OnBrandSelect aria-label="Trier les fichiers" value={sort} onChange={(e) => setSort(e.target.value as AssetSort)}>
            <option value="recent">Trier : récent</option>
            <option value="name">Trier : nom</option>
            <option value="size">Trier : poids</option>
          </OnBrandSelect>
          {canWrite && (
            <button
              type="button"
              className="ep-btn-dark ep-fichiers-import-btn"
              onClick={() => {
                setNotice(null); // a new import says only what IT did
                setImportOpen(true);
              }}
              style={{ fontSize: 12, padding: '9px 15px' }}
            >
              ＋ Importer
            </button>
          )}
        </div>
      </div>

      <div className="ep-fichiers-body">
        <div className="ep-fichiers-table" role="table" aria-label={`Fichiers, ${chapterName}`} aria-busy={loading}>
          <div role="row" className="ep-fichiers-row ep-fichiers-headrow">
            <span role="columnheader">Fichier</span>
            <span role="columnheader">Type</span>
            <span role="columnheader">Planche</span>
            <span role="columnheader">Déposé par</span>
            <span role="columnheader">Quand</span>
            <span role="columnheader">Poids</span>
            <span role="columnheader" style={{ textAlign: 'right' }}>
              Action
            </span>
          </div>

          {actionError && (
            <div role="alert" style={{ padding: '9px 18px', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
              {actionError}
            </div>
          )}
          {notice && (
            <div role="status" style={{ padding: '9px 18px', fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
              {notice}
            </div>
          )}

          {fetchError ? (
            <div style={emptyCell}>
              Impossible de charger les fichiers.{' '}
              <button type="button" onClick={refresh} className="ep-btn-compact ep-btn-compact--secondary">
                Réessayer
              </button>
            </div>
          ) : !data ? (
            <div style={emptyCell}>Chargement…</div>
          ) : (
            <>
              <Section label={<Parts items={['Version courante', plural(list!.total)]} />} hint="Ce que le chapitre utilise aujourd’hui">
                {list!.items.length === 0 && <div style={emptyCell}>{kind ? 'Aucun fichier de ce type.' : chapter ? 'Aucun fichier pour ce chapitre.' : 'Aucun fichier dans ce projet.'}</div>}
                {list!.items.map((a) => {
                  // CS-19 — versions and (Q3) planche links proposed without « Fusion », waiting to be integrated.
                  const pending = (a.pendingCount ?? 0) + (a.proposedLinks?.length ?? 0);
                  return (
                  <div
                    key={a.id}
                    role="row"
                    data-asset-card
                    className="ep-fichiers-row"
                    data-hl={!!a.openNoteCount || !!a.frozen || !!pending}
                  >
                    <Name thumb={a.thumbnailUrl} filename={a.filename} version={a.currentVersion}>
                      {!!a.openNoteCount && <Tag>{a.openNoteCount} {a.openNoteCount > 1 ? 'NOTES' : 'NOTE'}</Tag>}
                      {a.frozen && <Tag>FIGÉ</Tag>}
                      {!!pending && <Tag>{pending} {pending > 1 ? 'PROPOSITIONS' : 'PROPOSITION'}</Tag>}
                    </Name>
                    <Meta
                      type={kindLabel(a.kind, a.type)}
                      planche={plancheCell(a)}
                      by={a.uploadedBy ?? '–'}
                      when={relativeTime(a.updatedAt)}
                      size={formatBytes(a.size)}
                    />
                    <span role="cell" className="ep-fichiers-actions">
                      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" style={actionBtn} onClick={() => setPreviewTarget(a)} aria-label={`Ouvrir ${a.filename}`}>
                        Ouvrir
                      </button>
                      <OverflowMenu label={`Actions pour ${a.filename}`} triggerStyle={moreBtn} width={210}>
                        {(close) => (
                          <>
                            <MenuItem
                              onClick={() => {
                                close();
                                setVersionsTarget(a);
                              }}
                              ariaLabel={`Historique des versions de ${a.filename}`}
                            >
                              Historique des versions
                            </MenuItem>
                            {/* CS-19 Q3: a file a planche uses is taken off it by a delete: « Fusion » (server-enforced). */}
                            {canWrite && (canMerge || a.linkedPages.length === 0) && (
                              <MenuItem
                                accent
                                onClick={() => {
                                  close();
                                  setActionError(null);
                                  setDeleteTarget(a);
                                }}
                                ariaLabel={`Supprimer ${a.filename}`}
                              >
                                Supprimer
                              </MenuItem>
                            )}
                          </>
                        )}
                      </OverflowMenu>
                    </span>
                  </div>
                  );
                })}
                <Pager page={list!.page} totalPages={list!.totalPages} onPage={setPage} label="fichiers courants" />
              </Section>

              <Section label={<Parts items={['Versions précédentes', plural(history!.total)]} />} hint="Conservées 90 jours, restaurables">
                {history!.items.length === 0 && <div style={emptyCell}>Aucune version précédente.</div>}
                {history!.items.map((v, i) => (
                  <div key={`${v.assetId}-${v.version}`} role="row" data-asset-version className="ep-fichiers-row" data-hl={i % 2 === 1}>
                    <Name thumb={v.thumbnailUrl} filename={v.filename} version={v.version} />
                    <Meta type={kindLabel(v.kind, v.type)} planche={plancheOf(v.linkedPages)} by={v.authorName} when={relativeTime(v.createdAt)} size={formatBytes(v.size)} />
                    <span role="cell" className="ep-fichiers-actions">
                      <button
                        type="button"
                        className="ep-btn-compact ep-btn-compact--secondary"
                        style={actionBtn}
                        onClick={() => openVersion(v)}
                        aria-label={`Ouvrir ${v.filename} v${v.version}`}
                      >
                        Ouvrir
                      </button>
                      {canMerge && (
                        <OverflowMenu label={`Actions pour ${v.filename} v${v.version}`} triggerStyle={moreBtn} width={210}>
                          {(close) => (
                            <MenuItem
                              onClick={() => {
                                close();
                                void restore(v);
                              }}
                              ariaLabel={`Restaurer la version ${v.version} de ${v.filename}`}
                            >
                              Restaurer cette version
                            </MenuItem>
                          )}
                        </OverflowMenu>
                      )}
                    </span>
                  </div>
                ))}
                <Pager page={history!.page} totalPages={history!.totalPages} onPage={setHistPage} label="versions précédentes" />
              </Section>
            </>
          )}
        </div>

        <aside className="ep-fichiers-aside" aria-label="Espace et règles" style={{ '--fichiers-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1280} />
          <Usage usage={data?.usage ?? null} />
          <div className="ep-fichiers-rules" style={{ background: 'var(--surface)', borderRadius: 4, padding: 16 }}>
            <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700, marginBottom: 11 }}>
              Règles
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
              <span>Le fichier de la version courante est celui que le lecteur verra à la publication.</span>
              <span>Remplacer un encrage crée une version, ne l&apos;écrase pas.</span>
              <span>
                Seul le rôle <b style={{ color: 'var(--ink)' }}>dessin</b> peut déposer un encrage.
              </span>
            </div>
          </div>
        </aside>
      </div>

      {importOpen && (
        <FichiersImport
          slug={slug}
          chapter={chapter}
          chapterPages={chapterPages}
          meId={account?.id ?? null}
          onImported={(proposedNotice) => {
            if (proposedNotice) setNotice(proposedNotice); // one proposed file in the batch is enough
            refresh();
          }}
          onClose={() => setImportOpen(false)}
        />
      )}
      {previewTarget && (
        <AssetPreviewOverlay
          assetId={previewTarget.id}
          filename={previewTarget.filename}
          version={previewTarget.currentVersion}
          correctionsHref={
            (previewTarget.type === 'dessin' || previewTarget.type === 'page') && previewTarget.linkedPages.length > 0
              ? `/projet/${slug}/revision/${previewTarget.linkedPages[0]!.id}`
              : undefined
          }
          onClose={() => setPreviewTarget(null)}
        />
      )}
      {versionsTarget && (
        <AssetVersionsModal
          slug={slug}
          canManage={workspace.viewer.canManage}
          canMerge={canMerge}
          asset={versionsTarget}
          readOnly={!canWrite}
          onClose={() => setVersionsTarget(null)}
          onUpdated={(updated) => {
            setVersionsTarget(updated);
            refresh();
          }}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Supprimer le fichier ?"
          message={actionError ?? `« ${deleteTarget.filename} » et tout son historique de versions seront supprimés.`}
          confirmLabel="Supprimer"
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            setDeleteTarget(null);
            setActionError(null);
          }}
        />
      )}
    </div>
  );
}

function errMsg(e: unknown, fallback: string): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) || fallback : fallback;
}

/** A version section (owner, task 28): its whole header row folds/unfolds its rows, open at first; folded,
 *  the header still names the section and counts its files. */
function Section({ label, hint, children }: { label: React.ReactNode; hint: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  return (
    <>
      <div role="row" className="ep-fichiers-group">
        <span role="cell" className="ep-fichiers-group-cell">
          <button type="button" className="ep-fichiers-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
            <CaretDownIcon size={14} />
            <span>{label}</span>
            <span className="ep-fichiers-group-hint">{hint}</span>
          </button>
        </span>
      </div>
      <div role="rowgroup" id={bodyId} hidden={!open}>
        {children}
      </div>
    </>
  );
}

function Name({ thumb, filename, version, children }: { thumb: string | null; filename: string; version: number; children?: React.ReactNode }) {
  return (
    <span role="cell" className="ep-fichiers-name">
      {thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumb} alt="" style={{ ...thumbBox, objectFit: 'cover' }} />
      ) : (
        <span aria-hidden="true" style={{ ...thumbBox, backgroundImage: 'var(--hatch-fill)' }} />
      )}
      <span style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
        <b style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={filename}>
          {filename}
        </b>
        <span style={{ fontSize: 11, color: 'var(--muted2)', flex: '0 0 auto' }}>v{version}</span>
        {children}
      </span>
    </span>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span style={{ fontSize: 9, fontWeight: 700, background: 'var(--red)', color: '#fff', padding: '2px 6px', flex: '0 0 auto', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  );
}

function Meta({ type, planche, by, when, size }: { type: string; planche: string; by: string; when: string; size: string }) {
  return (
    <span className="ep-fichiers-meta">
      <span role="cell" style={{ fontSize: 12, color: 'var(--muted)' }}>
        {type}
      </span>
      <span role="cell" className="ep-fichiers-planche" data-empty={planche === '–'} style={{ fontFamily: 'var(--font-display)', fontSize: 14 }}>
        {planche}
      </span>
      <span role="cell" style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {by}
      </span>
      <span role="cell" style={{ fontSize: 12, color: 'var(--muted2)' }}>
        {when}
      </span>
      <span role="cell" style={{ fontSize: 12, color: 'var(--muted2)' }}>
        {size}
      </span>
    </span>
  );
}

function Pager({ page, totalPages, onPage, label }: { page: number; totalPages: number; onPage: (p: number) => void; label: string }) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label={`Pages des ${label}`} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center', padding: '10px 18px', borderBottom: '1px solid var(--line)' }}>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ‹ Précédent
      </button>
      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
        Page {page} / {totalPages}
      </span>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
        Suivant ›
      </button>
    </nav>
  );
}

/** « Espace du projet » — near-black in both frames → the bar tokens, never --ink (which flips in dark). */
function Usage({ usage }: { usage: AssetUsageResponse | null }) {
  const b = usage?.byKind ?? {};
  const used = usage?.usedBytes ?? 0;
  const quota = usage?.quotaBytes ?? 1;
  const encrage = b.encrage ?? 0;
  const nemu = b.nemu ?? 0;
  const textes = (b.scenario ?? 0) + (b.annotations ?? 0) + (b.texte ?? 0);
  const autres = used - encrage - nemu - textes;
  const line = (label: string, bytes: number) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--bar-muted)' }}>
      <span>{label}</span>
      <span>{formatBytes(bytes)}</span>
    </div>
  );
  return (
    <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 16 }}>
      <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700, marginBottom: 12 }}>
        Espace du projet
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Utilisé</span>
          <b>
            {formatBytes(used)} / {Math.round(quota / 1024 ** 3)} Go
          </b>
        </div>
        <div style={{ height: 3, background: 'var(--bar-line)' }} aria-hidden="true">
          <div style={{ height: '100%', width: `${Math.min(100, (used / quota) * 100)}%`, background: 'var(--red)' }} />
        </div>
        {line('Encrage', encrage)}
        {line('Nemu', nemu)}
        {line('Textes & PDF', textes)}
        {autres > 0 && line('Autres', autres)}
      </div>
    </div>
  );
}

const emptyCell: React.CSSProperties = { padding: '16px 18px', fontSize: 13, color: 'var(--muted)', borderBottom: '1px solid var(--line)' };
const thumbBox: React.CSSProperties = {
  width: 30,
  height: 40,
  background: 'var(--thumb)',
  border: '1px solid var(--line)',
  flex: '0 0 auto',
  display: 'block',
};
const actionBtn: React.CSSProperties = { fontSize: 11, padding: '6px 11px', minHeight: 30 };
const moreBtn: React.CSSProperties = { fontSize: 11, fontWeight: 700, padding: '6px 10px', minWidth: 32, minHeight: 30 };
