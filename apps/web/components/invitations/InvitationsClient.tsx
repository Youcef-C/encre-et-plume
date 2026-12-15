'use client';

// MC-3 — invitations inbox (/invitations). Redesign P17 (Plateforme - Ecrans #p17): ‹ Retour · title ·
// subtitle, Reçues / Envoyées toggle, status chips (« Toutes · N »), then one surface card per invitation
// (52px dot avatar · name + « vous invite à … » · role · project · « reçue … » · message preview ·
// « Voir le message complet ▾ ») with Accepter / Refuser, or the status tag + « Ouvrir le projet ».
// « Voir le message complet » unfolds in place (the redesign's note: « le bouton devient Réduire ▴ »)
// with the popover's two actions, « Répondre par message » and « Voir le profil de … ».
// Not built: the accepted invitation's menu (Voir le groupe needs a member count the DTO lacks; leaving a
// project lives in the Studio's Groupe tab) — « Ouvrir le projet » is its main action.
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { InvitationDto, InvitationDirection, InvitationStatus, CreatorRole } from '@encre-et-plume/shared';
import { listInvitations, respondInvitation } from '../../lib/api';
import { relativeTime } from '../../lib/notifications';
import { ROLE_LABEL } from '../../lib/calls';
import { useMessaging } from '../../lib/messaging';
import { dotAvatar } from '../oeuvre/Sidebar';
import { CaretDownIcon, MailIcon } from '../icons';
import './invitations.css';
import Parts from '../Parts';

// Inviter's craft -> the complementary craft they invite the recipient to do.
const CRAFT_VERB: Record<CreatorRole, string> = {
  scenariste: 'dessiner', // a writer needs an illustrator
  dessinateur: 'écrire', // an illustrator needs a writer
};

const STATUS_FILTERS: { key: InvitationStatus | 'all'; label: string }[] = [
  { key: 'all', label: 'Toutes' },
  { key: 'pending', label: 'En attente' },
  { key: 'accepted', label: 'Acceptées' },
  { key: 'declined', label: 'Refusées' },
];

const tagStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  borderRadius: 4,
  padding: '5px 10px',
  whiteSpace: 'nowrap',
};

function StatusTag({ status }: { status: InvitationStatus }) {
  if (status === 'accepted') return <span style={{ ...tagStyle, color: '#fff', background: 'var(--green)' }}>Acceptée</span>;
  if (status === 'declined' || status === 'expired') {
    return (
      <span style={{ ...tagStyle, color: 'var(--muted2)', border: '1px solid var(--muted2)' }}>{status === 'expired' ? 'Expirée' : 'Refusée'}</span>
    );
  }
  return <span style={{ ...tagStyle, color: 'var(--red-text)', border: '1px solid var(--red)' }}>En attente</span>;
}

function InvitationRow({
  item,
  direction,
  onRespond,
}: {
  item: InvitationDto;
  direction: InvitationDirection;
  onRespond: (id: string, status: 'accepted' | 'declined') => Promise<void>;
}) {
  const { openDm } = useMessaging();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);

  const sent = direction === 'sent';
  // MC-3 Mode B: a join request has no recipient. Received (I lead the project) → the person is the one asking;
  // sent → my own request, told by the project it is for.
  const join = item.kind === 'join';
  // Received → the person is the sender; sent → the recipient we invited. The complementary craft is
  // always derived from the sender's role (item.from is the sender in both directions).
  const person = sent ? (item.to ?? item.from) : item.from;
  const verb = item.from.role ? CRAFT_VERB[item.from.role] : 'collaborer';
  const firstName = person.name.split(' ')[0];
  const projectTitle = item.project?.title ?? 'un projet';
  // Every leader must accept (CS-10): « 1 accord sur 2 ».
  const d = join && item.status === 'pending' ? item.decision : undefined;
  const tally = d && `${d.accepted} accord${d.accepted > 1 ? 's' : ''} sur ${d.needed} : chaque responsable doit accepter`;
  const answered = !sent && !!d?.viewerAnswer;

  const metaBits = [
    person.role ? ROLE_LABEL[person.role] : null,
    item.project && !join ? item.project.title : null,
    `${sent ? 'envoyée' : 'reçue'} ${relativeTime(item.createdAt)}`,
  ].filter(Boolean);

  async function handle(status: 'accepted' | 'declined') {
    setBusy(true);
    try {
      await onRespond(item.id, status);
    } finally {
      setBusy(false);
    }
  }

  async function reply() {
    setDmError(await openDm(person.userId));
  }

  return (
    <li className="ep-inv-card" style={item.status === 'declined' || item.status === 'expired' ? { background: 'var(--surface2)' } : undefined}>
      <Link href={`/${person.slug}`} aria-label={`Voir le profil de ${person.name}`} style={{ flexShrink: 0, display: 'block' }}>
        <span aria-hidden="true" style={{ display: 'block', ...dotAvatar(52, person.avatarUrl) }} />
      </Link>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', fontSize: 15 }}>
          {join && sent ? (
            <b>Votre demande pour rejoindre « {projectTitle} »</b>
          ) : (
            <>
              <Link href={`/${person.slug}`} className="ep-invite-sender" style={{ color: 'inherit', textDecoration: 'none' }}>
                <b>{person.name}</b>
              </Link>
              <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                {join ? `demande à rejoindre « ${projectTitle} »` : sent ? `a reçu votre invitation à ${verb}` : `vous invite à ${verb}`}
              </span>
            </>
          )}
        </div>
        <Parts items={metaBits} style={{ fontSize: 13, color: 'var(--muted2)' }} />
        {tally && (
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>{answered ? `Vous avez accepté. ${tally}` : tally}</div>
        )}
        {item.message && (
          <>
            <div className={expanded ? 'ep-inv-message' : 'ep-inv-message ep-inv-message--clamped'}>{item.message}</div>
            {expanded && (
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, fontWeight: 700 }}>
                <button type="button" onClick={reply} className="ep-inv-link">
                  Répondre par message
                </button>
                <Link href={`/${person.slug}`} className="ep-inv-link">
                  Voir le profil de {firstName}
                </Link>
              </div>
            )}
            {dmError && (
              <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)' }}>
                {dmError}
              </p>
            )}
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="ep-inv-link ep-inv-toggle"
            >
              {expanded ? 'Réduire' : 'Voir le message complet'}
              <CaretDownIcon size={9} style={expanded ? { transform: 'rotate(180deg)' } : undefined} />
            </button>
          </>
        )}
      </div>

      <div className="ep-inv-actions">
        {item.status === 'pending' && !sent && !answered ? (
          <>
            <button
              type="button"
              onClick={() => handle('accepted')}
              disabled={busy}
              className="ep-btn-primary"
              style={{ fontSize: 12, padding: '9px 15px', whiteSpace: 'nowrap' }}
            >
              {busy ? '…' : 'Accepter'}
            </button>
            <button
              type="button"
              onClick={() => handle('declined')}
              disabled={busy}
              className="ep-btn-secondary"
              style={{ fontSize: 12, padding: '9px 14px', whiteSpace: 'nowrap' }}
            >
              {busy ? '…' : 'Refuser'}
            </button>
          </>
        ) : (
          <StatusTag status={item.status} />
        )}
        {item.status === 'accepted' && item.project && (
          // Accepting granted WorkCreator membership → straight to the project.
          // Fallback to the dashboard if the slug is missing (older invites / non-project invite).
          <Link
            href={item.project.slug ? `/projet/${item.project.slug}` : '/projets'}
            className="ep-btn-secondary"
            style={{ fontSize: 12, padding: '9px 14px', whiteSpace: 'nowrap', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
          >
            Ouvrir le projet
          </Link>
        )}
      </div>
    </li>
  );
}

export default function InvitationsClient() {
  const [items, setItems] = useState<InvitationDto[] | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<InvitationStatus | 'all'>('all');
  const [direction, setDirection] = useState<InvitationDirection>('received');

  const load = useCallback(() => {
    setError(false);
    setItems(null);
    listInvitations(direction)
      .then((r) => setItems(r.items))
      .catch(() => setError(true));
  }, [direction]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRespond = useCallback(async (id: string, status: 'accepted' | 'declined') => {
    const updated = await respondInvitation(id, status);
    // Optimistic flip — replace the responded row in place, no refetch needed.
    setItems((prev) => prev?.map((n) => (n.id === id ? updated : n)) ?? null);
  }, []);


  const visible = useMemo(
    () => (filter === 'all' ? items ?? [] : (items ?? []).filter((i) => i.status === filter)),
    [items, filter],
  );

  return (
    <div className="ep-inv" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ep-inv-head">
        <Link href="/notifications" className="ep-back-link" style={{ alignSelf: 'flex-start', fontSize: 13, fontWeight: 700, color: 'var(--muted2)', textDecoration: 'none' }}>
          ‹ Retour
        </Link>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 40, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>
          Invitations
        </h1>
        <div style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 500 }}>
          {direction === 'received'
            ? 'On vous propose de rejoindre un projet.'
            : 'Toutes les propositions de collaboration que vous avez envoyées.'}
        </div>
      </div>

      <div className="ep-inv-filters">
        {/* Direction toggle — reçues vs envoyées (refetch on switch) */}
        <div role="group" aria-label="Sens des invitations" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {([
            { key: 'received', label: 'Reçues' },
            { key: 'sent', label: 'Envoyées' },
          ] as const).map(({ key, label }) => {
            const active = direction === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setFilter('all');
                  setDirection(key);
                }}
                className="ep-inv-chip"
                style={{
                  fontSize: 14,
                  padding: '8px 14px',
                  background: active ? 'var(--ink)' : 'var(--surface)',
                  color: active ? 'var(--paper)' : 'var(--ink)',
                  border: active ? '1px solid var(--ink)' : '1px solid var(--line)',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Status filter chips — auto-apply on click, client-side over the fetched list */}
        <div role="group" aria-label="Filtrer par statut" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {STATUS_FILTERS.map(({ key, label }) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(key)}
                className="ep-inv-chip"
                style={{
                  fontSize: 13,
                  padding: '7px 12px',
                  background: active ? 'var(--red)' : 'var(--surface)',
                  color: active ? '#fff' : 'var(--ink)',
                  border: active ? '1px solid var(--red)' : '1px solid var(--line)',
                }}
              >
                {key === 'all' ? <Parts items={[label, items?.length ?? 0]} /> : label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="ep-inv-body">
        {items === null && !error ? (
          <div role="status" aria-label="Chargement des invitations" className="ep-skeleton-delayed" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {[1, 2, 3].map((i) => (
              <div key={i} aria-hidden="true" className="ep-card" style={{ height: 110, opacity: 0.6 }} />
            ))}
          </div>
        ) : error ? (
          <div
            role="alert"
            style={{
              padding: '20px 16px',
              border: '1px solid var(--red)',
              borderRadius: 4,
              background: 'var(--red-soft)',
              color: 'var(--ink)',
              fontWeight: 700,
            }}
          >
            Une erreur est survenue. Veuillez réessayer.
          </div>
        ) : visible.length === 0 ? (
          <div className="ep-card" style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--muted)' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8, color: 'var(--muted2)' }}>
              <MailIcon size={28} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>Aucune invitation pour le moment.</div>
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {visible.map((item) => (
              <InvitationRow key={item.id} item={item} direction={direction} onRespond={handleRespond} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
