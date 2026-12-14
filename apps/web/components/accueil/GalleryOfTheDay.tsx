'use client';

// 4A — rail « Galerie du jour ». Replica of the redesign Accueil rail card (Studio - Directions, #4a):
// eyebrow, 3×2 grid of square thumbnails, caption « « titre » · artiste ».
// Data: the gallery's default « tendance » order (GET /illustrations), first six. The redesign's
// « et 23 autres aujourd'hui » is omitted: the API has no per-day count.
import Link from 'next/link';
import type { GalleryIllustrationCard } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';
import Parts from '../Parts';

export default function GalleryOfTheDay({ items }: { items: GalleryIllustrationCard[] }) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  if (items.length === 0) return null;
  const first = items[0]!;

  return (
    <section aria-labelledby="acc-gallery-title" className="acc-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 11 }}>
      <h2
        id="acc-gallery-title"
        style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700, margin: 0 }}
      >
        Galerie du jour
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
        {items.slice(0, 6).map((it) => (
          <Link
            key={it.id}
            href={`/illustration/${it.id}`}
            aria-label={`${it.title}, ${it.artistName}`}
            style={{
              position: 'relative',
              overflow: 'hidden',
              aspectRatio: '1',
              borderRadius: 4,
              backgroundColor: 'var(--thumb)',
              backgroundImage: it.thumbnail
                ? `url(${it.thumbnail})`
                : 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 9px)',
              backgroundSize: it.thumbnail ? 'cover' : undefined,
              backgroundPosition: 'center',
            }}
          >
            <Cover18Overlay is18plus={it.is18plus} cleared={cleared} label="Illustration 18+" />
          </Link>
        ))}
      </div>
      <span style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
        <Parts lead items={[`« ${first.title} »`, first.artistName]} />
      </span>
    </section>
  );
}
