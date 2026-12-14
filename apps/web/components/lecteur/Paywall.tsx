'use client';

// DR-4 FE-6 (F8) — « Chapitre verrouillé », the reader overlay of the redesign P3: header + ✕,
// « Ch. N · Titre » eyebrow, the reason, then « Retour à la série » / « Soutenir ». MR-1/MR-4 (real
// purchase/subscription) aren't built, so « Soutenir » deep-links to the work page's support card
// (/oeuvre/<slug>#soutenir) — an honest stub, no checkout. The redesign's tier box (« 3 € / mois ·
// Marin·e ») is not drawn: the API has no support tiers yet.
import { useEffect } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import Link from 'next/link';
import { XIcon } from '../icons';
import Parts from '../Parts';

type Props = {
  chapter: { number: number; title: string | null };
  workSlug: string;
  onClose: () => void;
};

export default function Paywall({ chapter, workSlug, onClose }: Props) {
  useScrollLock();
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'color-mix(in srgb, var(--bar) 70%, transparent)',
        zIndex: 40,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-paywall-title"
        style={{
          background: 'var(--surface)',
          color: 'var(--ink)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          maxWidth: 300,
          width: '100%',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center' }}>
          <h2
            id="ep-paywall-title"
            style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', margin: 0 }}
          >
            Chapitre verrouillé
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', border: 'none', background: 'none', cursor: 'pointer', color: 'var(--muted2)', padding: 4 }}
          >
            <XIcon size={14} />
          </button>
        </div>
        <div style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
            <Parts lead items={[`Ch. ${chapter.number}`, chapter.title]} />
          </div>
          <p style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', margin: 0 }}>
            Ce chapitre est réservé aux lecteurs qui soutiennent les auteurs. Débloquez-le en devenant soutien du projet.
          </p>
        </div>
        <div style={{ padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', gap: 7 }}>
          <Link href={`/oeuvre/${workSlug}`} className="ep-btn-secondary ep-rd-tap" style={{ flex: 1, textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
            Retour à la série
          </Link>
          <Link href={`/oeuvre/${workSlug}#soutenir`} className="ep-btn-primary ep-rd-tap" style={{ flex: 1, textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
            Soutenir
          </Link>
        </div>
      </div>
    </div>
  );
}
