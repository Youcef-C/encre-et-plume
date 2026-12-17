'use client';

// MC-7 — "Mes appels à projets" (route /candidatures-recues). Replica of redesign P12 (Plateforme -
// Ecrans.dc.html, MES APPELS À PROJETS): eyebrow + title + « Modifier l'appel » / « ＋ Poster un
// appel », the « Pour votre appel : » selector over the grouped `GET /me/calls/applications`
// response with its red « N à traiter » badge and « Voir l'appel » (the shared CallDetailModal,
// in-page), then the selected call's applicant cards (dot avatar, name, red role chip, status, time,
// quoted message, 90 × 116 samples; pending → Voir la candidature / Accepter / Refuser, accepted →
// Voir le profil / Message, refused → Voir le profil). Kept beyond the drawing (recorded deviations):
// the owner « Retirer » on every card (MC-7 amendment) and the applicant name as the profile link on
// pending cards, which draw no « Voir le profil ».
import { useMemo, useState } from 'react';
import Link from 'next/link';
import type { ApplicationDto, CallDetail, ReceivedCallGroup } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { useMessaging } from '../../lib/messaging';
import * as api from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { formatBytes } from '../../lib/format';
import { relativeTime } from '../../lib/notifications';
import { ROLE_LABEL } from '../../lib/calls';
import OnBrandSelect from '../form/OnBrandSelect';
import CallDetailModal from '../appels/CallDetailModal';
import PostCallModal from '../appels/PostCallModal';
import { dotAvatar } from '../oeuvre/Sidebar';
import StatusBadge from './StatusBadge';
import ApplicationDetailModal, { quoted, roleChip } from './ApplicationDetailModal';
import './candidatures.css';
import Parts from '../Parts';

type Screen = 'loading' | 'ready' | 'empty' | 'error';

// Card action — the redesign's 12px button; color via the .ep-btn-* intent class.
const cardBtn: React.CSSProperties = {
  fontSize: 12,
  padding: '9px 14px',
  whiteSpace: 'nowrap',
  textDecoration: 'none',
  display: 'inline-flex',
  alignItems: 'center',
};

const sampleThumb: React.CSSProperties = { width: 90, height: 116, objectFit: 'cover', display: 'block' };

const alertText: React.CSSProperties = { fontSize: 11, color: 'var(--red-text)', fontWeight: 700 };

function ApplicantRow({
  app,
  callTitle,
  onDecided,
  onRemove,
  removeError,
}: {
  app: ApplicationDto;
  callTitle: string;
  onDecided: (id: string, next: ApplicationDto) => void;
  // MC-7 amendment: fire-and-forget remove — the parent optimistically drops the row and rolls back on
  // error (re-mounting this row with removeError set). Distinct from "Refuser" (a pending→rejected flip).
  onRemove: () => void;
  removeError: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [removeConfirming, setRemoveConfirming] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const { openDm } = useMessaging();

  const role = app.appliedAs ?? app.applicant.role;
  const name = app.applicant.name;
  const profileHref = `/${app.applicant.slug}`;

  async function decide(status: 'accepted' | 'rejected') {
    setBusy(true);
    setError(false);
    try {
      const next = await api.decideApplication(app.id, status);
      setBusy(false);
      setDetailOpen(false);
      onDecided(app.id, next);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <li
      className="ep-candidature-row"
      aria-busy={busy || undefined}
      style={{
        background: 'var(--surface)',
        borderRadius: 4,
        padding: 16,
        display: 'flex',
        gap: 14,
        ...(app.status === 'rejected' ? { opacity: 0.72 } : {}),
      }}
    >
      <span aria-hidden="true" style={dotAvatar(52, app.applicant.avatarUrl)} />

      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 9 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
          <Link
            href={profileHref}
            className="cand-name cand-tap"
            style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
          >
            {name}
          </Link>
          {role && <span style={roleChip}>{ROLE_LABEL[role]}</span>}
          <StatusBadge status={app.status} />
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>{relativeTime(app.createdAt)}</span>
        </div>

        {app.message && (
          <div style={{ fontSize: 13, color: 'var(--ink)', lineHeight: 1.55 }}>«&nbsp;{app.message}&nbsp;»</div>
        )}

        {/* Bottom row: samples left, actions right (wraps on mobile). */}
        <div className="ep-candidature-bottom" style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          {app.samples.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              {app.samples.map((s, i) =>
                s.kind === 'image' ? (
                  <a key={i} href={s.url} target="_blank" rel="noreferrer" aria-label={`Voir l'échantillon de ${name}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.url} alt="" width={90} height={116} className="ep-hatch" style={sampleThumb} />
                  </a>
                ) : (
                  <a
                    key={i}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Voir l'échantillon de ${name}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      border: '1px solid var(--ink)',
                      borderRadius: 4,
                      padding: '8px 12px',
                      minHeight: 44,
                      boxSizing: 'border-box',
                      fontSize: 13,
                      fontWeight: 700,
                      color: 'var(--ink)',
                      textDecoration: 'none',
                    }}
                  >
                    <Parts items={['PDF', s.size != null && formatBytes(s.size)]} />
                  </a>
                ),
              )}
            </div>
          )}

          <div className="ep-candidature-actions" style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', flex: '0 1 auto' }}>
            {app.status === 'pending' ? (
              <>
                <button
                  type="button"
                  onClick={() => setDetailOpen(true)}
                  aria-label={`Voir la candidature de ${name}`}
                  className="ep-btn-secondary cand-tap"
                  style={cardBtn}
                >
                  Voir la candidature
                </button>
                <button
                  type="button"
                  onClick={() => void decide('accepted')}
                  disabled={busy}
                  aria-label={`Accepter la candidature de ${name}`}
                  className="ep-btn-primary cand-tap"
                  style={{ ...cardBtn, padding: '9px 15px' }}
                >
                  Accepter
                </button>
                <button
                  type="button"
                  onClick={() => void decide('rejected')}
                  disabled={busy}
                  aria-label={`Refuser la candidature de ${name}`}
                  className="ep-btn-secondary cand-tap"
                  style={cardBtn}
                >
                  Refuser
                </button>
              </>
            ) : (
              <>
                <Link href={profileHref} className="ep-btn-secondary cand-tap" style={cardBtn}>
                  Voir le profil
                </Link>
                {app.status === 'accepted' && (
                  <button
                    type="button"
                    onClick={() => void openDm(app.applicant.userId)}
                    aria-label={`Message à ${name}`}
                    className="ep-btn-secondary cand-tap"
                    style={cardBtn}
                  >
                    Message
                  </button>
                )}
              </>
            )}

            {/* Owner « Retirer » (delete, any status) — inline on-brand confirm, no browser confirm(). */}
            {removeConfirming ? (
              <span role="group" aria-label={`Confirmer le retrait de ${name}`} style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => {
                    setRemoveConfirming(false);
                    onRemove();
                  }}
                  className="ep-btn-danger cand-tap"
                  style={cardBtn}
                >
                  Confirmer le retrait
                </button>
                <button type="button" onClick={() => setRemoveConfirming(false)} className="ep-btn-secondary cand-tap" style={cardBtn}>
                  Annuler
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setRemoveConfirming(true)}
                aria-label={`Retirer la candidature de ${name}`}
                className="ep-btn-secondary cand-tap"
                style={cardBtn}
              >
                Retirer
              </button>
            )}
          </div>
        </div>

        {(error || removeError) && (
          <span role="alert" style={{ ...alertText, textAlign: 'right' }}>
            Action impossible.
          </span>
        )}
      </div>

      {detailOpen && (
        <ApplicationDetailModal
          application={app}
          callTitle={quoted(callTitle)}
          onClose={() => setDetailOpen(false)}
          onDecide={(s) => void decide(s)}
          busy={busy}
          error={error}
        />
      )}
    </li>
  );
}

const NO_GROUPS: ReceivedCallGroup[] = [];

export default function CandidaturesRecuesClient() {
  const { account, loading: sessionLoading } = useSession();

  // DR-14: the shared hook owns the load; the optimistic decide/remove edits layer on top and are
  // dropped by a refetch.
  const feed = useFetchState(() => (account ? api.getReceivedApplications() : Promise.resolve(null)), [account]);
  const [groups, setGroups] = useOverride<ReceivedCallGroup[]>(feed.data?.groups ?? NO_GROUPS);
  const screen: Screen =
    feed.state === 'loading' ? 'loading' : feed.state === 'error' ? 'error' : groups.length === 0 ? 'empty' : 'ready';
  const [announce, setAnnounce] = useState('');
  const [selectedCallId, setSelectedCallId] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  const [posting, setPosting] = useState(false);
  // « Modifier l'appel »: the selected call's detail, fetched to pre-fill the shared edit form.
  const [editing, setEditing] = useState<CallDetail | null>(null);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  // MC-7 amendment: the applicant id whose optimistic remove failed (rolled back) — surfaces the alert.
  const [removeErrorId, setRemoveErrorId] = useState<string | null>(null);

  // Selected group — falls back to the first when the id hasn't been set / no longer exists. This
  // also preserves the active selection across a refetch (e.g. after an owner edit while the modal
  // is open) and falls back to the newest call when the selected one is gone (e.g. after a delete).
  const selected = useMemo(
    () => groups.find((g) => g.callId === selectedCallId) ?? groups[0],
    [groups, selectedCallId],
  );

  function handleDecided(callId: string, appId: string, next: ApplicationDto) {
    setGroups((prev) =>
      prev.map((g) =>
        g.callId !== callId ? g : { ...g, applications: g.applications.map((a) => (a.id === appId ? next : a)) },
      ),
    );
    setAnnounce(
      next.status === 'accepted'
        ? `Candidature de ${next.applicant.name} acceptée.`
        : `Candidature de ${next.applicant.name} refusée.`,
    );
  }

  // MC-7 amendment: owner removes an applicant. Optimistic drop; rollback + inline alert on failure.
  async function handleRemove(callId: string, app: ApplicationDto) {
    const snapshot = groups;
    setRemoveErrorId(null);
    setGroups((prev) =>
      prev.map((g) =>
        g.callId !== callId ? g : { ...g, applications: g.applications.filter((a) => a.id !== app.id) },
      ),
    );
    try {
      await api.removeApplicant(app.id);
      setAnnounce(`Candidature de ${app.applicant.name} retirée.`);
    } catch {
      setGroups(snapshot);
      setRemoveErrorId(app.id);
    }
  }

  async function openEditCall(callId: string) {
    setEditMsg(null);
    try {
      const call = await api.getCallDetail(callId);
      if (call.status === 'open') setEditing(call);
      else setEditMsg('Cet appel est clôturé : il n’est plus modifiable.');
    } catch {
      setEditMsg('Ouverture impossible.');
    }
  }

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Mes appels à projets
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>
          Connectez-vous pour consulter les candidatures reçues sur vos appels.
        </p>
        <Link
          href="/connexion?redirect=/candidatures-recues"
          className="ep-btn-primary"
          style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}
        >
          Se connecter
        </Link>
      </div>
    );
  }

  const toProcess = selected?.applications.filter((a) => a.status === 'pending').length ?? 0;

  return (
    <div className="cand-page">
      {/* Live region — polite announcement after a decision. */}
      <div role="status" aria-label="Décision sur une candidature" aria-live="polite" className="sr-only">
        {announce}
      </div>

      <div className="cand-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">Appels à projets › Mes appels</div>
          <h1 className="ep-page-title">Mes appels à projets</h1>
        </div>
        <div style={{ flex: 1 }} />
        {screen === 'ready' && selected && (
          <button
            type="button"
            onClick={() => void openEditCall(selected.callId)}
            aria-label={`Modifier l'appel ${quoted(selected.callTitle)}`}
            className="ep-btn-secondary cand-tap"
            style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap' }}
          >
            Modifier l’appel
          </button>
        )}
        {account?.role !== 'editor' && (
          <button
            type="button"
            onClick={() => setPosting(true)}
            className="ep-btn-primary cand-tap"
            style={{ fontSize: 12, padding: '10px 15px', whiteSpace: 'nowrap' }}
          >
            ＋ Poster un appel
          </button>
        )}
      </div>

      {editMsg && (
        <p role="alert" style={{ ...alertText, fontSize: 12, margin: 0 }}>
          {editMsg}
        </p>
      )}

      {screen === 'loading' && (
        <ul
          role="status"
          aria-label="Chargement des candidatures reçues…"
          style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 20 }}
        >
          {Array.from({ length: 3 }).map((_, i) => (
            <li
              key={i}
              aria-hidden="true"
              className="ep-skeleton-delayed"
              style={{ height: 150, borderRadius: 4, background: 'var(--chip)', opacity: 0.5 }}
            />
          ))}
        </ul>
      )}

      {screen === 'error' && (
        <div role="alert">
          <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>
            Impossible de charger les candidatures reçues.
          </p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary" style={{ fontSize: 12, padding: '9px 14px' }}>
            Réessayer
          </button>
        </div>
      )}

      {screen === 'empty' && (
        <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>
          Aucune candidature reçue pour le moment.{' '}
          <Link href="/appels" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Appels à projets
          </Link>
        </p>
      )}

      {screen === 'ready' && selected && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500 }}>Pour votre appel :</span>
            <OnBrandSelect
              aria-label="Choisir l'appel"
              value={selected.callId}
              onChange={(e) => setSelectedCallId(e.target.value)}
              className="cand-tap"
              style={{ width: 'auto', maxWidth: '100%', fontSize: 13, padding: '7px 13px', gap: 9 }}
            >
              {groups.map((g) => (
                <option key={g.callId} value={g.callId}>
                  {quoted(g.callTitle)}
                </option>
              ))}
            </OnBrandSelect>
            {toProcess > 0 && (
              <span style={{ fontSize: 12, fontWeight: 700, background: 'var(--red)', color: '#fff', borderRadius: 4, padding: '6px 11px' }}>
                {toProcess} à traiter
              </span>
            )}
            <div style={{ flex: 1 }} />
            <button
              type="button"
              onClick={() => setDetailOpen(true)}
              aria-label={`Voir l'appel ${quoted(selected.callTitle)}`}
              className="ep-btn-secondary cand-tap"
              style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap' }}
            >
              Voir l&apos;appel
            </button>
          </div>

          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
            {selected.applications.map((app) => (
              <ApplicantRow
                key={app.id}
                app={app}
                callTitle={selected.callTitle}
                onDecided={(id, next) => handleDecided(selected.callId, id, next)}
                onRemove={() => void handleRemove(selected.callId, app)}
                removeError={removeErrorId === app.id}
              />
            ))}
          </ul>

          {detailOpen && (
            <CallDetailModal
              callId={selected.callId}
              onClose={() => setDetailOpen(false)}
              onCandidater={() => {}}
              // Round 3: after an owner edit refetch (updated title/badge); after a delete close + refetch
              // (the removed call drops from the selector, selection falls back / lands on the empty state).
              onChanged={feed.retry}
              onDeleted={() => {
                setDetailOpen(false);
                feed.retry();
              }}
            />
          )}
        </div>
      )}

      {editing && (
        <PostCallModal
          onClose={() => setEditing(null)}
          onCreated={() => {}}
          edit={{ callId: editing.id, initial: editing }}
          onUpdated={() => {
            setEditing(null);
            feed.retry();
          }}
        />
      )}

      {/* A new call has no application yet, so it only joins the selector once someone applies. */}
      {posting && account?.role !== 'editor' && <PostCallModal onClose={() => setPosting(false)} onCreated={() => setPosting(false)} />}
    </div>
  );
}
