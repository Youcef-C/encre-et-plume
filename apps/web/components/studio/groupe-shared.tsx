// Studio 5B « Qui fait quoi » + 5D « Ce que chacun peut » — what both screens read off a group member.
//
// The redesign speaks in « rôles » (Fondation / Scénario / Dessin / Lettrage / Lecture seule); the data
// model (CS-10) has a craft credit (`WorkCreator.role`), leadership (`groupRole`) and permission toggles
// (`ecriture`, `corrections`, `fusion`; CS-19: without `fusion` a version or a file linked to a planche is only
// PROPOSED; the crafts' default toggles do not include it, leadership always holds it, and a leader grants it per
// member on Rôles & droits, owner decision 2026-12-15). The mapping lives HERE:
//   Fondation      = the project owner (unique; cannot be removed)
//   Scénario / Dessin / Lettrage = the craft credit, with the default toggles (écriture + corrections)
//   Lecture seule  = a non-leader holding neither écriture nor corrections
import { useEffect, useState } from 'react';
import type { GroupMemberDto, GroupPermission, GroupProposalDto, ProjectCreatorRole, ProposalAnswer, SplitHistoryEntry } from '@encre-et-plume/shared';
import { DEFAULT_MEMBER_PERMISSIONS, GROUP_ROLE_LABELS } from '@encre-et-plume/shared';
import { getSplitHistory } from '../../lib/api';
import Parts from '../Parts';

export const CRAFT_LABEL: Record<string, string> = {
  scenariste: 'Scénario',
  dessinateur: 'Dessin',
  lettreur: 'Lettrage',
};
export const craftLabel = (role: string | null | undefined) => (role ? (CRAFT_LABEL[role] ?? role) : '–');

/** The four entries of the « Rôle » menu, in the redesign's order. */
export const ROLE_CHOICES: { key: ProjectCreatorRole | 'lecture'; label: string }[] = [
  { key: 'scenariste', label: 'Scénario' },
  { key: 'dessinateur', label: 'Dessin' },
  { key: 'lettreur', label: 'Lettrage' },
  { key: 'lecture', label: 'Lecture seule' },
];

export const isLead = (m: GroupMemberDto) => m.isOwner || m.groupRole === 'leader' || m.groupRole === 'coleader';

/** No content right at all — the redesign's « Lecture seule ». Leaders hold every right implicitly. */
export const isReadOnly = (m: GroupMemberDto) =>
  !isLead(m) && !m.effectivePermissions.includes('ecriture') && !m.effectivePermissions.includes('corrections');

/** The « Rôle » menu key a member currently matches. */
export const roleKey = (m: GroupMemberDto): ProjectCreatorRole | 'lecture' =>
  isReadOnly(m) ? 'lecture' : ((m.creatorRole in CRAFT_LABEL ? m.creatorRole : 'scenariste') as ProjectCreatorRole);

/** PATCH /members/:id body for a « Rôle » menu pick. A craft pick restores the default toggles when
 *  the member was read-only; « Lecture seule » clears them (the craft credit stays). « Fusion » is never
 *  touched here: granting or revoking it is a leader's call on Rôles & droits (owner, 2026-12-15). */
export function rolePatch(m: GroupMemberDto, key: ProjectCreatorRole | 'lecture') {
  const fusion: GroupPermission[] = m.permissions.includes('fusion') ? ['fusion'] : [];
  if (key === 'lecture') return { permissions: fusion };
  return isReadOnly(m) ? { creatorRole: key, permissions: [...DEFAULT_MEMBER_PERMISSIONS, ...fusion] } : { creatorRole: key };
}

/** ROLE cell: main line + the muted « ＋ … » second line. */
export function roleLines(m: GroupMemberDto): { main: string; sub: string | null } {
  const craft = craftLabel(m.creatorRole);
  if (m.isOwner) return { main: 'Fondation', sub: `＋ ${craft.toLowerCase()}` };
  if (m.groupRole === 'leader') return { main: craft, sub: '＋ responsable de groupe' };
  if (m.groupRole === 'coleader') return { main: craft, sub: '＋ co-responsable' };
  return { main: isReadOnly(m) ? 'Lecture seule' : craft, sub: null };
}

/** PEUT cell — derived from the rights the server actually enforces, never from the role name. */
export function canLine(m: GroupMemberDto): { text: string; conditional: boolean } {
  if (isLead(m)) return { text: 'Tout, y compris gérer le groupe', conditional: false };
  const write = m.effectivePermissions.includes('ecriture');
  const correct = m.effectivePermissions.includes('corrections');
  const merge = m.effectivePermissions.includes('fusion') ? ', intégrer' : '';
  if (write) return { text: `${correct ? 'Écrire, déposer, corriger, valider' : 'Écrire, déposer, valider'}${merge}`, conditional: true };
  if (correct) return { text: `Lire, corriger${merge}`, conditional: false };
  return { text: `Lire, relancer${merge}`, conditional: false };
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Halftone dot disc (redesign avatar) — the real picture when the account has one. */
export function MemberAvatar({ avatar, size = 34 }: { avatar: string | null; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        flex: '0 0 auto',
        ...(avatar
          ? { background: `center/cover url(${avatar})` }
          : {
              backgroundColor: 'var(--chip)',
              backgroundImage: 'radial-gradient(var(--ink) 1.3px,transparent 1.4px)',
              backgroundSize: '5px 5px',
            }),
      }}
    />
  );
}

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (iso: string, now: Date) => Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY);

/** VU column: « en ligne », « il y a 20 min », « il y a 2 h », « hier », « 3 j ». */
export function seenLabel(p: { online: boolean; lastSeen: string | null } | undefined, now = new Date()): string {
  if (!p) return '–';
  if (p.online) return 'en ligne';
  if (!p.lastSeen) return '–';
  const min = Math.max(1, Math.round((now.getTime() - new Date(p.lastSeen).getTime()) / 60_000));
  if (min < 60) return `il y a ${min} min`;
  const days = daysAgo(p.lastSeen, now);
  if (days === 0) return `il y a ${Math.round(min / 60)} h`;
  if (days === 1) return 'hier';
  return `${days} j`;
}

/** Invitee VU cell: « invitation hier », « invitation il y a 2 j ». */
export function invitedLabel(iso: string, now = new Date()): string {
  const days = daysAgo(iso, now);
  return `invitation ${days <= 0 ? 'aujourd’hui' : days === 1 ? 'hier' : `il y a ${days} j`}`;
}

/** Activity / history stamp: « 09:14 » today, « Hier », « Lun. » this week, else « 28 août ». */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = daysAgo(iso, now);
  if (days <= 0) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return 'Hier';
  if (days < 7) {
    const w = d.toLocaleDateString('fr-FR', { weekday: 'short' });
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/** « 1 accord sur 2 » */
export const accordsLabel = (accepted: number, needed: number) => `${accepted} accord${accepted > 1 ? 's' : ''} sur ${needed}`;

const pct = (n: number | null) => (n === null ? '0 %' : `${n} %`);

/**
 * CS-10 « Modification en attente » (redesign 5D aside): a pending proposal, what it changes, who still has to answer,
 * and Approuver / Refuser for the person it asks. A split asks the members it reduces; a demotion or a removal asks
 * the person concerned or every other leader.
 */
export function PendingProposal({
  id,
  p,
  busy,
  onAnswer,
  onWithdraw,
}: {
  id?: string;
  p: GroupProposalDto;
  busy: boolean;
  onAnswer: (action: ProposalAnswer) => void;
  onWithdraw: () => void;
}) {
  const days = Math.max(1, Math.round((new Date(p.expiresAt).getTime() - Date.now()) / DAY));
  const subject = p.subjectName ?? 'quelqu’un';
  return (
    <section id={id} className="ep-groupe-card ep-groupe-pending" aria-label="Modification en attente" aria-busy={busy || undefined}>
      <div className="ep-groupe-aside-title" style={{ marginBottom: 0 }}>
        Modification en attente
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
        {p.kind === 'split' ? (
          <>
            <div>{p.proposerName} propose un nouveau partage :</div>
            <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
              {p.changes.map((c) => (
                <li key={c.name}>
                  <b style={{ color: 'var(--ink)' }}>{c.name}</b> <span>{`${pct(c.from)} → ${pct(c.to)}`}</span>
                </li>
              ))}
            </ul>
          </>
        ) : p.kind === 'revoke' ? (
          <>
            {p.proposerName} propose de retirer <b style={{ color: 'var(--ink)' }}>{subject}</b> du projet.
          </>
        ) : (
          <>
            {p.proposerName} propose de passer <b style={{ color: 'var(--ink)' }}>{subject}</b> en{' '}
            {p.toGroupRole ? GROUP_ROLE_LABELS[p.toGroupRole].toLowerCase() : 'membre'}.
          </>
        )}
      </div>
      {p.viewerCanAnswer && (
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="ep-btn-compact ep-btn-compact--primary ep-groupe-act" style={{ flex: 1 }} disabled={busy} onClick={() => onAnswer('accept')}>
            Approuver
          </button>
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act" style={{ flex: 1 }} disabled={busy} onClick={() => onAnswer('refuse')}>
            Refuser
          </button>
        </div>
      )}
      {p.viewerAnswer && (
        <div style={{ fontSize: 12, fontWeight: 700 }}>{p.viewerAnswer === 'accept' ? 'Vous avez approuvé.' : 'Vous avez refusé.'}</div>
      )}
      {p.viewerIsProposer && (
        <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act" disabled={busy} onClick={onWithdraw}>
          Retirer la proposition
        </button>
      )}
      <Parts
        items={[p.kind === 'split' || p.needed > 0 ? accordsLabel(p.accepted, p.needed) : `l’accord de ${subject} est demandé`, `expire dans ${days} j`]}
        style={{ fontSize: 11 }}
      />
      {p.kind !== 'split' && p.needed > 0 && <div style={{ fontSize: 11, color: 'var(--muted2)' }}>L’accord de {subject} suffit aussi.</div>}
      {p.awaiting.length > 0 && <div style={{ fontSize: 11, color: 'var(--muted2)' }}>En attente de : {p.awaiting.join(', ')}</div>}
    </section>
  );
}

/** One version's change line: « Sofiane 12 % → 18 % », « Nadia entre à 22 % », or the first version's split. */
function versionText(e: SplitHistoryEntry): string {
  if (e.changes.length === 0) return `création : ${e.shares.map((s) => `${firstName(s.name)} ${s.pct} %`).join(', ')}`;
  return e.changes
    .map((c) =>
      c.from === null ? `${firstName(c.name)} entre à ${c.to} %` : c.to === null ? `${firstName(c.name)} sort du partage (${c.from} %)` : `${firstName(c.name)} ${c.from} % → ${c.to} %`,
    )
    .join(', ');
}

function versionNote(e: SplitHistoryEntry): string | null {
  if (e.proposal) {
    const by = `proposé par ${firstName(e.proposal.proposerName)}`;
    return e.proposal.acceptedBy.length ? `${by}, approuvé par ${e.proposal.acceptedBy.map(firstName).join(', ')}` : by;
  }
  return e.reason === 'account_erased' ? 'compte supprimé : sa part est répartie entre les membres' : null;
}

const CLOSED_TEXT: Record<SplitHistoryEntry['closed'][number]['status'], string> = {
  refused: 'refusée',
  expired: 'expirée sans réponse',
  cancelled: 'annulée, le groupe a changé entre-temps',
  withdrawn: 'retirée',
};

/** CS-10 « Historique des parts » (redesign 5D aside): the append-only split versions every member reads. */
export function SplitHistory({ slug, reloadKey }: { slug: string; reloadKey: number }) {
  const [items, setItems] = useState<SplitHistoryEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    getSplitHistory(slug)
      .then((r) => {
        if (!alive) return;
        setItems(r.items);
        setNext(r.nextBefore);
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [slug, reloadKey]);

  const more = async () => {
    if (next === null) return;
    try {
      const r = await getSplitHistory(slug, next);
      setItems((cur) => [...(cur ?? []), ...r.items]);
      setNext(r.nextBefore);
    } catch {
      setError(true);
    }
  };

  const lines: { key: string; at: string; text: string; note: string | null }[] = [];
  for (const e of items ?? []) {
    lines.push({ key: `v${e.version}`, at: e.at, text: versionText(e), note: versionNote(e) });
    e.closed.forEach((c, i) =>
      lines.push({
        key: `v${e.version}-c${i}`,
        at: c.at,
        text: `proposition de ${firstName(c.proposerName)} ${CLOSED_TEXT[c.status]}${c.refusedBy.length ? ` par ${c.refusedBy.map(firstName).join(', ')}` : ''}`,
        note: null,
      }),
    );
  }

  return (
    <section className="ep-groupe-card ep-groupe-activity" aria-label="Historique des parts">
      <div className="ep-groupe-aside-title">Historique des parts</div>
      {error ? (
        <div role="alert" style={{ fontSize: 12, color: 'var(--red-text)' }}>
          Historique indisponible.
        </div>
      ) : items === null ? (
        <div role="status" style={{ fontSize: 12, color: 'var(--muted2)' }}>
          Chargement…
        </div>
      ) : lines.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--muted2)' }}>Aucune répartition enregistrée pour l’instant.</div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.5 }}>
          {lines.map((l) => (
            <li key={l.key}>
              <Parts items={[whenLabel(l.at), l.text]} />
              {l.note && <div style={{ color: 'var(--muted2)' }}>{l.note}</div>}
            </li>
          ))}
        </ul>
      )}
      {next !== null && !error && (
        <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act" style={{ marginTop: 11 }} onClick={() => void more()}>
          Voir plus
        </button>
      )}
    </section>
  );
}
