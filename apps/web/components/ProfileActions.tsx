'use client';

// F-7 / P8 — visitor action row + « ⋯ » menu of the public profile (redesign P8: Suivre · Se
// connecter · Message · ⋯). Suivre stays a presentational stub (PUB-4); Se connecter is MC-8; Message
// opens the DM in the floating widget (MC-9). MC-3 « Proposer une collaboration »: the redesign
// draws it inside the aside « Recherche de partenaire » card, which only exists for a seeking
// profile — so the row carries it for a non-seeking one (a collab can be proposed to anyone).
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AccountSummary, ConnectionState, ProfileResponse, ApiError } from '@encre-et-plume/shared';
import { CheckIcon } from './icons';
import InviteModal, { type InviteRecipient } from './collab/InviteModal';
import OverflowMenu, { MenuItem } from './OverflowMenu';
import BlockConfirmModal from './blocks/BlockConfirmModal';
import type { ProfileTab } from './ProfileTabs';
import { useMessaging } from '../lib/messaging';
import { usePersonalAction } from '../lib/usePersonalAction';
import { createBlock, deleteBlock, sendConnectionRequest, withdrawConnectionRequest, removeContact } from '../lib/api';

const btn: React.CSSProperties = { fontSize: 12, padding: '10px 14px', whiteSpace: 'nowrap' };

// MC-8 (D12): a single button whose label swaps to the "undo" action on hover/focus (Twitter
// follow→unfollow pattern). Clicking always performs the undo action; the visible rest label shows
// the current state. aria-label stays the action so screen readers announce what a click does.
// The undo face is the destructive two-step idiom (.ep-btn-danger-outline).
function HoverSwapButton({
  restLabel,
  hoverLabel,
  ariaLabel,
  onClick,
}: {
  restLabel: React.ReactNode;
  hoverLabel: string;
  ariaLabel: string;
  onClick: () => void;
}) {
  const [active, setActive] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      className={active ? 'ep-btn-danger-outline' : 'ep-btn-secondary'}
      style={{ ...btn, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, minWidth: 150 }}
    >
      {active ? hoverLabel : restLabel}
    </button>
  );
}

/** MC-3 invite trigger — owns its modal so both the action row and the aside card can host it. */
export function ProposeCollabButton({
  profile,
  account,
  className = 'ep-btn-secondary',
  style = btn,
}: {
  profile: ProfileResponse;
  account: AccountSummary | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const recipient: InviteRecipient = {
    userId: profile.userId,
    name: profile.displayName,
    avatarUrl: profile.avatar,
    subtitle: profile.roleLine,
  };
  return (
    <>
      <button
        type="button"
        onClick={() => (account ? setOpen(true) : router.push('/connexion'))}
        className={className}
        style={style}
      >
        Proposer une collaboration
      </button>
      {open && <InviteModal recipient={recipient} onClose={() => setOpen(false)} />}
    </>
  );
}

export default function ProfileActions({
  profile,
  account,
  hasBlocked: hasBlockedProp,
  onBlockedChange,
  onShowTab,
}: {
  profile: ProfileResponse;
  account: AccountSummary | null;
  // MC-10 round 2 (F9) — block state can be lifted to the parent so the "Bloqué" pill renders
  // next to the name (ProfilePageClient) while the block/unblock actions stay here. Controlled
  // when `hasBlocked` is passed; falls back to internal state otherwise (standalone/tests).
  hasBlocked?: boolean;
  onBlockedChange?: (blocked: boolean) => void;
  /** « Voir les œuvres / les collections » in the ⋯ menu switch the profile tab (omitted → items hidden). */
  onShowTab?: (tab: ProfileTab) => void;
}) {
  const router = useRouter();
  const { openDm } = useMessaging();
  // PUB-6 « Signaler » is not built yet: the app-wide personal-action stub (« Bientôt disponible »).
  const report = usePersonalAction(account);
  const [blockOpen, setBlockOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncontrolledBlocked, setUncontrolledBlocked] = useState(Boolean(profile.viewerHasBlocked));
  const hasBlocked = hasBlockedProp !== undefined ? hasBlockedProp : uncontrolledBlocked;
  const setHasBlocked = (blocked: boolean) => {
    setUncontrolledBlocked(blocked);
    onBlockedChange?.(blocked);
  };
  const isSelf = Boolean(account) && account?.id === profile.userId;
  // Personal actions (connect, mute, block, report) only make sense for a signed-in visitor on
  // someone else's profile.
  const canAct = Boolean(account) && !isSelf;
  const say = (msg: string) => {
    setError(null);
    setNotice(msg);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError((e as ApiError).message);
  };

  async function handleUnblock() {
    try {
      await deleteBlock(profile.userId, 'block');
      setHasBlocked(false);
      say('Compte débloqué.');
    } catch (e) {
      fail(e);
    }
  }

  async function handleMute() {
    try {
      await createBlock({ userId: profile.userId, kind: 'mute' }); // idempotent server-side
      say('Profil masqué.');
    } catch (e) {
      fail(e);
    }
  }

  async function handleMessage() {
    if (!account) {
      router.push('/connexion');
      return;
    }
    // openDm opens the widget; it hands back the server's neutral copy when the DM is refused.
    const refused = await openDm(profile.userId);
    if (refused) {
      setNotice(null);
      setError(refused);
    }
  }

  const profileUrl = () => `${window.location.origin}/${profile.slug}`;
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(profileUrl());
      say('Lien copié.');
    } catch {
      setNotice(null);
      setError('Impossible de copier le lien.');
    }
  }
  async function share() {
    if (!navigator.share) return copyLink();
    try {
      await navigator.share({ title: profile.displayName, url: profileUrl() });
    } catch {
      // ponytail: dismissing the native share sheet rejects — nothing to report.
    }
  }

  // MC-8 (D12): the "Se connecter" CTA reflects the viewer→owner connection state, seeded from the
  // server field and updated locally after send/withdraw. Only wired for a signed-in non-owner.
  const [connState, setConnState] = useState<ConnectionState>(profile.connectionState ?? 'none');

  async function handleConnect() {
    setError(null);
    try {
      await sendConnectionRequest(profile.userId);
      setConnState('pending_out');
    } catch (e) {
      fail(e);
    }
  }

  async function handleWithdraw() {
    setError(null);
    try {
      await withdrawConnectionRequest(profile.userId);
      setConnState('none');
    } catch (e) {
      fail(e);
    }
  }

  async function handleDisconnect() {
    setError(null);
    try {
      await removeContact(profile.userId);
      setConnState('none');
    } catch (e) {
      fail(e);
    }
  }

  function connectCta() {
    // MC-10 soft-block: blocking severs the connection (server deletes the pair row for both
    // sides). Once blocked, no connection CTA at all — "Débloquer" lives in the overflow.
    if (hasBlocked) return null;
    // Anon / owner: connectionState is always 'none' server-side — plain unwired stub.
    if (!canAct || connState === 'none') {
      return (
        <button type="button" onClick={canAct ? handleConnect : undefined} className="ep-btn-secondary" style={btn}>
          Se connecter
        </button>
      );
    }
    if (connState === 'pending_out') {
      // Single button: "Demande envoyée" → "Annuler la demande" on hover (click withdraws).
      return (
        <HoverSwapButton
          restLabel="Demande envoyée"
          hoverLabel="Annuler la demande"
          ariaLabel={`Annuler la demande de connexion à ${profile.displayName}`}
          onClick={handleWithdraw}
        />
      );
    }
    if (connState === 'pending_in') {
      return (
        <Link href="/contacts" className="ep-btn-secondary" style={{ ...btn, textDecoration: 'none' }}>
          Répondre
        </Link>
      );
    }
    // connected — single button: "Connecté" → "Se déconnecter" on hover (click disconnects).
    return (
      <HoverSwapButton
        restLabel={
          <>
            <CheckIcon size={13} style={{ color: 'var(--green)' }} />
            Connecté
          </>
        }
        hoverLabel="Se déconnecter"
        ariaLabel={`Se déconnecter de ${profile.displayName}`}
        onClick={handleDisconnect}
      />
    );
  }

  // A fragment: the buttons are flex items of the page's `.pp-actions` row (ProfilePageClient).
  return (
    <>
      <button type="button" className="ep-btn-primary" style={{ ...btn, padding: '10px 16px' }}>
        Suivre
      </button>
      {connectCta()}
      {!hasBlocked && (
        <button type="button" onClick={() => void handleMessage()} className="ep-btn-secondary" style={btn}>
          Message
        </button>
      )}
      {/* A seeking profile carries this CTA in its aside « Recherche de partenaire » card. */}
      {!profile.seeking?.active && <ProposeCollabButton profile={profile} account={account} />}

      {!isSelf && (
        <OverflowMenu
          label={`Plus d'actions sur le profil de ${profile.displayName}`}
          width={254}
          triggerStyle={{ fontSize: 12, fontWeight: 700, padding: '10px 12px' }}
        >
          {(close) => (
            <>
              {/* MR-1: the redesign's row has no « Soutenir »; the creator's support page lives here. */}
              <MenuItem onClick={() => { close(); router.push(`/soutenir/profil/${profile.slug}`); }}>Soutenir {profile.displayName}</MenuItem>
              <MenuItem onClick={() => { close(); void share(); }}>Partager le profil</MenuItem>
              <MenuItem onClick={() => { close(); void copyLink(); }}>Copier le lien</MenuItem>
              {onShowTab && (
                <>
                  <div role="separator" className="pp-menu-sep" />
                  <MenuItem onClick={() => { close(); onShowTab('Œuvres publiées'); }}>Voir les œuvres</MenuItem>
                  <MenuItem onClick={() => { close(); onShowTab('Collections'); }}>Voir les collections</MenuItem>
                </>
              )}
              {canAct && (
                <>
                  <div role="separator" className="pp-menu-sep" />
                  <MenuItem onClick={() => { close(); void handleMute(); }}>Masquer ce profil</MenuItem>
                  {hasBlocked ? (
                    <MenuItem onClick={() => { close(); void handleUnblock(); }}>
                      Débloquer {profile.displayName}
                    </MenuItem>
                  ) : (
                    <MenuItem onClick={() => { close(); setBlockOpen(true); }}>
                      Bloquer {profile.displayName}
                    </MenuItem>
                  )}
                  <MenuItem onClick={() => { close(); report.trigger(); }}>Signaler</MenuItem>
                  <div className="pp-menu-note">
                    Bloquer coupe les messages et retire le profil de vos listes, sans le prévenir.
                  </div>
                </>
              )}
            </>
          )}
        </OverflowMenu>
      )}

      {/* MC-10 (F9): the "Bloqué" pill is rendered next to the name by ProfilePageClient, not in
          this action row (it crowded the buttons). The overflow above still flips Bloquer/Débloquer. */}
      <p role="status" aria-live="polite" className="pp-notice">
        {report.notice ? 'Bientôt disponible' : notice}
      </p>
      {error && (
        <p role="alert" className="pp-notice" style={{ fontWeight: 700, color: 'var(--red-text)' }}>
          {error}
        </p>
      )}

      {blockOpen && (
        <BlockConfirmModal
          user={{ userId: profile.userId, name: profile.displayName }}
          onClose={() => setBlockOpen(false)}
          onBlocked={() => {
            setBlockOpen(false);
            setHasBlocked(true);
            // Soft-block severs any connection server-side; reflect it locally so the CTA doesn't
            // keep showing "Connecté"/"Demande envoyée" for a now-broken relation.
            setConnState('none');
            say('Compte bloqué.');
          }}
        />
      )}
    </>
  );
}
