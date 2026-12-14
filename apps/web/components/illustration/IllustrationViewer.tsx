'use client';

// DR-6 FE-T2 (FE-2, FE-9, FE-10, FE-11) — artwork viewer + fullscreen + admin moderation bar.
// Redesign P19: the artwork sits in a paper frame with a 2px ink border (16px padding), a 560px
// image box with "Cliquer pour agrandir" in its corner; clicking it opens the fullscreen overlay.
// The like / Ma liste / ⋯ actions moved to the aside (IllustrationActions).
import { useState } from 'react';
import Link from 'next/link';
import type { IllustrationDetail, AccountSummary, ContentModeration } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { FlagIcon, ShieldIcon, BanIcon } from '../icons';
import IllustrationFullscreen from './IllustrationFullscreen';
import { canBan, useBan } from '../moderation/BanDialog';
import { RevokedBanner, isModerationStaff, useContentModeration } from '../moderation/ContentModeration';

export default function IllustrationViewer({
  detail,
  account,
  onModerationChange,
}: {
  detail: IllustrationDetail;
  account: AccountSummary | null;
  /** AD-4: a revoke or restore from the moderation bar; the page owns the state. */
  onModerationChange?: (moderation: ContentModeration | null) => void;
}) {
  const { trigger, notice } = usePersonalAction(account);
  const revoked = detail.moderation ?? null;
  const staff = isModerationStaff(account);
  const moderation = useContentModeration('illustration', (m) => onModerationChange?.(m));
  const ban = useBan('illustration');
  const [fullscreen, setFullscreen] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ background: 'var(--paper)', border: '2px solid var(--ink)', borderRadius: 4, padding: 16 }}>
        <div style={{ position: 'relative' }}>
          <div
            role="img"
            aria-label={detail.title}
            className="ep-illus-art"
            style={{ width: '100%', border: '1px solid var(--line)', ...coverStyle(detail.id, detail.image) }}
          />
          <button
            type="button"
            onClick={() => setFullscreen(true)}
            aria-label="Voir en plein écran"
            style={{ position: 'absolute', inset: 0, background: 'transparent', border: 'none', padding: 0, cursor: 'zoom-in' }}
          >
            <span
              aria-hidden="true"
              style={{ position: 'absolute', bottom: 12, right: 14, fontSize: 11, fontWeight: 700, color: 'var(--muted2)', background: detail.image ? 'var(--surface)' : 'transparent', borderRadius: 4, padding: detail.image ? '3px 7px' : 0 }}
            >
              Cliquer pour agrandir
            </span>
          </button>
        </div>
      </div>

      {staff && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            flexWrap: 'wrap',
            borderRadius: 4,
            padding: '10px 14px',
            background: 'var(--bar)',
            color: 'var(--bar-text)',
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
          <span style={{ fontSize: 12, opacity: 0.7 }}>Visible par la modération uniquement</span>
          {!revoked && (
            <button
              type="button"
              onClick={() => moderation.revoke(detail.id)}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <FlagIcon size={12} /> Révoquer l&apos;illustration
            </button>
          )}
          {canBan(account) && detail.artist.id && (
            <button
              type="button"
              onClick={() => ban.open([{ id: detail.artist.id!, name: detail.artist.name }], detail.id)}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={{ marginLeft: revoked ? 'auto' : undefined, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <BanIcon size={12} /> Bannir ce compte
            </button>
          )}
          <Link href="/admin" className="ep-btn-compact ep-btn-compact--primary" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
            ↪ Dashboard
          </Link>
        </div>
      )}

      {revoked && (
        <RevokedBanner
          type="illustration"
          moderation={revoked}
          onRestore={staff ? () => moderation.restore(detail.id) : undefined}
          busy={moderation.busyId === detail.id}
        />
      )}

      {notice && (
        <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--muted)', fontWeight: 700 }}>
          Bientôt disponible
        </p>
      )}

      {moderation.element}{ban.element}

      {fullscreen && <IllustrationFullscreen detail={detail} onClose={() => setFullscreen(false)} />}
    </div>
  );
}
