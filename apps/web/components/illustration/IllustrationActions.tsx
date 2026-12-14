'use client';

// DR-6 / DR-9 — illustration action card. Redesign P19 (top of the aside): "♥ J'aime" (outline),
// "＋ Ma liste" (ink) and a "⋯" menu. J'aime / Ma liste are the real DR-9 toggles (red when active);
// the like count is shown in the byline, so it is reported up via `onLikeCount`. The ⋯ menu is the
// redesign's grouping: Visiteur (Copier le lien · Voir les autres illustrations · Proposer une collab)
// and, for the owner, Si c'est la vôtre (Modifier l'illustration · Gérer les collections) — Signaler
// is the PUB-6 report modal. "Ajouter à une collection" (a visitor adding someone else's illustration)
// has no backend and is omitted; the redesign's « Enregistrer dans » popover is marked "à valider",
// so Ma liste keeps saving in one click.
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AccountSummary, IllustrationDetail, ReactionViewerState } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import ShareModal from '../ShareModal';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { useReaction } from '../../lib/useReaction';
import { useReport } from '../../lib/useReport';
import { CheckIcon, HeartIcon, PlusIcon } from '../icons';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import InviteModal, { type InviteRecipient } from '../collab/InviteModal';

const actionBtn: React.CSSProperties = {
  flex: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  padding: 10,
  whiteSpace: 'nowrap',
};
const menuHead: React.CSSProperties = {
  padding: '6px 13px 4px',
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};
const menuSep: React.CSSProperties = { height: 1, background: 'var(--line)', margin: '5px 0' };
const note: React.CSSProperties = { margin: '8px 0 0', fontSize: 12, color: 'var(--muted)', fontWeight: 700 };

export default function IllustrationActions({
  detail,
  account,
  onLikeCount,
  onEdit,
  onManageCollections,
}: {
  detail: IllustrationDetail;
  account: AccountSummary | null;
  /** Live like count (after a toggle) for the byline. */
  onLikeCount?: (count: number) => void;
  /** Owner-only menu entries. */
  onEdit?: () => void;
  onManageCollections?: () => void;
}) {
  const router = useRouter();
  const { trigger, notice } = usePersonalAction(account);
  const report = useReport(account);
  const [copied, setCopied] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const { artist } = detail;
  const isOwner = !!account && account.id === artist.id;

  const [reactionState, setReactionState] = useState<ReactionViewerState>({ liked: false, saved: false });
  useEffect(() => {
    if (!account) {
      setReactionState({ liked: false, saved: false });
      return;
    }
    let cancelled = false;
    api
      .getReactionState('illustration', [detail.id])
      .then((state) => {
        if (!cancelled) setReactionState(state[detail.id] ?? { liked: false, saved: false });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, detail.id]);

  const like = useReaction({
    targetType: 'illustration',
    targetId: detail.id,
    kind: 'like',
    account,
    initialActive: reactionState.liked,
    initialCount: detail.likeCount,
  });
  const save = useReaction({
    targetType: 'illustration',
    targetId: detail.id,
    kind: 'save',
    account,
    initialActive: reactionState.saved,
    initialCount: 0,
  });

  useEffect(() => {
    onLikeCount?.(like.count);
  }, [like.count, onLikeCount]);

  function copyLink() {
    void navigator.clipboard
      ?.writeText(window.location.href)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      })
      .catch(() => {});
  }

  // MC-3 — "Proposer une collab" opens the invite modal for a linked artist (has an Account id).
  const recipient: InviteRecipient | null = artist.id
    ? { userId: artist.id, name: artist.name, avatarUrl: artist.avatar, subtitle: [artist.role, artist.city].filter(Boolean).join(', ') }
    : null;
  const firstName = artist.name.split(' ')[0];
  const collectionsCount = (detail.collections ?? []).length;

  return (
    <div style={{ background: 'var(--surface)', borderRadius: 4, padding: 15 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          onClick={like.toggle}
          aria-pressed={like.active}
          aria-label={like.active ? "Retirer le j'aime" : "J'aime"}
          className={like.active ? 'ep-btn-primary' : 'ep-btn-secondary'}
          style={actionBtn}
        >
          <HeartIcon size={13} /> J&apos;aime
        </button>
        <button
          type="button"
          onClick={save.toggle}
          aria-pressed={save.active}
          aria-label={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
          className={save.active ? 'ep-btn-primary' : 'ep-btn-dark'}
          style={actionBtn}
        >
          {save.active ? (
            <CheckIcon key="check" size={13} className="ep-icon-pop" />
          ) : (
            <PlusIcon key="plus" size={13} className="ep-icon-pop" />
          )}{' '}
          Ma liste
        </button>
        <OverflowMenu label="Plus d'actions" width={274} triggerStyle={{ minWidth: 44, minHeight: 40, fontSize: 13, fontWeight: 700 }}>
          {(close) => (
            <div style={{ padding: '6px 0' }}>
              <div style={menuHead}>Visiteur</div>
              <MenuItem onClick={() => { close(); setShareOpen(true); }}>Partager</MenuItem>
              <MenuItem onClick={() => { close(); copyLink(); }}>Copier le lien</MenuItem>
              {artist.slug && (
                <MenuItem onClick={() => { close(); router.push(`/galerie?artist=${encodeURIComponent(artist.slug ?? '')}`); }}>
                  Voir les autres illustrations de {firstName}
                </MenuItem>
              )}
              {!isOwner && recipient && (
                <MenuItem onClick={() => { close(); if (account) setInviteOpen(true); else trigger(); }}>Proposer une collab</MenuItem>
              )}
              {/* MR-1: support the artist directly (profile scope). */}
              {!isOwner && artist.slug && (
                <MenuItem onClick={() => { close(); router.push(`/soutenir/profil/${artist.slug}`); }}>Soutenir {firstName}</MenuItem>
              )}
              {isOwner ? (
                <>
                  <div style={menuSep} />
                  <div style={menuHead}>Si c&apos;est la vôtre</div>
                  {onEdit && <MenuItem onClick={() => { close(); onEdit(); }}>Modifier l&apos;illustration</MenuItem>}
                  {onManageCollections && (
                    <MenuItem onClick={() => { close(); onManageCollections(); }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        Gérer les collections
                        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>{collectionsCount}</span>
                      </span>
                    </MenuItem>
                  )}
                </>
              ) : (
                <>
                  <div style={menuSep} />
                  <MenuItem accent onClick={() => { close(); report.open({ type: 'illustration', id: detail.id }); }}>
                    <span style={{ fontWeight: 700 }}>Signaler</span>
                  </MenuItem>
                </>
              )}
            </div>
          )}
        </OverflowMenu>
      </div>

      {shareOpen && <ShareModal targetType="illustration" targetId={detail.id} account={account} onClose={() => setShareOpen(false)} />}
      {notice && (
        <p role="status" style={note}>
          Bientôt disponible
        </p>
      )}
      {copied && (
        <p role="status" style={note}>
          Lien copié
        </p>
      )}
      {(like.error || save.error) && (
        <p role="alert" style={{ ...note, color: 'var(--red-text)' }}>
          Une erreur est survenue, réessayez.
        </p>
      )}
      {report.element}
      {inviteOpen && recipient && <InviteModal recipient={recipient} onClose={() => setInviteOpen(false)} />}
    </div>
  );
}
