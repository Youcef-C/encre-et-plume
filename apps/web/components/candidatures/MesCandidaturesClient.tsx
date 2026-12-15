'use client';

// MC-6 — "Mes candidatures" (route /mes-candidatures). Replica of redesign P11 (Plateforme -
// Ecrans.dc.html, MES CANDIDATURES): eyebrow + title + « ‹ Retour aux appels », the status chips,
// the list panel (hatch thumb · title / « owner · cherche … » / « Envoyée le … » · badge · actions,
// « N candidatures sur M » foot) and the « Vos chiffres » aside. « Retirer » opens the drawn confirm
// dialog; « Modifier » reopens the pre-filled ApplyCallModal. Kept beyond the drawing (real features,
// recorded deviations): « Voir » (read-only detail) and « Voir l'appel » on every row, « Retirer » on
// accepted rows (MC-6 amendment). « Ouvrir le projet » is not drawn: a row carries no project link.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import type {
  ApplicationSample,
  CallCard,
  CallDirection,
  CreatorRole,
  MyApplicationRow,
  MyApplicationsResponse,
  MyApplicationsStatusFilter,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { useMessaging } from '../../lib/messaging';
import { useScrollLock } from '../../lib/useScrollLock';
import * as api from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useInfiniteScroll } from '../../lib/useInfiniteScroll';
import StatusBadge from './StatusBadge';
import ApplicationDetailModal, { quoted } from './ApplicationDetailModal';
import ApplyCallModal from '../appels/ApplyCallModal';
import {
  ModalHeader,
  bodyStyle,
  errText,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
} from '../appels/modalShell';
import './candidatures.css';
import Parts from '../Parts';

type Screen = 'loading' | 'ready' | 'empty' | 'error';

// The edit modal's header line — the board's direction wording, sentence-case.
const DIRECTION_LABEL: Record<CallDirection, string> = {
  writerSeeksIllustrator: 'Scénario cherche dessin',
  illustratorSeeksWriter: 'Dessin cherche scénario',
};

// « Théo Lambert · cherche dessin »: what the call sought from this applicant — the applied-as role
// when known (it disambiguates a multi-role call), else the call's direction.
const SEEKS: Record<CreatorRole, string> = { dessinateur: 'dessin', scenariste: 'scénario' };
const DIRECTION_SEEKS: Record<CallDirection, CreatorRole> = {
  writerSeeksIllustrator: 'dessinateur',
  illustratorSeeksWriter: 'scenariste',
};

const CHIPS: { key: MyApplicationsStatusFilter; label: string }[] = [
  { key: 'all', label: 'Toutes' },
  { key: 'pending', label: 'En attente' },
  { key: 'accepted', label: 'Acceptées' },
  { key: 'rejected', label: 'Refusées' },
];

const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });

const STALE_MS = 30 * 86_400_000;
const isStale = (a: MyApplicationRow) => Date.now() - new Date(a.createdAt).getTime() > STALE_MS;

// Row action — the redesign's 11px line-outlined button; color via .ep-btn-compact--<intent>.
const rowBtn: React.CSSProperties = {
  fontSize: 11,
  padding: '7px 11px',
  whiteSpace: 'nowrap',
  textDecoration: 'none',
  display: 'inline-flex',
  alignItems: 'center',
};

const thumbStyle: React.CSSProperties = { width: 48, height: 64, flex: 'none', objectFit: 'cover' };

// MC-6 amendment: a MyApplicationRow lacks the call's seekingRoles/seats — build the minimal CallCard the
// reused ApplyCallModal reads (header title/heading + owner) for edit mode. appliedAs is immutable there.
function toEditCall(app: MyApplicationRow): CallCard {
  return {
    id: app.callId,
    heading: DIRECTION_LABEL[app.callDirection],
    title: app.callTitle,
    tags: [],
    authorName: app.ownerName,
    authorAvatar: null,
    closesInDays: null,
    applicationCount: 0,
    direction: app.callDirection,
    seekingRoles: app.appliedAs ? [app.appliedAs] : [],
    seats: {},
    acceptedByRole: {},
    remainingSeats: 0,
    description: '',
    sampleUrl: app.callSampleUrl,
    status: 'open',
    deadline: null,
    isOwner: false,
    hasApplied: true,
    myApplicationId: app.id,
    myApplicationStatus: app.status,
    viewerHasRole: true,
  };
}

// Redesign P11 « Retirer ma candidature » dialog (the shared P5 dialog shell).
function WithdrawDialog({
  callTitle,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  callTitle: string;
  busy: boolean;
  error: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'withdraw-application-title';
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  return createPortal(
    <div onClick={onCancel} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onCancel();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(300)}
      >
        <ModalHeader id={titleId} title="Retirer ma candidature" onClose={onCancel} />
        <div style={bodyStyle}>
          <p style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', margin: 0 }}>
            Votre message et vos échantillons seront supprimés de l&apos;appel {quoted(callTitle)}. Vous pourrez recandidater
            tant que l&apos;appel est ouvert.
          </p>
          {error && (
            <p role="alert" style={errText}>
              Retrait impossible.
            </p>
          )}
        </div>
        <div style={footerStyle}>
          <button type="button" onClick={onCancel} disabled={busy} className="ep-btn-secondary cand-tap" style={footerBtn}>
            Annuler
          </button>
          <button type="button" onClick={onConfirm} disabled={busy} className="ep-btn-danger cand-tap" style={footerBtn}>
            Retirer
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ApplicationRow({
  app,
  onWithdrawn,
  onEdited,
}: {
  app: MyApplicationRow;
  onWithdrawn: (app: MyApplicationRow) => void;
  // MC-6 amendment: after an edit save, refresh the list (message/samples may have changed).
  onEdited: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  // Edit: fetch the detail first (the list row omits the message; the detail's samples carry their refs),
  // then open the pre-filled ApplyCallModal.
  const [editState, setEditState] = useState<'idle' | 'loading' | 'error' | 'open'>('idle');
  const [editInitial, setEditInitial] = useState<{ message: string; samples: ApplicationSample[] }>({ message: '', samples: [] });
  const { openDm } = useMessaging();

  async function openEdit() {
    setEditState('loading');
    try {
      const detail = await api.getMyApplication(app.id);
      setEditInitial({ message: detail.message ?? '', samples: detail.samples });
      setEditState('open');
    } catch {
      setEditState('error');
    }
  }

  async function confirmWithdraw() {
    setBusy(true);
    setError(false);
    try {
      await api.withdrawApplication(app.id);
      onWithdrawn(app);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  const n = app.samples.length;
  // MC-4X: the applicant's own first image sample feeds the row thumb; the call cover is the fallback.
  const thumbUrl = app.samples.find((s) => s.kind === 'image')?.url ?? app.callSampleUrl;

  return (
    <li
      id={`candidature-${app.id}`}
      className="ep-candidature-row cand-row"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        padding: '14px 16px',
        borderBottom: '1px solid var(--line)',
        ...(app.status === 'rejected' ? { opacity: 0.72 } : {}),
      }}
    >
      {thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumbUrl} alt="" width={48} height={64} className="ep-hatch" style={thumbStyle} />
      ) : (
        <span aria-hidden="true" className="ep-hatch" style={thumbStyle} />
      )}

      <span className="cand-row-text" style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <b style={{ fontSize: 14 }}>{app.callTitle}</b>
        <Parts
          lead
          items={[app.ownerName, `cherche ${SEEKS[app.appliedAs ?? DIRECTION_SEEKS[app.callDirection]]}`]}
          style={{ fontSize: 12, color: 'var(--muted2)' }}
        />
        <Parts
          items={[`Envoyée le ${dateFmt.format(new Date(app.createdAt))}`, n > 0 && `${n} échantillon${n > 1 ? 's' : ''}`]}
          style={{ fontSize: 11, color: 'var(--muted2)' }}
        />
      </span>

      <StatusBadge status={app.status} />

      {/* Drawn per status: pending → Modifier · Retirer; accepted → Contacter (MC-9, needs the owner
          id); rejected → Voir l'appel. Withdraw also stays on accepted rows (frees the seat). */}
      <span className="ep-candidature-actions cand-row-actions" style={{ display: 'flex', gap: 6, flex: 'none', flexWrap: 'wrap' }}>
        {app.status === 'pending' && (
          <button
            type="button"
            onClick={() => void openEdit()}
            disabled={editState === 'loading'}
            aria-label={`Modifier ma candidature pour « ${app.callTitle} »`}
            className="ep-btn-compact ep-btn-compact--secondary cand-tap"
            style={rowBtn}
          >
            {editState === 'loading' ? 'Ouverture…' : 'Modifier'}
          </button>
        )}
        {app.status === 'accepted' && app.ownerId && (
          <button
            type="button"
            onClick={() => void openDm(app.ownerId as string)}
            aria-label={`Contacter ${app.ownerName}`}
            className="ep-btn-compact ep-btn-compact--secondary cand-tap"
            style={rowBtn}
          >
            Contacter
          </button>
        )}
        {app.status !== 'rejected' && (
          <button
            type="button"
            onClick={() => {
              setError(false);
              setConfirming(true);
            }}
            className="ep-btn-compact ep-btn-compact--secondary cand-tap"
            style={rowBtn}
          >
            Retirer
          </button>
        )}
        <button
          type="button"
          onClick={() => setDetailOpen(true)}
          className="ep-btn-compact ep-btn-compact--secondary cand-tap"
          style={rowBtn}
        >
          Voir
        </button>
        <Link
          href={`/appels?call=${app.callId}`}
          aria-label={`Voir l'appel « ${app.callTitle} »`}
          className="ep-btn-compact ep-btn-compact--secondary cand-tap"
          style={rowBtn}
        >
          Voir l&apos;appel
        </Link>
      </span>

      {editState === 'error' && (
        <span role="alert" style={{ ...errText, margin: 0 }}>
          Ouverture impossible.
        </span>
      )}

      {confirming && (
        <WithdrawDialog
          callTitle={app.callTitle}
          busy={busy}
          error={error}
          onConfirm={() => void confirmWithdraw()}
          onCancel={() => setConfirming(false)}
        />
      )}

      {detailOpen && (
        <ApplicationDetailModal applicationId={app.id} callTitle={app.callTitle} onClose={() => setDetailOpen(false)} />
      )}

      {editState === 'open' && (
        <ApplyCallModal
          call={toEditCall(app)}
          edit={{ applicationId: app.id, initialMessage: editInitial.message, initialSamples: editInitial.samples }}
          onClose={() => setEditState('idle')}
          onApplied={() => {
            setEditState('idle');
            onEdited();
          }}
        />
      )}
    </li>
  );
}

type Counts = { sent: number; pending: number; accepted: number; stale: number };

export default function MesCandidaturesClient() {
  const { account, loading: sessionLoading } = useSession();

  const [filter, setFilter] = useState<MyApplicationsStatusFilter>('all');
  // DR-14: the shared hook owns the load; appended pages and the local withdraw edit layer on top.
  const feed = useFetchState(
    () => (account ? api.getMyApplications({ status: filter, page: 1 }) : Promise.resolve(null)),
    [account, filter],
  );
  const [data, setData] = useOverride<MyApplicationsResponse | null>(feed.data);
  const items: MyApplicationRow[] = data?.items ?? [];
  const total = data?.total ?? 0;
  const page = data?.page ?? 1;
  const screen: Screen =
    feed.state === 'loading' ? 'loading' : feed.state === 'error' ? 'error' : items.length === 0 ? 'empty' : 'ready';

  // « Vos chiffres » — independent of the active chip: the list endpoint's per-status totals (its
  // `totalAll` is the unfiltered count). ponytail: « sans réponse depuis 30 j » is counted on the
  // first pending page (20 rows) — exact until someone has more than 20 pending applications.
  const countsFeed = useFetchState<Counts | null>(
    () =>
      account
        ? Promise.all([
            api.getMyApplications({ status: 'pending', page: 1 }),
            api.getMyApplications({ status: 'accepted', page: 1 }),
          ]).then(([p, a]) => ({ sent: p.totalAll, pending: p.total, accepted: a.total, stale: p.items.filter(isStale).length }))
        : Promise.resolve(null),
    [account],
  );
  const [counts, setCounts] = useOverride<Counts | null>(countsFeed.data);

  async function loadMore() {
    const res = await api.getMyApplications({ status: filter, page: page + 1 });
    setData((prev) => (prev ? { ...res, items: [...prev.items, ...res.items] } : res));
  }

  const hasMore = screen === 'ready' && total > items.length;
  const sentinelRef = useInfiniteScroll(loadMore, hasMore);

  // Owner extension: after a successful withdraw, drop the row and adjust the counts locally.
  function handleWithdrawn(app: MyApplicationRow) {
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.filter((a) => a.id !== app.id),
            total: Math.max(0, prev.total - 1),
            totalAll: Math.max(0, prev.totalAll - 1),
          }
        : prev,
    );
    setCounts((c) =>
      c
        ? {
            sent: Math.max(0, c.sent - 1),
            pending: c.pending - (app.status === 'pending' ? 1 : 0),
            accepted: c.accepted - (app.status === 'accepted' ? 1 : 0),
            stale: c.stale - (app.status === 'pending' && isStale(app) ? 1 : 0),
          }
        : c,
    );
  }

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Mes candidatures
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour retrouver vos candidatures.</p>
        <Link
          href="/connexion?redirect=/mes-candidatures"
          className="ep-btn-primary"
          style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}
        >
          Se connecter
        </Link>
      </div>
    );
  }

  return (
    <div className="cand-page">
      <div className="cand-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">Appels à projets › Mes candidatures</div>
          <h1 className="ep-page-title">Mes candidatures</h1>
        </div>
        <div style={{ flex: 1 }} />
        <Link
          href="/appels"
          className="ep-btn-secondary cand-tap"
          style={{ fontSize: 12, padding: '9px 13px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
        >
          ‹ Retour aux appels
        </Link>
      </div>

      {/* Status chips — auto-apply, no "Appliquer". */}
      <div role="group" aria-label="Filtrer par statut" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
        {CHIPS.map(({ key, label }) => {
          const active = filter === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(key)}
              className={`${active ? 'ep-btn-primary' : 'ep-btn-secondary'} cand-tap`}
              style={{ fontSize: 12, padding: '7px 12px' }}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="cand-body">
        <div
          style={{
            flex: 1,
            minWidth: 0,
            background: 'var(--surface)',
            borderRadius: 4,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {screen === 'loading' && (
            <ul role="status" aria-label="Chargement de vos candidatures…" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {Array.from({ length: 3 }).map((_, i) => (
                <li
                  key={i}
                  aria-hidden="true"
                  className="ep-skeleton-delayed"
                  style={{ height: 92, borderBottom: '1px solid var(--line)', background: 'var(--chip)', opacity: 0.5 }}
                />
              ))}
            </ul>
          )}

          {screen === 'error' && (
            <div role="alert" style={{ padding: 16 }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>
                Impossible de charger vos candidatures.
              </p>
              <button type="button" onClick={feed.retry} className="ep-btn-primary" style={{ fontSize: 12, padding: '9px 14px' }}>
                Réessayer
              </button>
            </div>
          )}

          {screen === 'empty' && (
            <p style={{ color: 'var(--muted)', fontSize: 14, padding: 16, margin: 0 }}>
              Vous n&rsquo;avez pas encore candidaté.{' '}
              <Link href="/appels" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                Appels à projets
              </Link>
            </p>
          )}

          {screen === 'ready' && (
            <>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {items.map((app) => (
                  <ApplicationRow key={app.id} app={app} onWithdrawn={handleWithdrawn} onEdited={feed.retry} />
                ))}
              </ul>
              <div style={{ padding: '13px 16px', fontSize: 12, fontWeight: 700, color: 'var(--muted2)', textAlign: 'center' }}>
                {items.length} candidature{items.length > 1 ? 's' : ''} sur {total}
                {hasMore && (
                  <>
                    {/* Auto-load sentinel — fires loadMore on scroll; the button stays as a fallback. */}
                    <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
                    <button
                      type="button"
                      onClick={loadMore}
                      className="ep-btn-secondary cand-tap"
                      style={{ fontSize: 12, padding: '9px 14px', marginTop: 10 }}
                    >
                      Charger plus
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <aside
          className="cand-aside"
          aria-label="Vos chiffres"
          style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
            Vos chiffres
          </div>
          {counts && (
            <dl style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: 'var(--muted)', margin: 0 }}>
              {(
                [
                  ['Envoyées', counts.sent, 'var(--ink)'],
                  ['En attente', counts.pending, 'var(--red)'],
                  ['Acceptées', counts.accepted, 'var(--ink)'],
                  ['Sans réponse depuis 30 j', counts.stale, 'var(--ink)'],
                ] as const
              ).map(([label, value, color]) => (
                <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <dt>{label}</dt>
                  <dd style={{ margin: 0, fontWeight: 700, color }}>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </aside>
      </div>
    </div>
  );
}
