'use client';

// DR-3 FE-2 — Work page hero. Replica of the redesign P2 « ŒUVRE » hero band (Plateforme - Ecrans,
// #p2): cover, status/age/genre badges, title,
// credits, stat row, actions (Lire/Reprendre · ＋ Ma liste · Soutenir · ⋯) and the « Votre lecture »
// box. DR-9: « j'aime » is a real like toggle and « ＋ Ma liste » the real save toggle (useReaction).
// MC-3 « Proposer une collab » lives in the ⋯ menu (the redesign draws no button for it). The ⋯ menu's
// « Copier vers Ma liste » saves to the one Ma liste (the platform has a single list, so the drawn « 3 listes »
// hint is dropped), « Marquer comme lu » records the latest released chapter as read, « Masquer cette série »
// drops it from this person's discovery lists (server-side) and flips to « Ne plus masquer cette série ».
import BackButton from '../BackButton';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { resolveGenreId, type WorkDetail, type WorkCreatorDto, type AccountSummary, type ReactionViewerState, type CreatorRole, type ContentModeration } from '@encre-et-plume/shared';
import { EMPTY_FILTERS, filtersToQuery } from '../../lib/catalog';
import { coverStyle } from '../../lib/cover';
import { formatLikeCount } from '../../lib/home';
import ShareModal from '../ShareModal';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { useReport } from '../../lib/useReport';
import { useResumePosition } from '../../lib/useResumePosition';
import { useReaction } from '../../lib/useReaction';
import { useAuthGate } from '../../lib/useAuthGate';
import Toast from '../Toast';
import * as api from '../../lib/api';
import { CheckIcon, HeartIcon, PlusIcon, FlagIcon, ShieldIcon, BanIcon } from '../icons';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import ResumeProgress from './ResumeProgress';
import { dotAvatar } from './Sidebar';
import FollowButton from '../FollowButton';
import InviteModal from '../collab/InviteModal';
import SupportChooser from '../soutien/SupportChooser';
import { CREDIT_ROLE } from '../../lib/credits';
import { ROLE_LABEL } from '../../lib/calls';
import { useBan } from '../moderation/BanDialog';
import { RevokedBanner, useContentModeration } from '../moderation/ContentModeration';
import { useStaffView } from '../../lib/role';
import './oeuvre.css';
import { useReadOnly } from '../../lib/viewAs';

// The redesign's lowercase credit roles (« Théo Lambert scénario »).

/** Credits row under the title: avatar · name (profile link) · muted role. */
export function CreditsRow({ team, account = null }: { team: WorkCreatorDto[]; account?: AccountSummary | null }) {
  if (team.length === 0) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px 20px', flexWrap: 'wrap', fontSize: 13, color: 'var(--bar-soft)' }}>
      {team.map((m) => (
        <span key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Link href={`/${m.slug}`} style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'inherit', textDecoration: 'none' }}>
            <span aria-hidden="true" style={dotAvatar(26, m.avatar)} />
            {m.name}{' '}
            <span style={{ color: 'var(--bar-muted)' }}>
              {CREDIT_ROLE[m.role] ?? m.role}
              {/* CS-11: a former co-author keeps the credit (droit de paternité), told apart, never removed. */}
              {m.former && ' (a aussi contribué)'}
            </span>
          </Link>
          <FollowButton creatorId={m.id} name={m.name} account={account} compact />
        </span>
      ))}
    </div>
  );
}


export const heroBadge: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  border: '1px solid var(--bar-line)',
  color: 'var(--bar-soft)',
  padding: '4px 9px',
  borderRadius: 4,
  textTransform: 'uppercase',
  textDecoration: 'none',
};

const menuHint: React.CSSProperties = { marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' };
const menuRule = <div style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />;

export default function WorkHero({
  work,
  account,
  onModerationChange,
}: {
  work: WorkDetail;
  account: AccountSummary | null;
  /** AD-4: a revoke or restore from the moderation bar; the page owns the state. */
  onModerationChange?: (moderation: ContentModeration | null) => void;
}) {
  const { trigger, notice } = usePersonalAction(account);
  const gate = useAuthGate(account);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);
  const fail = (e: unknown) => setToast((e as { message?: string })?.message ?? 'Une erreur est survenue, réessayez.');
  // AD-4: a revoked work reaches only its creators and the staff: read-only, with the notice.
  const revoked = work.moderation ?? null;
  // Task 24: the band follows the viewed role (an admin viewing as « Édition » loses it); the API stays the authority.
  const can = useStaffView(account);
  const staff = can('maintainer');
  const moderation = useContentModeration('work', (m) => onModerationChange?.(m));
  const ban = useBan('oeuvre');
  const report = useReport(account);
  const resume = useResumePosition(work.slug, account);

  // MC-3 — "Proposer une collab" from a work: open the invite modal in from-work mode so the
  // proposer can CHOOSE the collaboration (cherry-pick which creator(s) of this work). No other
  // creator (own work / solo) → keep the deferred stub.
  const [inviteOpen, setInviteOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const otherCreators = account ? work.team.filter((c) => c.id !== account.id) : [];
  const handleProposer = () => {
    if (!account || otherCreators.length === 0) {
      trigger();
      return;
    }
    setInviteOpen(true);
  };
  // F-22: genre badge links to the Découvrir genre facet when the label resolves to a vocabulary id.
  const genreId = resolveGenreId(work.genre);

  const [reactionState, setReactionState] = useState<ReactionViewerState>({ liked: false, saved: false });
  useEffect(() => {
    if (!account) {
      setReactionState({ liked: false, saved: false });
      return;
    }
    let cancelled = false;
    api
      .getReactionState('work', [work.slug])
      .then((state) => {
        if (!cancelled) setReactionState(state[work.slug] ?? { liked: false, saved: false });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, work.slug]);

  // DR-15: « Suivre les sorties » (ReleaseFollow), shared with the calendar's per-work toggle.
  const [followsReleases, setFollowsReleases] = useState(false);
  const [followError, setFollowError] = useState(false);
  useEffect(() => {
    setFollowsReleases(false);
    if (!account) return;
    let cancelled = false;
    api.getReleaseFollow(work.slug).then((r) => !cancelled && setFollowsReleases(r.following)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, work.slug]);
  // DR-3 « Masquer cette série »: the viewer's own flag, read once signed in.
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setHidden(false);
    if (!account) return;
    let cancelled = false;
    api.getWorkHidden(work.slug).then((r) => !cancelled && setHidden(r.hidden)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, work.slug]);
  const toggleHidden = () =>
    gate(() => {
      const next = !hidden;
      api
        .setWorkHidden(work.slug, next)
        .then(() => {
          setHidden(next);
          setToast(next ? 'Série masquée de vos listes de découverte' : 'Série de nouveau visible dans vos listes');
        })
        .catch(fail);
    });
  const markRead = () => gate(() => api.markWorkRead(work.slug).then(() => setToast('Série marquée comme lue')).catch(fail));

  const toggleReleaseFollow = () => {
    if (!account) return trigger(); // signed out: the shared redirect to sign-in
    const next = !followsReleases;
    setFollowsReleases(next);
    setFollowError(false);
    api.setReleaseFollow(work.slug, next).catch(() => {
      setFollowsReleases(!next);
      setFollowError(true);
    });
  };

  const { lock } = useReadOnly(); // Task 25: « Voir en tant que » is read-only
  const like = useReaction({
    targetType: 'work',
    targetId: work.slug,
    kind: 'like',
    account,
    initialActive: reactionState.liked,
    initialCount: work.likeCount,
  });
  const save = useReaction({
    targetType: 'work',
    targetId: work.slug,
    kind: 'save',
    account,
    initialActive: reactionState.saved,
    initialCount: work.favoriteCount,
  });

  return (
    <section className="ep-oeuvre-hero">
      <div className="ep-oeuvre-hero-back">
        <BackButton fallbackHref="/decouvrir" fallbackLabel="Retour au catalogue" />
      </div>
      <div className="ep-oeuvre-hero-inner">
        <div
          className="ep-oeuvre-cover"
          style={{
            aspectRatio: '3 / 4',
            border: '1px solid var(--line)',
            borderRadius: 4,
            overflow: 'hidden',
            position: 'relative',
            ...coverStyle(work.id, work.cover),
          }}
        >
        </div>

        <div className="ep-oeuvre-hero-info" style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
            {/* Series status — red is reserved for states (redesign « EN COURS »). */}
            <span style={{ ...heroBadge, border: '1px solid var(--red)', background: 'var(--red)', color: '#fff' }}>
              {work.complete ? 'Terminé' : 'En cours'}
            </span>
            <span style={heroBadge}>{work.audienceRating}</span>
            {genreId ? (
              <Link
                href={`/decouvrir?${filtersToQuery({ ...EMPTY_FILTERS, genre: [genreId] })}`}
                aria-label={`Filtrer par ${work.genre}`}
                className="ep-tag-chip"
                style={heroBadge}
              >
                {work.genre}
              </Link>
            ) : (
              <span style={heroBadge}>{work.genre}</span>
            )}
          </div>

          <h1 className="ep-oeuvre-title" style={{ fontFamily: 'var(--font-display)', lineHeight: 0.92, textTransform: 'uppercase', margin: 0 }}>
            {work.title}
          </h1>

          <CreditsRow team={work.team} account={account} />

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px 18px', fontSize: 13, color: 'var(--bar-soft)', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={like.toggle}
              disabled={!!revoked} // AD-4: read-only while revoked (the API refuses reactions on it anyway)
              {...lock}
              aria-pressed={like.active}
              aria-label={like.active ? "Retirer le j'aime" : "J'aime"}
              className="ep-like-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                minHeight: 44,
                padding: 0,
                border: 'none',
                background: 'none',
                cursor: revoked ? 'default' : 'pointer',
                font: 'inherit',
                color: 'inherit',
              }}
            >
              <HeartIcon size={16} filled={like.active} style={{ color: like.active ? 'var(--red)' : 'var(--bar-text)' }} />
              <b style={{ color: 'var(--bar-text)', fontSize: 15 }}>{formatLikeCount(like.count)}</b> j&apos;aime
            </button>
            <span>
              <b style={{ color: 'var(--bar-text)', fontSize: 15 }}>{formatLikeCount(work.readCount)}</b> lectures
            </span>
            <span>
              <b style={{ color: 'var(--bar-text)', fontSize: 15 }}>{work.chapterCount}</b> chapitre{work.chapterCount > 1 ? 's' : ''}
            </span>
          </div>

          {!revoked && (
            <div style={{ display: 'flex', gap: 10, marginTop: 4, flexWrap: 'wrap' }}>
              <Link
                href={resume ? `/lecteur/${work.slug}?chapitre=${resume.chapterNumber}&page=${resume.page}` : `/lecteur/${work.slug}`}
                aria-label={
                  resume
                    ? `Reprendre la lecture : chapitre ${resume.chapterNumber}, page ${resume.page} sur ${resume.totalPages}`
                    : undefined
                }
                className="ep-btn-primary"
                style={{ padding: '12px 22px', textDecoration: 'none', whiteSpace: 'nowrap' }}
              >
                {resume ? `Reprendre au ch. ${resume.chapterNumber}` : 'Lire'}
              </Link>
              <button
                type="button"
                onClick={save.toggle}
                aria-pressed={save.active}
                aria-label={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
                className="ep-oeuvre-ghost"
                {...lock}
              >
                {save.active ? (
                  <CheckIcon key="check" size={13} className="ep-icon-pop" />
                ) : (
                  <PlusIcon key="plus" size={13} className="ep-icon-pop" />
                )}
                {save.active ? 'Dans ma liste' : 'Ma liste'}
              </button>
              {/* MR-1: the drawn « Soutenir » chooser; sign-in is asked for there, before any payment. */}
              <button type="button" onClick={() => setSupportOpen(true)} className="ep-oeuvre-ghost" style={{ padding: '12px 16px' }} {...lock}>
                Soutenir
              </button>
              <OverflowMenu
                label="Plus d'actions sur l'œuvre"
                width={246}
                triggerStyle={{ background: 'transparent', color: 'var(--bar-soft)', border: '1px solid var(--bar-line)', padding: '12px 14px', minHeight: 44, fontSize: 13, fontWeight: 700 }}
              >
                {(close) => (
                  <>
                    <MenuItem onClick={() => { close(); setShareOpen(true); }}>Partager le lien</MenuItem>
                    <MenuItem onClick={() => { close(); if (account && save.active) setToast('Déjà dans Ma liste'); else save.toggle(); }}>
                      Copier vers Ma liste
                    </MenuItem>
                    {menuRule}
                    <MenuItem onClick={() => { close(); toggleReleaseFollow(); }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        {followsReleases ? 'Ne plus suivre les sorties' : 'Suivre les sorties'}<span style={menuHint}>notification</span>
                      </span>
                    </MenuItem>
                    <MenuItem onClick={() => { close(); markRead(); }}>Marquer comme lu</MenuItem>
                    {menuRule}
                    <MenuItem onClick={() => { close(); report.open({ type: 'work', id: work.id }); }}>Signaler l&apos;œuvre</MenuItem>
                    <MenuItem onClick={() => { close(); toggleHidden(); }}>{hidden ? 'Ne plus masquer cette série' : 'Masquer cette série'}</MenuItem>
                    {menuRule}
                    <MenuItem onClick={() => { close(); handleProposer(); }}>Proposer une collab</MenuItem>
                  </>
                )}
              </OverflowMenu>
            </div>
          )}

          {notice && (
            <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--bar-soft)', fontWeight: 700 }}>
              Bientôt disponible
            </p>
          )}

          {followError && (
            <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
              Impossible de modifier le suivi des sorties, réessayez.
            </p>
          )}

          {(like.error || save.error) && (
            <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
              Une erreur est survenue, réessayez.
            </p>
          )}

          {staff && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                flexWrap: 'wrap',
                border: '1px solid var(--bar-line)',
                borderRadius: 4,
                padding: '10px 14px',
              }}
            >
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.05em',
                  background: 'var(--red)',
                  color: '#fff',
                  borderRadius: 4,
                  padding: '3px 9px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <ShieldIcon size={12} /> MODÉRATION
              </span>
              <span style={{ fontSize: 12, color: 'var(--bar-muted)' }}>Visible par la modération uniquement</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                {!revoked && (
                  <button type="button" onClick={() => moderation.revoke(work.id)} className="ep-oeuvre-ghost" style={{ padding: '7px 12px', fontSize: 12 }}>
                    <FlagIcon size={12} /> Révoquer l&apos;œuvre
                  </button>
                )}
                {can('admin') && work.team.some((c) => c.id !== account?.id) && (
                  <button type="button" onClick={() => ban.open(work.team.filter((c) => c.id !== account?.id).map((c) => ({ id: c.id, name: c.name })), work.id)} className="ep-oeuvre-ghost" style={{ padding: '7px 12px', fontSize: 12 }}>
                    <BanIcon size={12} /> Sanctionner ce compte
                  </button>
                )}
                <Link href="/admin" className="ep-btn-primary" style={{ padding: '7px 12px', fontSize: 12, textDecoration: 'none' }}>
                  ↪ Dashboard
                </Link>
              </span>
            </div>
          )}

          {revoked && (
            <RevokedBanner
              type="work"
              moderation={revoked}
              onRestore={staff ? () => moderation.restore(work.id) : undefined}
              busy={moderation.busyId === work.id}
            />
          )}
        </div>

        {resume && (
          <ResumeProgress
            chapterNumber={resume.chapterNumber}
            workTitle={resume.workTitle}
            page={resume.page}
            totalPages={resume.totalPages}
            updatedAt={resume.updatedAt}
            unit={work.format === 'Roman' ? 'page' : 'planche'}
          />
        )}
      </div>

      {shareOpen && <ShareModal targetType="work" targetId={work.id} account={account} onClose={() => setShareOpen(false)} />}
      {supportOpen && <SupportChooser work={work} onClose={() => setSupportOpen(false)} />}
      {inviteOpen && (
        <InviteModal
          fromWork={{
            workId: work.id,
            title: work.title,
            collabOpen: !!work.collabOpen,
            // MC-3 Mode B: a current member never asks to join their own team (a former co-author may).
            member: work.team.some((c) => c.id === account?.id && !c.former),
            creators: otherCreators.map((c) => ({
              userId: c.id,
              name: c.name,
              avatarUrl: c.avatar,
              subtitle: [ROLE_LABEL[c.role as CreatorRole] ?? c.role, c.city].filter(Boolean).join(', '),
            })),
          }}
          onClose={() => setInviteOpen(false)}
        />
      )}
      {report.element}
      <Toast message={toast} />
      {moderation.element}{ban.element}
    </section>
  );
}
