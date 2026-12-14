'use client';

// MC-4 — call card for the "Appels à projets" board, replica of the redesign P5 card: eyebrow +
// "Clôture le …", Anton title, author line, seat / genre / scope chips, then "Voir l'appel" (opens the
// detail modal). The redesign's "⋯" slot carries the real applicant state instead: Candidater
// (MC-5, role-gated MC-4X), "Candidature envoyée" + Retirer (MC-6), or the decided status (MC-14).
import { useState } from 'react';
import { CREATOR_ROLES, type CallCard, type CreatorRole } from '@encre-et-plume/shared';
import { roleGateHint } from '../../lib/calls';
import StatusBadge from '../candidatures/StatusBadge';
import { PersonAvatar } from '../trouver/PartnerCard';
import Parts from '../Parts';

/** Short post names the redesign uses on chips and author lines ("1 dessin", "Théo · scénario"). */
export const POST_LABEL: Record<CreatorRole, string> = { dessinateur: 'dessin', scenariste: 'scénario' };

const shortDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });

export const chip: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  background: 'var(--chip)',
  borderRadius: 4,
  padding: '4px 8px',
};

export const closedBadge: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--red-text)',
  border: '1px solid var(--red)',
  borderRadius: 4,
  padding: '1px 7px',
};

// §8: "1 place restante" / "N places restantes".
function seatsText(remaining: number): string {
  return `${remaining} place${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''}`;
}

// Layout only — color from the .ep-btn-* class.
const sideBtn: React.CSSProperties = { fontSize: 11, padding: '8px 10px', flex: 'none' };

export default function CallBoardCard({
  call,
  onCandidater,
  onVoirDetail,
  onWithdraw,
}: {
  call: CallCard;
  onCandidater?: () => void;
  onVoirDetail?: () => void;
  onWithdraw?: (applicationId: string) => Promise<void> | void;
}) {
  const closed = call.status === 'closed';
  const showCandidater = !closed && !call.isOwner;
  const decided = call.myApplicationStatus === 'accepted' || call.myApplicationStatus === 'rejected';
  const hintId = `call-role-hint-${call.id}`;
  const authorPost = POST_LABEL[call.direction === 'writerSeeksIllustrator' ? 'scenariste' : 'dessinateur'];
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirmWithdraw() {
    if (!call.myApplicationId || !onWithdraw) return;
    setBusy(true);
    try {
      await onWithdraw(call.myApplicationId);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <article
      id={`call-${call.id}`}
      tabIndex={-1}
      className="ep-call-board-card"
      style={{
        background: 'var(--surface)',
        borderRadius: 4,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 11,
        minWidth: 0,
      }}
    >
      {call.sampleUrl && (
        // Owner 2026-12-14 (deviation from the redesign card, which has no image): the appel's first
        // visual, when it has one, heads the card. ponytail: the 1280px « web » variant sits next to
        // the thumb (media.service writes …/thumb.webp and …/web.webp) — derived here so the card
        // stays sharp on wide / retina screens without a second URL in the API.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="ep-call-card-cover"
          src={call.sampleUrl}
          srcSet={`${call.sampleUrl} 320w, ${call.sampleUrl.replace(/thumb\.webp$/, 'web.webp')} 1280w`}
          sizes="(max-width: 600px) 100vw, 380px"
          alt=""
          loading="lazy"
          decoding="async"
        />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', color: 'var(--red-text)', minWidth: 0 }}>
          {call.heading}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)', flex: 'none' }}>
          {closed ? (
            <span style={closedBadge}>Clôturé</span>
          ) : call.deadline ? (
            `Clôture le ${shortDate.format(new Date(call.deadline))}`
          ) : (
            `${call.applicationCount} candidatures`
          )}
        </span>
      </div>

      <h3
        style={{
          fontFamily: 'var(--font-display)',
          fontWeight: 400,
          fontSize: 20,
          lineHeight: 1.02,
          textTransform: 'uppercase',
          margin: 0,
          overflowWrap: 'anywhere',
        }}
      >
        {call.title}
      </h3>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted)', flexWrap: 'wrap' }}>
        <PersonAvatar url={call.authorAvatar} name={call.authorName} size={22} />
        <Parts lead items={[call.authorName, authorPost]} />
        {!closed && call.remainingSeats > 0 && (
          <span style={{ fontWeight: 700, color: 'var(--ink)' }}>{seatsText(call.remainingSeats)}</span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {CREATOR_ROLES.filter((r) => (call.seats[r] ?? 0) > 0).map((r) => (
          <span key={r} style={chip}>
            {call.seats[r]} {POST_LABEL[r]}
          </span>
        ))}
        {call.tags.map((tag) => (
          <span key={tag} style={chip}>
            {tag}
          </span>
        ))}
      </div>

      <div className="ap-card-actions" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 'auto' }}>
        {onVoirDetail && (
          <button
            type="button"
            onClick={onVoirDetail}
            aria-label={`Voir l'appel « ${call.title} »`}
            className="ep-btn-dark"
            style={{ flex: '1 1 120px', fontSize: 11, padding: 8 }}
          >
            Voir l&apos;appel
          </button>
        )}

        {/* MC-14: a call auto-closed on the viewer's own accepted seat still shows the verdict. */}
        {closed && !call.isOwner && decided && <StatusBadge status={call.myApplicationStatus!} />}

        {showCandidater &&
          (call.hasApplied ? (
            <>
              {decided ? (
                <StatusBadge status={call.myApplicationStatus!} />
              ) : (
                <span style={{ ...chip, padding: '8px 10px' }}>Candidature envoyée</span>
              )}
              {call.myApplicationId &&
                onWithdraw &&
                (confirming ? (
                  <span role="group" aria-label="Confirmer le retrait de la candidature" style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" onClick={confirmWithdraw} disabled={busy} className="ep-btn-danger" style={sideBtn}>
                      Confirmer le retrait
                    </button>
                    <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="ep-btn-secondary" style={sideBtn}>
                      Annuler
                    </button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirming(true)} className="ep-btn-secondary" style={sideBtn}>
                    Retirer
                  </button>
                ))}
            </>
          ) : (
            // MC-4X role gate: a call seeking a role the viewer lacks → disabled + French hint
            // (CallCard.viewerHasRole mirrors the server rule; the apply modal never opens).
            <button
              type="button"
              onClick={call.viewerHasRole ? onCandidater : undefined}
              disabled={!call.viewerHasRole}
              aria-describedby={call.viewerHasRole ? undefined : hintId}
              className="ep-btn-secondary"
              style={sideBtn}
            >
              Candidater
            </button>
          ))}
      </div>

      {showCandidater && !call.hasApplied && !call.viewerHasRole && (
        <p id={hintId} style={{ fontSize: 11, color: 'var(--muted)', margin: 0 }}>
          {roleGateHint(call.seekingRoles)}
        </p>
      )}
    </article>
  );
}
