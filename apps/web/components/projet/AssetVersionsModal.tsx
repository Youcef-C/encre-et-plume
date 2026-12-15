'use client';

// CS-3 F6 — per-file version history (2026-07-13). An asset is a versioned file; this lists v1…vN
// (desc) with note + date + author, and appends a new version through the same F-10 upload pipeline
// (re-import never spawns a second asset). Proto modal chrome, Escape-dismissible.
// CS-19: a version from a member without « Fusion » is PROPOSED (the head stays); a Fusion holder
// integrates or rejects it here, and only a Fusion holder repoints the active version. Q3 (owner decision
// 2026-12-15): a planche link made without « Fusion » is proposed too, and settled here the same way.
import { useEffect, useRef, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import type { ApiError, AssetItem, AssetLinkProposalItem, AssetVersionItem } from '@encre-et-plume/shared';
import {
  getAssetVersions,
  addAssetVersion,
  setAssetActiveVersion,
  deleteAssetVersion,
  getChapterScenarioVersion,
  integrateAssetVersion,
  rejectAssetVersion,
  integrateAssetLink,
  rejectAssetLink,
} from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { PROPOSED_NOTICE, uploadAssetFile, validateAssetFile } from '../../lib/assetUpload';
import { XIcon, TrashIcon, CompareIcon } from '../icons';
import CompareVersionsModal from '../editeur/CompareVersionsModal';
import ConfirmDialog from './ConfirmDialog';
import Parts from '../Parts';

export interface AssetVersionsModalProps {
  slug: string;
  asset: AssetItem;
  // Read-only viewers (non-members) see the version history but cannot add a new version.
  readOnly?: boolean;
  // CS-18: project leader (owner, leader, co-leader) — may delete any version, not only their own.
  canManage?: boolean;
  // CS-19: the viewer holds « Fusion » — integrates / rejects proposals and picks the active version.
  canMerge?: boolean;
  onClose: () => void;
  onUpdated: (updated: AssetItem) => void;
}

const dateFr = (iso: string) =>
  new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

type UploadPhase =
  | { kind: 'idle' }
  | { kind: 'uploading'; progress: number }
  | { kind: 'saving' }
  | { kind: 'error'; message: string };

const proposed = (v: AssetVersionItem) => v.status === 'proposee';

export default function AssetVersionsModal({ slug, asset, readOnly = false, canManage = false, canMerge = false, onClose, onUpdated }: AssetVersionsModalProps) {
  useScrollLock();
  const { account } = useSession();
  const [versions, setVersions] = useState<AssetVersionItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<UploadPhase>({ kind: 'idle' });
  const [switching, setSwitching] = useState<number | null>(null); // version being made active
  const [comparing, setComparing] = useState<{ from: number; to: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [confirmReject, setConfirmReject] = useState<AssetVersionItem | null>(null);
  const [acting, setActing] = useState<number | null>(null); // proposal being integrated
  // CS-19 Q3: proposed planche links (from the asset), minus those settled by someone else meanwhile.
  const [goneLinks, setGoneLinks] = useState<string[]>([]);
  const [actingLink, setActingLink] = useState<string | null>(null);
  const [confirmRejectLink, setConfirmRejectLink] = useState<AssetLinkProposalItem | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useRef(`versions-${Math.random().toString(36).slice(2)}`).current;

  function loadVersions() {
    setLoadError(false);
    getAssetVersions(asset.id)
      .then(setVersions)
      .catch(() => setLoadError(true));
  }

  useEffect(() => {
    loadVersions();
    closeRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id]);

  async function onPick(file: File) {
    const invalid = validateAssetFile(file);
    if (invalid) {
      setPhase({ kind: 'error', message: invalid });
      return;
    }
    setPhase({ kind: 'uploading', progress: 0 });
    setNotice(null);
    try {
      const mediaId = await uploadAssetFile(file, (progress) => setPhase({ kind: 'uploading', progress }));
      setPhase({ kind: 'saving' });
      const updated = await addAssetVersion(slug, asset.id, {
        mediaId,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onUpdated(updated);
      if (updated.proposedVersion != null) setNotice(PROPOSED_NOTICE); // the head did not move
      setNote('');
      setPhase({ kind: 'idle' });
      loadVersions();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Échec de l’import. Réessayez.';
      setPhase({ kind: 'error', message: msg });
    }
  }

  async function makeActive(version: number) {
    setSwitching(version);
    try {
      const updated = await setAssetActiveVersion(asset.id, version);
      onUpdated(updated); // bubble so the card/grid/kanban badge re-derive from currentVersion
      loadVersions(); // refresh so the "Version active" badge follows the switch
    } catch {
      // Leave the list untouched; a transient failure keeps the previous active version.
    } finally {
      setSwitching(null);
      // The clicked "Rendre active" button unmounts (replaced by the "Version active" badge),
      // which would drop focus to <body> and break Escape/keyboard nav. Move focus to the
      // always-mounted Fermer button so the dialog stays keyboard-operable.
      closeRef.current?.focus();
    }
  }

  // CS-18: only scenario/texte versions have comparable content, and the server must know where to read it.
  const comparable = (asset.type === 'scenario' || asset.type === 'texte') && (asset.linkedPages.length > 0 || !!asset.chapterId);
  // CS-18 deletes integrated history only (a proposal is rejected instead), and never the last integrated one.
  const integratedCount = versions?.filter((v) => !proposed(v)).length ?? 0;
  // Deleting the active version moves the head, which is a merge: « Fusion » only.
  const canDelete = (v: AssetVersionItem) =>
    !readOnly && !proposed(v) && integratedCount > 1 && (canManage || v.authorId === account?.id) && (!v.active || canMerge);
  // The head only moves forward: a proposal older than the active version can be rejected, not integrated.
  const head = versions?.find((x) => x.active)?.version ?? asset.currentVersion;
  // An integrated version compares with the previous integrated one; a proposal with the active version
  // (what integrating it would change).
  const compareFrom = (v: AssetVersionItem, i: number) =>
    proposed(v) ? (asset.currentVersion !== v.version ? asset.currentVersion : undefined) : versions!.slice(i + 1).find((x) => !proposed(x))?.version;

  /** 404/409: someone else integrated or rejected it first — refetch, no error. Anything else reverts. */
  function settle(e: unknown, before: AssetVersionItem[] | null) {
    const status = (e as Partial<ApiError> | null)?.statusCode;
    if (status === 404 || status === 409) return loadVersions();
    setVersions(before);
    setRowError(apiErrorMessage(e, 'L’action n’a pas abouti. Réessayez.'));
  }

  async function integrate(version: number) {
    setActing(version);
    setRowError(null);
    try {
      onUpdated(await integrateAssetVersion(asset.id, version)); // the head moved: badges follow
      loadVersions();
    } catch (e) {
      settle(e, versions);
    } finally {
      setActing(null);
      closeRef.current?.focus(); // the clicked button unmounts with the proposal state
    }
  }

  async function reject(v: AssetVersionItem) {
    const before = versions;
    setConfirmReject(null);
    setRowError(null);
    setVersions((vs) => vs && vs.filter((x) => x.version !== v.version)); // optimistic
    try {
      onUpdated(await rejectAssetVersion(asset.id, v.version));
      loadVersions();
    } catch (e) {
      settle(e, before);
    }
  }

  /** Q3: 404/409 means someone else integrated or rejected the link first: drop the row, no error. */
  function settleLink(e: unknown, l: AssetLinkProposalItem) {
    const status = (e as Partial<ApiError> | null)?.statusCode;
    if (status === 404 || status === 409) return setGoneLinks((g) => [...g, l.pageId]);
    setRowError(apiErrorMessage(e, 'L’action n’a pas abouti. Réessayez.'));
  }

  async function integrateLink(l: AssetLinkProposalItem) {
    setActingLink(l.pageId);
    setRowError(null);
    try {
      onUpdated(await integrateAssetLink(asset.id, l.pageId)); // the planche now uses the file
    } catch (e) {
      settleLink(e, l);
    } finally {
      setActingLink(null);
      closeRef.current?.focus(); // the clicked button unmounts with the proposal
    }
  }

  async function rejectLink(l: AssetLinkProposalItem) {
    setConfirmRejectLink(null);
    setRowError(null);
    try {
      onUpdated(await rejectAssetLink(asset.id, l.pageId));
    } catch (e) {
      settleLink(e, l);
    }
  }

  async function removeVersion(version: number) {
    const before = versions;
    setConfirmDelete(null);
    setRowError(null);
    setVersions((vs) => vs && vs.filter((v) => v.version !== version)); // optimistic
    try {
      onUpdated(await deleteAssetVersion(asset.id, version)); // head may have been repointed: badges follow
      loadVersions();
    } catch (e) {
      setVersions(before); // restore-on-error
      setRowError(e instanceof Error ? e.message : 'La suppression a échoué. Réessayez.');
    }
  }

  const busy = phase.kind === 'uploading' || phase.kind === 'saving';
  const proposedLinks = (asset.proposedLinks ?? []).filter((l) => !goneLinks.includes(l.pageId));

  return (
    <div onMouseDown={(e) => e.target === e.currentTarget && onClose()} style={overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
        style={panel}
      >
        <div style={header}>
          <div id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase' }}>
            Versions
          </div>
          <span style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 700, marginLeft: 8, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {asset.filename}
          </span>
          <button ref={closeRef} type="button" aria-label="Fermer" onClick={onClose} style={closeBtn}>
            <XIcon size={18} />
          </button>
        </div>

        <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: 16 }}>
          {loadError ? (
            <div style={{ fontSize: 14, color: 'var(--ink2)' }}>
              Impossible de charger les versions.{' '}
              <button type="button" onClick={loadVersions} style={linkBtn}>
                Réessayer
              </button>
            </div>
          ) : versions === null ? (
            <div style={{ fontSize: 14, color: 'var(--ink2)' }}>Chargement…</div>
          ) : (
            <>
              {comparable && versions.length < 2 && (
                <div style={{ fontSize: 12, color: 'var(--ink2)', marginBottom: 10 }}>Une seule version : rien à comparer.</div>
              )}
              {rowError && (
                <div role="alert" style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, marginBottom: 10 }}>
                  {rowError}
                </div>
              )}
              {proposedLinks.length > 0 && (
                <ul aria-label="Planches proposées" style={{ listStyle: 'none', margin: '0 0 10px', padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {proposedLinks.map((l) => (
                    <li key={l.pageId} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, border: '1px solid var(--line)', borderRadius: 4, padding: '10px 12px' }}>
                      <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                        <div style={{ fontSize: 13, color: 'var(--ink)' }}>{`Proposé pour ${l.title}`}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink2)', fontWeight: 700, marginTop: 3 }}>
                          <Parts items={[l.authorName, dateFr(l.createdAt)]} />
                        </div>
                      </div>
                      <span style={pendingBadge}>En attente de fusion</span>
                      {canMerge && (
                        <button
                          type="button"
                          onClick={() => void integrateLink(l)}
                          disabled={actingLink !== null}
                          aria-label={`Intégrer le lien vers ${l.title}`}
                          className="ep-btn-success"
                          style={rowActionBtn}
                        >
                          {actingLink === l.pageId ? 'Intégration…' : 'Intégrer'}
                        </button>
                      )}
                      {(canMerge || l.authorId === account?.id) && (
                        <button
                          type="button"
                          onClick={() => setConfirmRejectLink(l)}
                          disabled={actingLink !== null}
                          aria-label={`${canMerge ? 'Rejeter' : 'Retirer'} le lien vers ${l.title}`}
                          className="ep-btn-danger-outline"
                          style={rowActionBtn}
                        >
                          {canMerge ? 'Rejeter' : 'Retirer'}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {versions.map((v, i) => {
                  const from = comparable ? compareFrom(v, i) : undefined;
                  return (
                  <li
                    key={v.version}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: 10, border: '1px solid var(--line)', borderRadius: 4, padding: '10px 12px' }}
                  >
                    <span style={versionBadge}>v{v.version}</span>
                    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                      <div style={{ fontSize: 13, color: 'var(--ink)' }}>{v.note || 'Sans note'}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink2)', fontWeight: 700, marginTop: 3 }}>
                        <Parts items={[v.authorName, dateFr(v.createdAt)]} />
                      </div>
                    </div>
                    {v.active ? (
                      <span style={activeBadge}>Version active</span>
                    ) : proposed(v) ? (
                      <span style={pendingBadge}>En attente de fusion</span>
                    ) : canMerge ? (
                      <button
                        type="button"
                        onClick={() => void makeActive(v.version)}
                        disabled={switching !== null}
                        aria-label={`Rendre active la version ${v.version}`}
                        className="ep-btn-secondary"
                        style={makeActiveBtn}
                      >
                        {switching === v.version ? 'Activation…' : 'Rendre active'}
                      </button>
                    ) : null}
                    {proposed(v) && canMerge && v.version > head && (
                      <button
                        type="button"
                        onClick={() => void integrate(v.version)}
                        disabled={acting !== null}
                        aria-label={`Intégrer la version ${v.version}`}
                        className="ep-btn-success"
                        style={rowActionBtn}
                      >
                        {acting === v.version ? 'Intégration…' : 'Intégrer'}
                      </button>
                    )}
                    {/* Rejecting is a Fusion holder's call; withdrawing their own proposal, the proposer's. */}
                    {proposed(v) && (canMerge || v.authorId === account?.id) && (
                      <button
                        type="button"
                        onClick={() => setConfirmReject(v)}
                        disabled={acting !== null}
                        aria-label={`${canMerge ? 'Rejeter' : 'Retirer'} la version ${v.version}`}
                        className="ep-btn-danger-outline"
                        style={rowActionBtn}
                      >
                        {canMerge ? 'Rejeter' : 'Retirer'}
                      </button>
                    )}
                    {from !== undefined && (
                      <button
                        type="button"
                        onClick={() => setComparing({ from, to: v.version })}
                        aria-label={`Comparer la version ${v.version} avec ${proposed(v) ? 'la version active' : 'la précédente'}`}
                        className="ep-btn-secondary"
                        style={{ ...makeActiveBtn, display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 44 }}
                      >
                        <CompareIcon size={14} /> Comparer
                      </button>
                    )}
                    {canDelete(v) && (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(v.version)}
                        aria-label={`Supprimer la version ${v.version}`}
                        className="ep-btn-danger-outline"
                        style={{ ...rowActionBtn, display: 'inline-flex', alignItems: 'center', minWidth: 44, justifyContent: 'center' }}
                      >
                        <TrashIcon size={14} />
                      </button>
                    )}
                  </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>

        {!readOnly && (
        <div style={footer}>
          <label htmlFor={`${titleId}-note`} style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink2)' }}>
            NOTE (optionnelle)
          </label>
          <input
            id={`${titleId}-note`}
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Décrivez cette version…"
            disabled={busy}
            style={noteInput}
          />
          <input
            ref={inputRef}
            type="file"
            aria-label="Choisir un fichier pour la nouvelle version"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onPick(f);
              e.target.value = '';
            }}
            style={{ display: 'none' }}
          />
          {phase.kind === 'error' && (
            <div role="alert" style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>
              {phase.message}
            </div>
          )}
          {phase.kind === 'uploading' && (
            <div
              role="progressbar"
              aria-valuenow={phase.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 700 }}
            >
              Téléversement… {phase.progress}%
            </div>
          )}
          {phase.kind === 'saving' && (
            <div style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 700 }}>Enregistrement…</div>
          )}
          {notice && (
            <div role="status" style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 700 }}>
              {notice}
            </div>
          )}
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="ep-btn-primary" style={primaryBtn}>
            {canMerge ? '＋ Nouvelle version' : '＋ Proposer une version'}
          </button>
        </div>
        )}
      </div>
      {confirmDelete !== null && (
        <ConfirmDialog
          title="Supprimer cette version ?"
          message={`La version ${confirmDelete} sera supprimée définitivement.${confirmDelete === asset.currentVersion ? ' C’est la version active : la précédente deviendra la version active.' : ''}`}
          confirmLabel="Supprimer"
          zIndex={100}
          onConfirm={() => void removeVersion(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
      {confirmReject && (
        <ConfirmDialog
          title={canMerge ? 'Rejeter cette version ?' : 'Retirer cette proposition ?'}
          message={`La version ${confirmReject.version} proposée par ${confirmReject.authorName} sera supprimée avec son fichier.`}
          confirmLabel={canMerge ? 'Rejeter' : 'Retirer'}
          zIndex={100}
          onConfirm={() => void reject(confirmReject)}
          onCancel={() => setConfirmReject(null)}
        />
      )}
      {confirmRejectLink && (
        <ConfirmDialog
          title={canMerge ? 'Rejeter ce lien ?' : 'Retirer cette proposition ?'}
          message={`${asset.filename} ne sera pas lié à « ${confirmRejectLink.title} ». Le fichier reste dans Fichiers.`}
          confirmLabel={canMerge ? 'Rejeter' : 'Retirer'}
          zIndex={100}
          onConfirm={() => void rejectLink(confirmRejectLink)}
          onCancel={() => setConfirmRejectLink(null)}
        />
      )}
      {comparing !== null && versions && (
        <CompareVersionsModal
          pageId={asset.linkedPages[0]?.id}
          loadVersion={asset.linkedPages.length === 0 && asset.chapterId ? (v) => getChapterScenarioVersion(asset.chapterId!, v).then((r) => r.html) : undefined}
          assetId={asset.id}
          versions={versions}
          headVersion={comparing.to}
          initialFrom={comparing.from}
          onClose={() => setComparing(null)}
        />
      )}
    </div>
  );
}

const overlay: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 90,
  background: 'rgba(22,19,15,.55)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

const panel: React.CSSProperties = {
  width: 480,
  maxWidth: '100%',
  maxHeight: '88vh',
  background: 'var(--card)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  boxShadow: 'none',
  overflow: 'hidden',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
};

const header: React.CSSProperties = {
  flex: 'none',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '15px 18px',
  borderBottom: '1px solid var(--line)',
};

const footer: React.CSSProperties = {
  flex: 'none',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '14px 18px',
  borderTop: '1px solid var(--line)',
  background: 'var(--paper)',
};

const versionBadge: React.CSSProperties = {
  flex: 'none',
  alignSelf: 'flex-start',
  fontSize: 12,
  fontWeight: 700,
  fontFamily: 'var(--font-mono, monospace)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '2px 8px',
  background: 'var(--card)',
};

const activeBadge: React.CSSProperties = {
  flex: 'none',
  alignSelf: 'flex-start',
  fontSize: 11,
  fontWeight: 700,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '2px 8px',
  background: 'var(--accent-soft)',
  color: 'var(--ink)',
  whiteSpace: 'nowrap',
};

// CS-19 — the proposal state is TEXT on a neutral chip (never colour-only).
const pendingBadge: React.CSSProperties = { ...activeBadge, background: 'var(--chip)' };

const makeActiveBtn: React.CSSProperties = {
  flex: 'none',
  alignSelf: 'flex-start',
  fontSize: 12,
  fontWeight: 700,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '5px 10px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
};

// Layout only: the intent class carries the colours, border included (an inline border would mute the
// danger outline). CLAUDE.md button rule.
const rowActionBtn: React.CSSProperties = { flex: 'none', alignSelf: 'flex-start', fontSize: 12, padding: '5px 10px', whiteSpace: 'nowrap', minHeight: 44 };

const noteInput: React.CSSProperties = {
  border: '1px solid var(--line)',
  borderRadius: 4,
  background: 'var(--card)',
  color: 'var(--ink)',
  padding: '9px 12px',
  fontSize: 14,
  fontFamily: 'inherit',
  boxSizing: 'border-box',
  minHeight: 44,
};

const primaryBtn: React.CSSProperties = {
  alignSelf: 'flex-start',
  fontSize: 14,
  fontWeight: 700,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '9px 16px',
  cursor: 'pointer',
  boxShadow: 'none',
  fontFamily: 'inherit',
  minHeight: 44,
};

const closeBtn: React.CSSProperties = {
  marginLeft: 'auto',
  border: 'none',
  background: 'transparent',
  color: 'var(--ink2)',
  cursor: 'pointer',
  display: 'inline-flex',
  padding: 4,
};

const linkBtn: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--red-text)',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 14,
  padding: 0,
};
