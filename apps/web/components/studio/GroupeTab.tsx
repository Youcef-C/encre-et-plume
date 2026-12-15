'use client';

// Studio · Groupe tab — redesign 5B « Qui fait quoi ». The members table (rôle, ce que le rôle permet,
// planches en main, dernière visite), the « Rôle ▾ » menu, the dark « Partage des revenus » card and
// « Activité du groupe ». 5D « Ce que chacun peut » lives at /projet/[slug]/groupe.
// Role ↔ CS-10 model mapping: see groupe-shared.tsx. Consent rules (CLAUDE.md « a membership change
// affects the FUTURE ») are enforced server-side; the menus only offer what the server will accept.
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  ApiError,
  GroupActivityItem,
  GroupMemberDto,
  GroupMembersResponse,
  GroupPendingInviteDto,
  PageStage,
  PresenceInfo,
  RelayEventItem,
  UpdateGroupMemberRequest,
} from '@encre-et-plume/shared';
import { GROUP_ROLE_LABELS, RIGHTS_CLAUSE_LABEL, RIGHTS_OWNERSHIP_LABEL } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { answerGroupProposal, getGroupMembers, getPresence, getRelay, revokeGroupMember, updateGroupMember, withdrawGroupProposal } from '../../lib/api';
import Parts from '../Parts';
import ConfirmDialog from '../projet/ConfirmDialog';
import InviteModal from '../collab/InviteModal';
import { CaretDownIcon } from '../icons';
import ContextMenu, { MenuHead, MenuRow, type MenuPoint } from './ContextMenu';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import {
  MemberAvatar,
  PendingProposal,
  accordsLabel,
  ROLE_CHOICES,
  canLine,
  craftLabel,
  firstName,
  invitedLabel,
  isLead,
  roleKey,
  roleLines,
  rolePatch,
  seenLabel,
  whenLabel,
} from './groupe-shared';
import './groupe.css';

const STAGE_LABEL: Record<PageStage, string> = {
  scenario: 'scénario',
  nemu: 'nemu',
  corrections: 'corrections',
  propre: 'propre',
  encrage: 'encrage',
  valide: 'validé',
};

type Menu =
  | { kind: 'role'; member: GroupMemberDto; at: MenuPoint }
  | { kind: 'more'; member: GroupMemberDto; at: MenuPoint }
  | { kind: 'invite'; invite: GroupPendingInviteDto; at: MenuPoint };

/** « de Léa », « d’Inès »: French elision before a vowel. */
const ofName = (n: string) => (/^[aeiouyàâäéèêëîïôöùûü]/i.test(n) ? `d’${n}` : `de ${n}`);

/** One « Activité du groupe » line: invitations, plus the append-only group history (GroupEvent). */
function activityText(a: GroupActivityItem): React.ReactNode {
  const actor = firstName(a.actorName);
  const target = a.targetName ? firstName(a.targetName) : null; // null = the actor's own move
  const muted = (t: string) => <span style={{ color: 'var(--muted2)' }}>({t})</span>;
  switch (a.kind) {
    case 'invited':
      return (
        <>
          {actor} a invité {target ?? ''} {muted(craftLabel(a.creatorRole).toLowerCase())}
        </>
      );
    case 'joined':
      return `${actor} a rejoint le projet`;
    case 'join_requested':
      return (
        <>
          {actor} demande à rejoindre le projet {muted(craftLabel(a.creatorRole).toLowerCase())}
        </>
      );
    case 'join_declined':
      return `La demande ${ofName(actor)} a été refusée`;
    case 'declined':
      return `${actor} a décliné l’invitation`;
    case 'removed':
      return `${actor} a retiré ${target ?? 'quelqu’un'} du projet`;
    case 'left':
      return `${actor} a quitté le projet`;
    case 'leader_changed': {
      const status = a.groupRole ? GROUP_ROLE_LABELS[a.groupRole].toLowerCase() : 'un autre statut';
      return target ? `${actor} a passé ${target} en ${status}` : `${actor} est désormais ${status}`;
    }
    case 'role_changed': {
      // Owner decision 2026-12-15 (Q2): the « Fusion » toggle reads as granted / revoked.
      if (a.fusion !== undefined) {
        const verb = a.fusion ? 'donné' : 'retiré';
        return target ? `${actor} a ${verb} le droit « Fusion » à ${target}` : `${actor} a ${verb} son droit « Fusion »`;
      }
      const readOnly = a.permissions && !a.permissions.includes('ecriture') && !a.permissions.includes('corrections');
      const role = readOnly ? 'lecture seule' : a.creatorRole ? craftLabel(a.creatorRole).toLowerCase() : null;
      if (!role) return target ? `${actor} a modifié les droits de ${target}` : `${actor} a modifié ses droits`;
      return (
        <>
          {actor} a changé {target ? `le rôle de ${target}` : 'son rôle'} {muted(role)}
        </>
      );
    }
    case 'project_deleted':
      return `${actor} a supprimé le projet`;
    case 'project_restored':
      return `${actor} a restauré le projet`;
    case 'chapter_unpublished':
      return a.chapterNumber ? `${actor} a dépublié le chapitre ${a.chapterNumber}` : `${actor} a dépublié un chapitre`;
    case 'rights_changed': {
      // What moved, before → after, from the GroupEvent (the précisions themselves are not copied there).
      const ch = a.rightsChange;
      const lc = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
      const parts = [
        ch?.ownership && (ch.ownership.from ? `${RIGHTS_OWNERSHIP_LABEL[ch.ownership.from]} → ${RIGHTS_OWNERSHIP_LABEL[ch.ownership.to]}` : RIGHTS_OWNERSHIP_LABEL[ch.ownership.to]),
        ch?.soleOwnerChanged && 'autre propriétaire unique',
        ch?.withdrawn.length && `retiré : ${ch.withdrawn.map((c) => lc(RIGHTS_CLAUSE_LABEL[c])).join(', ')}`,
        ch?.granted.length && `accordé : ${ch.granted.map((c) => lc(RIGHTS_CLAUSE_LABEL[c])).join(', ')}`,
        ch?.notesChanged && 'précisions modifiées',
      ].filter((p): p is string => typeof p === 'string');
      return `${actor} a modifié les droits & licence${a.rightsVersion ? ` (version ${a.rightsVersion})` : ''}${parts.length ? ` : ${parts.join(' ; ')}` : ''}`;
    }
    case 'rights_consented':
      return `${actor} a accepté les droits & licence${a.rightsVersion ? ` (version ${a.rightsVersion})` : ''}`;
    case 'share_changed': {
      const delta = a.share ? ` : ${a.share.from} % → ${a.share.to} %` : '';
      return target ? `${actor} a changé la part de ${target}${delta}` : `${actor} a changé sa part${delta}`;
    }
    // CS-10: a change that waits for consent, and each answer.
    case 'proposal_made': {
      const p = a.proposal;
      const text =
        p?.kind === 'split'
          ? `${actor} propose ${(p.changes ?? []).map((c) => `${firstName(c.name)} à ${c.to ?? 0} %`).join(', ')}`
          : p?.kind === 'revoke'
            ? `${actor} propose de retirer ${target ?? 'quelqu’un'} du projet`
            : `${actor} propose de passer ${target ?? 'quelqu’un'} en ${p?.toGroupRole ? GROUP_ROLE_LABELS[p.toGroupRole].toLowerCase() : 'membre'}`;
      // While it waits: « 3 accords sur 4 » (redesign 7 · GROUPE).
      return p?.progress && p.progress.needed > 0 ? (
        <>
          {text} <span style={{ color: 'var(--muted2)' }}>{accordsLabel(p.progress.accepted, p.progress.needed)}</span>
        </>
      ) : (
        text
      );
    }
    case 'proposal_withdrawn':
      return `${actor} a retiré sa proposition`;
    case 'proposal_answered':
      return `${actor} a ${a.proposal?.decision === 'refuse' ? 'refusé' : 'approuvé'} la proposition${target ? ` ${ofName(target)}` : ''}`;
  }
}

const below = (e: React.MouseEvent<HTMLElement>): MenuPoint => {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.right - 262, y: r.bottom + 4 };
};

export default function GroupeTab() {
  const aside = usePanelSize('groupe-aside', 262, 200, 460); // the right column, resizable from 1100px
  const { slug, workspace } = useStudioProject();
  const { account } = useSession();
  const router = useRouter();
  const selfId = account?.id ?? null;

  const [group, setGroup] = useState<GroupMembersResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [presence, setPresence] = useState<Record<string, PresenceInfo>>({});
  const [relay, setRelay] = useState<RelayEventItem[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<GroupMemberDto | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    getGroupMembers(slug)
      .then((g) => {
        if (!alive) return;
        setGroup(g);
        setLoadError(null);
        getPresence(g.members.map((m) => m.accountId))
          .then((r) => alive && setPresence(Object.fromEntries(r.items.map((i) => [i.userId, i]))))
          .catch(() => {}); // VU is decoration: a presence outage leaves « – »
      })
      .catch((err: ApiError) => alive && setLoadError(err?.message ?? 'Groupe indisponible'));
    getRelay(slug)
      .then((r) => alive && setRelay(r.events))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [slug, reloadKey]);

  /** Run a mutation and swap in the refreshed group, or surface the server's French message. */
  const mutate = useCallback(async (memberId: string, run: () => Promise<GroupMembersResponse>) => {
    setError(null);
    setBusyId(memberId);
    try {
      setGroup(await run());
    } catch (err) {
      setError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setBusyId(null);
    }
  }, []);

  const patch = (m: GroupMemberDto, body: UpdateGroupMemberRequest) => {
    setMenu(null);
    void mutate(m.id, () => updateGroupMember(m.id, body));
  };

  // « La main » = the planche's first assignee (studio.md D3).
  const heldBy = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of workspace.pages) {
      const holder = p.assignees[0]?.accountId;
      if (holder) n.set(holder, (n.get(holder) ?? 0) + 1);
    }
    return n;
  }, [workspace.pages]);

  const activity = useMemo(() => {
    if (!group) return [];
    const pageTitle = (id: string | null) => workspace.pages.find((p) => p.id === id)?.title ?? 'une planche';
    const who = (n: string | null) => (n ? firstName(n) : 'Quelqu’un');
    const items: { at: string; text: React.ReactNode }[] = group.activity.map((a) => ({ at: a.at, text: activityText(a) }));
    for (const e of relay) {
      const page = pageTitle(e.pageId);
      const text =
        e.kind === 'handoff'
          ? `${who(e.actorName)} a passé la main à ${who(e.toName)} (${page})`
          : e.kind === 'take'
            ? `${who(e.actorName)} a pris la main (${page})`
            : e.kind === 'release'
              ? `${who(e.actorName)} a laissé ${page} sans main`
              : e.kind === 'stage'
                ? `${page} est passée en ${e.stage ? STAGE_LABEL[e.stage] : 'étape suivante'}`
                : e.kind === 'freeze'
                  ? `${who(e.actorName)} a figé le scénario`
                  : e.kind === 'return'
                    ? `${who(e.actorName)} a renvoyé ${page} en corrections`
                    : `${who(e.actorName)} a relancé ${who(e.toName)}`;
      items.push({ at: e.createdAt, text });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  }, [group, relay, workspace.pages]);

  if (loadError) {
    return (
      <div className="ep-groupe">
        <div role="alert" className="ep-groupe-card" style={{ padding: '22px 20px', maxWidth: 560 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase', marginBottom: 8 }}>
            Groupe indisponible
          </div>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 14px' }}>{loadError}</p>
          <button type="button" className="ep-btn-primary" onClick={() => setReloadKey((k) => k + 1)}>
            Réessayer
          </button>
        </div>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="ep-groupe" role="status" aria-label="Chargement…">
        <div aria-hidden="true" style={{ height: 420, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
      </div>
    );
  }

  const canManage = group.viewer.canManage;
  const inSplit = group.members.filter((m) => m.sharePct > 0);
  const self = group.members.find((m) => m.accountId === selfId) ?? null;
  // Consent (server-enforced): removing or demoting a leader / co-leader is a PROPOSAL that waits for them or every
  // other leader; a leader's status is a leader's call; the owner is never removed. Leaving yourself is « Quitter le
  // projet » in your own ⋯ menu.
  const touchesLead = (m: GroupMemberDto) => m.groupRole !== 'leader' || group.viewer.isLeader;
  const canRemove = (m: GroupMemberDto) => canManage && !m.isOwner && m.accountId !== selfId && touchesLead(m);
  const canDemote = (m: GroupMemberDto) => canManage && !m.isOwner && m.accountId !== selfId && isLead(m) && touchesLead(m);
  const leavingSelf = confirmRevoke?.accountId === selfId;
  const proposingRemoval = !!confirmRevoke && !leavingSelf && isLead(confirmRevoke);
  const leadershipProposals = (group.proposals ?? []).filter((p) => p.kind !== 'split');

  return (
    <div className="ep-groupe">
      <div className="ep-groupe-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div className="ep-eyebrow">
            <Parts lead items={['Groupe', workspace.title]} />
          </div>
          <h1 className="ep-page-title" style={{ fontSize: 34 }}>
            Qui fait quoi
          </h1>
        </div>
        <div style={{ flex: 1 }} />
        <Link href={`/projet/${slug}/groupe`} className="ep-btn-secondary ep-groupe-headbtn">
          Rôles &amp; droits ›
        </Link>
        {canManage && (
          <button type="button" className="ep-btn-primary ep-groupe-headbtn" onClick={() => setInviteOpen(true)}>
            ＋ Inviter
          </button>
        )}
      </div>

      <div className="ep-groupe-body">
        <section className="ep-groupe-card ep-groupe-table" aria-label="Membres du groupe">
          <div className="ep-groupe-grid ep-groupe-thead" aria-hidden="true">
            <span>Membre</span>
            <span>Rôle</span>
            <span>Peut</span>
            <span>Planches</span>
            <span>Vu</span>
            <span style={{ textAlign: 'right' }}>Action</span>
          </div>

          {error && (
            <p role="alert" className="ep-groupe-error">
              {error}
            </p>
          )}

          <div className="ep-groupe-section">
            <span>
              <Parts items={['Actifs', `${group.members.length} membre${group.members.length > 1 ? 's' : ''}`]} />
            </span>
            <div style={{ flex: 1 }} />
            <span className="ep-groupe-section-note">{inSplit.length} dans le partage des revenus</span>
          </div>

          {group.members.map((m, i) => {
            const lines = roleLines(m);
            const can = canLine(m);
            const busy = busyId === m.id;
            const held = heldBy.get(m.accountId) ?? 0;
            return (
              <div
                key={m.id}
                className="ep-groupe-grid ep-groupe-row"
                data-alt={i % 2 === 0 || undefined}
                aria-busy={busy || undefined}
                style={{ opacity: busy ? 0.6 : 1 }}
              >
                <span className="ep-groupe-member">
                  <MemberAvatar avatar={m.avatar} />
                  <span style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <b style={{ fontSize: 13 }}>{m.name}</b>
                    {m.accountId === selfId && <span className="ep-groupe-tag">TOI</span>}
                    {m.isOwner && <span className="ep-groupe-tag">FONDATION</span>}
                  </span>
                </span>
                <span className="ep-groupe-cell" data-label="Rôle" style={{ fontSize: 12, fontWeight: 700 }}>
                  {lines.main}
                  {lines.sub && (
                    <>
                      <br />
                      <span style={{ fontWeight: 400, color: 'var(--muted2)' }}>{lines.sub}</span>
                    </>
                  )}
                </span>
                <span className="ep-groupe-cell" data-label="Peut" style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {can.text}
                  {can.conditional && <span style={{ color: 'var(--muted2)' }}> sous condition</span>}
                </span>
                <span
                  className="ep-groupe-cell"
                  data-label="Planches"
                  aria-label={`${held} planche${held > 1 ? 's' : ''} en main`}
                  style={{ fontFamily: 'var(--font-display)', fontSize: 15 }}
                >
                  {held}
                </span>
                <span className="ep-groupe-cell" data-label="Vu" style={{ fontSize: 12, color: 'var(--muted2)' }}>
                  {seenLabel(presence[m.accountId])}
                </span>
                <span className="ep-groupe-actions">
                  {canManage && (
                    <button
                      type="button"
                      className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                      aria-label={`Rôle de ${m.name}`}
                      aria-haspopup="menu"
                      disabled={busy}
                      onClick={(e) => setMenu({ kind: 'role', member: m, at: below(e) })}
                    >
                      Rôle <CaretDownIcon size={9} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                    aria-label={`Plus d’actions pour ${m.name}`}
                    aria-haspopup="menu"
                    disabled={busy}
                    onClick={(e) => setMenu({ kind: 'more', member: m, at: below(e) })}
                  >
                    ⋯
                  </button>
                </span>
              </div>
            );
          })}

          {group.pending.length > 0 && (
            <>
              <div className="ep-groupe-section">
                <span>
                  <Parts items={['Invitées', group.pending.length]} />
                </span>
                <div style={{ flex: 1 }} />
                <span className="ep-groupe-section-note">En attente de réponse</span>
              </div>
              {group.pending.map((p) => (
                <div key={p.invitationId} className="ep-groupe-grid ep-groupe-row" style={{ opacity: 0.7 }}>
                  <span className="ep-groupe-member">
                    <MemberAvatar avatar={p.avatar} />
                    <b style={{ fontSize: 13 }}>{p.name}</b>
                  </span>
                  <span className="ep-groupe-cell" data-label="Rôle" style={{ fontSize: 12, fontWeight: 700 }}>
                    {craftLabel(p.creatorRole)}
                  </span>
                  <span className="ep-groupe-cell ep-groupe-cell--quiet" data-label="Peut" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    –
                  </span>
                  <span className="ep-groupe-cell ep-groupe-cell--quiet" data-label="Planches" style={{ fontSize: 12, color: 'var(--muted2)' }}>
                    –
                  </span>
                  <span className="ep-groupe-cell" data-label="Vu" style={{ fontSize: 12, color: 'var(--muted2)' }}>
                    {invitedLabel(p.invitedAt)}
                  </span>
                  <span className="ep-groupe-actions">
                    {p.slug && (
                      <button
                        type="button"
                        className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                        aria-label={`Plus d’actions pour ${p.name}`}
                        aria-haspopup="menu"
                        onClick={(e) => setMenu({ kind: 'invite', invite: p, at: below(e) })}
                      >
                        ⋯
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </>
          )}

          <div className="ep-groupe-foot">
            {group.members.length === 1 && group.pending.length === 0 && (
              <p style={{ margin: '0 0 8px', color: 'var(--ink)', fontWeight: 700 }}>
                Personne d&apos;autre dans le groupe pour l&apos;instant. Invitez des artistes pour commencer.
              </p>
            )}
            Le rôle décide de ce qu&apos;on peut faire, pas de ce qu&apos;on voit : tout le monde lit tout le projet.
            Changer un rôle ne réassigne aucune planche : le relais reste la seule page qui passe la main.
          </div>
        </section>

        <aside className="ep-groupe-aside" style={{ '--groupe-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1100} />
          <div className="ep-groupe-split">
            <div className="ep-groupe-split-title">Partage des revenus</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12 }}>
              {inSplit.map((m) => (
                <div key={m.id} style={{ display: 'contents' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>
                      <Parts items={[firstName(m.name), roleLines(m).main.toLowerCase()]} />
                    </span>
                    <b>{m.sharePct} %</b>
                  </div>
                  <div aria-hidden="true" style={{ height: 3, background: 'var(--bar-line)' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(100, m.sharePct)}%`,
                        background: m.accountId === selfId ? 'var(--red)' : 'var(--bar-text)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {leadershipProposals.map((p) => (
            <PendingProposal
              key={p.id}
              p={p}
              busy={busyId === p.id}
              onAnswer={(action) => void mutate(p.id, () => answerGroupProposal(slug, p.id, action))}
              onWithdraw={() => void mutate(p.id, () => withdrawGroupProposal(slug, p.id))}
            />
          ))}

          <div className="ep-groupe-card ep-groupe-activity">
            <div className="ep-groupe-aside-title">Activité du groupe</div>
            {activity.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--muted2)' }}>Aucune activité pour l’instant.</div>
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.5 }}>
                {activity.map((a, i) => (
                  <li key={i}>
                    <Parts items={[whenLabel(a.at), a.text]} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>

      {menu?.kind === 'role' && (
        <ContextMenu at={menu.at} label={`Rôle de ${menu.member.name}`} onClose={() => setMenu(null)} width={262}>
          <MenuHead title={<Parts items={['Rôle', menu.member.name]} />} />
          <div style={{ padding: '6px 0' }}>
            {ROLE_CHOICES.map((c) => {
              const m = menu.member;
              const current = roleKey(m) === c.key;
              // Leadership holds every right — « Lecture seule » would be a demotion (their consent).
              const locked = c.key === 'lecture' && isLead(m);
              const row = (
                <MenuRow
                  key={c.key}
                  strong={current}
                  hint={current ? 'actuel' : undefined}
                  disabled={locked}
                  onClick={current ? () => setMenu(null) : () => patch(m, rolePatch(m, c.key))}
                >
                  {c.label}
                </MenuRow>
              );
              return current ? (
                <div key={c.key} style={{ background: 'var(--paper)' }}>
                  {row}
                </div>
              ) : (
                row
              );
            })}
            <MenuRow sep hint="›" onClick={() => router.push(`/projet/${slug}/groupe`)}>
              Voir les droits de chaque rôle
            </MenuRow>
            <MenuRow sep hint={`${menu.member.sharePct} % ›`} onClick={() => router.push(`/projet/${slug}/groupe#parts`)}>
              Part des revenus
            </MenuRow>
            {canRemove(menu.member) && (
              <MenuRow
                danger
                onClick={() => {
                  setConfirmRevoke(menu.member);
                  setMenu(null);
                }}
              >
                {isLead(menu.member) ? 'Proposer de retirer du projet' : 'Retirer du projet'}
              </MenuRow>
            )}
          </div>
        </ContextMenu>
      )}

      {menu?.kind === 'more' && (
        <ContextMenu at={menu.at} label={`Actions pour ${menu.member.name}`} onClose={() => setMenu(null)} width={262}>
          <MenuHead title={menu.member.name} />
          <div style={{ padding: '6px 0' }}>
            {menu.member.slug && (
              <MenuRow hint="›" onClick={() => router.push(`/${menu.member.slug}`)}>
                Voir le profil
              </MenuRow>
            )}
            {canManage && menu.member.groupRole === 'member' && (
              <MenuRow sep onClick={() => patch(menu.member, { groupRole: 'coleader' })}>
                Nommer co-responsable
              </MenuRow>
            )}
            {group.viewer.isLeader && menu.member.groupRole === 'coleader' && (
              <MenuRow sep onClick={() => patch(menu.member, { groupRole: 'leader' })}>
                Nommer responsable de groupe
              </MenuRow>
            )}
            {/* Someone else's demotion waits for their consent or every other leader's (server-enforced). */}
            {canDemote(menu.member) && (
              <MenuRow sep onClick={() => patch(menu.member, { groupRole: 'member' })}>
                Proposer de passer en membre
              </MenuRow>
            )}
            {/* Stepping down is the leader's own call (consent rule) — only on their own row. */}
            {self && menu.member.id === self.id && !self.isOwner && isLead(self) && (
              <MenuRow sep onClick={() => patch(self, { groupRole: 'member' })}>
                Quitter la direction du groupe
              </MenuRow>
            )}
            {/* Leaving is everyone's own call: no « gérer le groupe » right needed; the owner never leaves. */}
            {self && menu.member.id === self.id && !self.isOwner && (
              <MenuRow
                sep
                danger
                onClick={() => {
                  setConfirmRevoke(self);
                  setMenu(null);
                }}
              >
                Quitter le projet
              </MenuRow>
            )}
          </div>
        </ContextMenu>
      )}

      {menu?.kind === 'invite' && menu.invite.slug && (
        <ContextMenu at={menu.at} label={`Actions pour ${menu.invite.name}`} onClose={() => setMenu(null)} width={262}>
          <MenuHead title={menu.invite.name} />
          <div style={{ padding: '6px 0' }}>
            <MenuRow hint="›" onClick={() => router.push(`/${menu.invite.slug}`)}>
              Voir le profil
            </MenuRow>
          </div>
        </ContextMenu>
      )}

      {confirmRevoke && (
        <ConfirmDialog
          title={
            leavingSelf
              ? 'Quitter le projet ?'
              : proposingRemoval
                ? `Proposer de retirer ${confirmRevoke.name} du projet ?`
                : `Retirer ${confirmRevoke.name} du projet ?`
          }
          message={
            // Credits and earned revenue are never taken back (CLAUDE.md: a membership change affects the
            // future only; WorkCreator is retired, not deleted). Only access and the future share go.
            (proposingRemoval
              ? `Rien ne change tant que ${confirmRevoke.name}, ou chacun des autres responsables, ne l’a pas accepté. Son crédit sur l'œuvre et les revenus déjà gagnés restent à son nom.`
              : leavingSelf
                ? `Vous perdrez l'accès au projet. Votre crédit sur l'œuvre et les revenus déjà gagnés restent à votre nom.`
                : `Cette personne perdra l'accès au projet. Son crédit sur l'œuvre et les revenus déjà gagnés restent à son nom.`) +
            (confirmRevoke.sharePct > 0
              ? ` ${leavingSelf ? 'Votre' : 'Sa'} part de ${confirmRevoke.sharePct} % revient à la fondation pour la suite.`
              : '')
          }
          confirmLabel={leavingSelf ? 'Quitter' : proposingRemoval ? 'Proposer' : 'Retirer'}
          cancelLabel="Annuler"
          onConfirm={() => {
            const m = confirmRevoke;
            const self = leavingSelf;
            setConfirmRevoke(null);
            void mutate(m.id, async () => {
              const g = await revokeGroupMember(m.id);
              if (self) router.push('/projets'); // no access left here
              return g;
            });
          }}
          onCancel={() => setConfirmRevoke(null)}
        />
      )}

      {inviteOpen && (
        <InviteModal
          defaultProjectId={group.projectId}
          // F15-R2: a co-leader's `/projects/mine` does not list this project — pass its title.
          defaultProjectTitle={group.projectTitle}
          onClose={() => {
            setInviteOpen(false);
            setReloadKey((k) => k + 1); // a sent invitation shows up under « Invitées »
          }}
        />
      )}
    </div>
  );
}
