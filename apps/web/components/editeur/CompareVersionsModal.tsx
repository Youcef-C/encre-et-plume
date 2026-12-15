'use client';

// CS-5 (iter 5) Item 1 — "Comparer les versions" side-by-side modal for the editor. Two scenario
// versions rendered on the A4 sheet (VersionSheet) at A4 ratio, sourced from the review endpoint.
//
// SECURITY INVARIANT (see VersionSheet): both HTMLs come from api.getReview → selected.fromHtml /
// toHtml (or the chapter-scenario version route), which the server passes through sanitizeScenarioHtml.
// NEVER pass raw editor.getHTML() here.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AssetVersionItem } from '@encre-et-plume/shared';
import { useScrollLock } from '../../lib/useScrollLock';
import * as api from '../../lib/api';
import OnBrandSelect from '../form/OnBrandSelect';
import VersionSheet from './VersionSheet';
import { annotateCompare } from './version-compare';
import { XIcon } from '../icons';
import Parts from '../Parts';

export interface CompareVersionsModalProps {
  /** The planche whose review payload serves both HTMLs. Omit when `loadVersion` is given. */
  pageId?: string;
  /** Studio 2B — the chapter scenario has no planche: load each version's sanitized HTML directly. */
  loadVersion?: (version: number) => Promise<string | null>;
  assetId: string;
  /** Available versions (head-first not required — we sort). Only `version`/`note` are read. */
  versions: (Pick<AssetVersionItem, 'version' | 'note'> & Partial<Pick<AssetVersionItem, 'authorName' | 'createdAt'>>)[];
  headVersion: number;
  onClose: () => void;
  /** CS-20 — seed the left pane with a specific version (the card's handoff pin). Default: head-1. */
  initialFrom?: number;
  /** CS-20 — « J'ai pris connaissance »: re-pin the card to head. Absent → the action is not offered
   *  (the editor's own "Comparer les versions" has no pin to acknowledge). */
  onAcknowledge?: () => Promise<void>;
}

type Pane = { html: string | null };

export default function CompareVersionsModal({
  pageId,
  loadVersion,
  assetId,
  versions,
  headVersion,
  onClose,
  initialFrom,
  onAcknowledge,
}: CompareVersionsModalProps) {
  useScrollLock();
  // Default compare: N-1 ↔ N (the two most recent versions); CS-20 opens on the pinned version.
  const [from, setFrom] = useState(() => initialFrom ?? Math.max(1, headVersion - 1));
  const [to, setTo] = useState(headVersion);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [acknowledging, setAcknowledging] = useState(false);
  const [ackError, setAckError] = useState(false);
  const [panes, setPanes] = useState<{ from: Pane; to: Pane } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Synchronised scrolling — both panes track the same scroll offset so lines line up. `syncing` guards
  // the echo (setting B.scrollTop fires B's onScroll, which must not write back to A).
  const leftScroll = useRef<HTMLDivElement>(null);
  const rightScroll = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  const mirror = (src: HTMLDivElement | null, dst: HTMLDivElement | null) => {
    if (!src || !dst || syncing.current) return;
    syncing.current = true;
    dst.scrollTop = src.scrollTop;
    dst.scrollLeft = src.scrollLeft;
    requestAnimationFrame(() => {
      syncing.current = false;
    });
  };
  const titleId = useRef(`compare-${Math.random().toString(36).slice(2)}`).current;

  const opts = [...versions]
    .map((v) => v.version)
    .sort((a, b) => b - a);
  // Fallback so the pickers always have at least the head + default pair even before versions load.
  const versionList = opts.length > 0 ? opts : Array.from(new Set([headVersion, from])).sort((a, b) => b - a);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    let alive = true;
    setState('loading');
    const pair: Promise<[string | null, string | null]> = loadVersion
      ? Promise.all([loadVersion(from), loadVersion(to)])
      : api.getReview(pageId!, { file: assetId, from, to }).then((p) => [p.selected?.fromHtml ?? null, p.selected?.toHtml ?? null]);
    pair
      .then(([f, t]) => {
        if (!alive) return;
        setPanes({ from: { html: f }, to: { html: t } });
        setState('ready');
      })
      .catch(() => alive && setState('error'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadVersion is re-created per render; the pair is keyed by these
  }, [pageId, assetId, from, to]);

  // C8 — annotate both sanitized HTMLs with the diff (added/removed blocks + word-level runs). Only
  // when both panes have HTML; otherwise the raw single HTML is shown (unavailable note handles null).
  const annotated = useMemo(() => {
    const f = panes?.from.html ?? null;
    const t = panes?.to.html ?? null;
    if (f == null || t == null) return null;
    return annotateCompare(f, t);
  }, [panes]);

  if (typeof document === 'undefined') return null;

  // « v2, Camille, 13 juil. 2026 » + the note, so each side says what it is.
  const caption = (v: number) => {
    const row = versions.find((x) => x.version === v);
    if (!row) return null;
    const date = row.createdAt ? new Date(row.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
    return (
      <div style={{ fontSize: 11, color: 'var(--ink2)', marginTop: 4, minWidth: 0 }}>
        <Parts items={[row.authorName, date, row.note].filter((x): x is string => !!x)} />
      </div>
    );
  };

  return createPortal(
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
            Comparer les versions
          </div>
          <button ref={closeRef} type="button" aria-label="Fermer" onClick={onClose} style={closeBtn}>
            <XIcon size={18} />
          </button>
        </div>

        <div style={pickers}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <OnBrandSelect aria-label="Version à gauche" value={String(from)} onChange={(e) => setFrom(Number(e.target.value))}>
              {versionList.map((v) => (
                <option key={v} value={String(v)}>{`v${v}`}</option>
              ))}
            </OnBrandSelect>
            {caption(from)}
          </div>
          <span aria-hidden="true" style={{ fontSize: 18, color: 'var(--ink2)', fontWeight: 700 }}>
            ↔
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <OnBrandSelect aria-label="Version à droite" value={String(to)} onChange={(e) => setTo(Number(e.target.value))}>
              {versionList.map((v) => (
                <option key={v} value={String(v)}>{`v${v}`}</option>
              ))}
            </OnBrandSelect>
            {caption(to)}
          </div>
        </div>
        {state === 'ready' && annotated && !annotated.changed && (
          <div role="status" style={{ padding: '8px 18px', fontSize: 13, fontWeight: 700, borderBottom: '1px solid var(--line)' }}>
            Aucune différence
          </div>
        )}

        <div className="ep-compare-panes" style={body}>
          {state === 'error' ? (
            <div style={{ padding: 24, fontSize: 14, color: 'var(--ink2)' }}>Impossible de charger les versions.</div>
          ) : (
            <>
              <ComparePane
                scrollRef={leftScroll}
                onScroll={() => mirror(leftScroll.current, rightScroll.current)}
                loading={state === 'loading'}
                html={annotated?.from ?? panes?.from.html ?? null}
              />
              <ComparePane
                scrollRef={rightScroll}
                onScroll={() => mirror(rightScroll.current, leftScroll.current)}
                loading={state === 'loading'}
                html={annotated?.to ?? panes?.to.html ?? null}
              />
            </>
          )}
        </div>

        {/* CS-20 — the ONE action the pin adds: acknowledge the change and re-pin to head. */}
        {onAcknowledge && (
          <div style={footer}>
            {ackError && (
              <span role="alert" style={{ marginRight: 'auto', fontSize: 13, fontWeight: 700, color: 'var(--red-text)' }}>
                L&apos;enregistrement a échoué. Réessayez.
              </span>
            )}
            <button
              type="button"
              className="ep-btn-success"
              disabled={acknowledging}
              onClick={async () => {
                setAcknowledging(true);
                setAckError(false);
                try {
                  await onAcknowledge();
                  onClose();
                } catch {
                  // Keep the modal open: the pin was NOT moved, so closing would claim otherwise.
                  setAckError(true);
                } finally {
                  setAcknowledging(false);
                }
              }}
              style={acknowledgeBtn}
            >
              J’ai pris connaissance
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function ComparePane({
  loading,
  html,
  scrollRef,
  onScroll,
}: {
  loading: boolean;
  html: string | null;
  scrollRef?: React.Ref<HTMLDivElement>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
}) {
  return (
    <div className="ep-compare-pane" style={pane}>
      <div ref={scrollRef} onScroll={onScroll} style={paneScroll}>
        {loading ? (
          <div style={{ padding: 20, fontSize: 13, color: 'var(--ink2)' }}>Chargement de la version…</div>
        ) : html == null ? (
          <div style={{ padding: 20, fontSize: 13, color: 'var(--ink2)', fontStyle: 'italic' }}>
            Aperçu indisponible pour cette version.
          </div>
        ) : (
          <VersionSheet html={html} className="ep-compare-sheet" />
        )}
      </div>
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
  width: 1100,
  maxWidth: '100%',
  maxHeight: '92vh',
  background: 'var(--card)',
  border: '1px solid var(--line)',
  borderRadius: 4,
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

const pickers: React.CSSProperties = {
  flex: 'none',
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '12px 18px',
  borderBottom: '1px solid var(--line)',
  background: 'var(--paper)',
};

// Comparator layout — a plain white page split by a single centre bar (no per-pane card/shadow).
const body: React.CSSProperties = {
  flex: '1 1 auto',
  display: 'flex',
  gap: 0,
  padding: 0,
  overflow: 'auto',
  minHeight: 0,
  background: 'var(--card)',
};

const pane: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--card)',
  overflow: 'hidden',
};

const paneScroll: React.CSSProperties = {
  flex: '1 1 auto',
  overflow: 'auto',
  padding: 14,
};

const footer: React.CSSProperties = {
  flex: 'none',
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '12px 18px',
  borderTop: '1px solid var(--line)',
  background: 'var(--paper)',
};

// Layout only — the colour is the `.ep-btn-success` intent (shared button scheme).
const acknowledgeBtn: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '8px 16px',
  cursor: 'pointer',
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
