'use client';

// DR-4 FE-6 (F8) — « Chapitre verrouillé », the reader overlay of the redesign P3: header + ✕,
// « Ch. N · Titre » eyebrow, the reason, the tier box (MR-1: the work's entry tier, « 3 € / mois »
// and its name, one perk line, on --red-soft), then « Retour à la série » / « Soutenir ». « Soutenir »
// opens the drawn chooser (SupportChooser); an active subscription then unlocks the premium chapters.
import { useEffect, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import Link from 'next/link';
import type { SupportTierDto } from '@encre-et-plume/shared';
import { getSupportTiers } from '../../lib/api';
import { XIcon } from '../icons';
import Parts from '../Parts';
import SupportChooser from '../soutien/SupportChooser';
import { TierOption } from '../soutien/TierCard';

type Props = {
  chapter: { number: number; title: string | null };
  work: { id: string; slug: string; title: string };
  onClose: () => void;
};

export default function Paywall({ chapter, work, onClose }: Props) {
  useScrollLock();
  const [entryTier, setEntryTier] = useState<SupportTierDto | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    let live = true;
    getSupportTiers('project', work.id)
      .then((p) => live && setEntryTier([...p.tiers].sort((a, b) => a.priceCents - b.priceCents)[0] ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [work.id]);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !choosing) onClose(); // the chooser closes itself first
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, choosing]);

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
            Ce chapitre est réservé. Les soutiens de l&apos;œuvre y ont accès dès maintenant.
          </p>
          {entryTier && <TierOption tier={entryTier} selected />}
        </div>
        <div style={{ padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', gap: 7 }}>
          <Link href={`/oeuvre/${work.slug}`} className="ep-btn-secondary ep-rd-tap" style={{ flex: 1, textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
            Retour à la série
          </Link>
          <button type="button" onClick={() => setChoosing(true)} className="ep-btn-primary ep-rd-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
            Soutenir
          </button>
        </div>
        {choosing && <SupportChooser work={work} onClose={() => setChoosing(false)} />}
      </div>
    </div>
  );
}
