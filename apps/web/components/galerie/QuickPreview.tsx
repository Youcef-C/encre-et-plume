'use client';

// DR-5 FE-10 — quick-preview overlay. Redesign P6 « Aperçu rapide »: a 420px surface panel with an
// ink border, a header row (Anton 11 tracked "Aperçu rapide" + close), a 210px image, the Anton title
// and a meta row "par <artist> ♥ N · <catégorie> … Voir l'illustration →". role="dialog" aria-modal;
// Esc + backdrop-click + close-button all dismiss; focus moves in on open and returns to the trigger
// on close (handled by the caller, GalerieClient). The like count uses the red token (the redesign's
// gold has no token).
import { useEffect, useRef } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import Link from 'next/link';
import type { GalleryPreview } from '@encre-et-plume/shared';
import { formatLikeCount } from '../../lib/home';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import { HeartIcon, XIcon } from '../icons';
import Cover18Overlay from '../age/Cover18Overlay';

export type QuickPreviewState = 'loading' | 'error' | 'ready';

export default function QuickPreview({
  id,
  state,
  preview,
  onClose,
}: {
  id: string;
  state: QuickPreviewState;
  preview: GalleryPreview | null;
  onClose: () => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const { account } = useSession();
  const cleared = useAgeCleared(account);

  useEffect(() => {
    dialogRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      role="presentation"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        background: 'rgba(22,19,15,.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={preview?.title ?? 'Aperçu rapide'}
        tabIndex={-1}
        style={{
          position: 'relative',
          background: 'var(--surface)',
          color: 'var(--ink)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          width: 420,
          maxWidth: '100%',
          maxHeight: '90dvh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ flex: 'none', padding: '11px 48px 11px 14px', borderBottom: '1px solid var(--line)' }}>
          <span style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Aperçu rapide
          </span>
        </div>
        {/* Out of flow (absolute, anchored to the panel) so it never shifts the content — the
            Round 2 fix; it sits in the header row's right end like the redesign's ✕. */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 44,
            height: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            background: 'none',
            color: 'var(--muted2)',
            cursor: 'pointer',
            padding: 0,
          }}
        >
          <XIcon size={14} />
        </button>

        <div style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* DR-14 F16: a skeleton, so a transient failure that keeps waiting still looks like a card. */}
          {state === 'loading' && (
            <div role="status" aria-label="Chargement de l'aperçu…" className="ep-skeleton-delayed" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ height: 210, background: 'var(--chip)', borderRadius: 4, opacity: 0.5 }} />
              <div style={{ height: 22, width: '60%', background: 'var(--chip)', borderRadius: 4, opacity: 0.5 }} />
              <div style={{ height: 14, width: '40%', background: 'var(--chip)', borderRadius: 4, opacity: 0.5 }} />
            </div>
          )}

          {state === 'error' && (
            <p role="alert" style={{ padding: '20px 0', margin: 0, textAlign: 'center', fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>
              Impossible de charger cet aperçu.
            </p>
          )}

          {state === 'ready' && preview && (
            <>
              <div
                data-testid="quick-preview-cover"
                role="img"
                aria-label={preview.title}
                style={{
                  position: 'relative',
                  height: 210,
                  flex: 'none',
                  border: '1px solid var(--line)',
                  borderRadius: 4,
                  overflow: 'hidden',
                  ...coverStyle(id, preview.image),
                }}
              >
                <Cover18Overlay is18plus={preview.is18plus} cleared={cleared} label="Illustration 18+" />
              </div>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: 24, lineHeight: 1, textTransform: 'uppercase' }}>
                {preview.title}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, flexWrap: 'wrap' }}>
                <span>
                  par <b>{preview.artistName}</b>
                </span>
                <span
                  aria-label={`${formatLikeCount(preview.likeCount)} j'aime`}
                  style={{ color: 'var(--red-text)', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <HeartIcon size={12} /> {formatLikeCount(preview.likeCount)}
                </span>
                <span style={{ color: 'var(--muted2)' }}>{preview.categoryLabel}</span>
                <Link
                  href={`/illustration/${preview.id}`}
                  style={{ marginLeft: 'auto', fontWeight: 700, color: 'var(--red-text)', textDecoration: 'none' }}
                >
                  Voir l&apos;illustration →
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
