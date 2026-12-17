'use client';

// 4A — « Œuvres populaires ». Replica of the redesign Accueil section (Studio - Directions, #4a): four
// surface cards — 48×64 cover, title, « genre · N ch. », red count.
// Data: the catalogue's default « populaires » order (GET /catalog, likes), first four. The API has no
// monthly read count, so the red line is the real like count (« N j'aime ») and the subtitle says
// « les plus aimées » instead of the redesign's « les plus lues ce mois-ci ».
import Link from 'next/link';
import type { CatalogWorkCard } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { HeartIcon } from '../icons';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';
import Parts from '../Parts';

export default function PopularWorks({ items }: { items: CatalogWorkCard[] }) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  if (items.length === 0) return null;

  return (
    <section className="acc-section" aria-labelledby="acc-popular-title">
      <div className="acc-head">
        <h2 id="acc-popular-title">Œuvres populaires</h2>
        <span className="acc-head-sub">les plus aimées</span>
        <Link href="/decouvrir" className="acc-head-link">
          Tout voir
        </Link>
      </div>
      <div className="acc-popular">
        {items.slice(0, 4).map((w) => (
          <Link key={w.id} href={`/oeuvre/${w.slug}`} className="acc-card" style={{ display: 'flex', gap: 12, padding: 12, alignItems: 'center', minWidth: 0 }}>
            <span data-testid="popular-cover" className="acc-thumb" style={{ width: 48, height: 64, ...coverStyle(w.id, w.cover) }}>
              <Cover18Overlay is18plus={w.is18plus} cleared={cleared} label="Œuvre 18+" />
            </span>
            <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <b className="acc-ellipsis" style={{ fontSize: 13 }}>
                {w.title}
              </b>
              <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
                <Parts lead items={[w.genre, `${w.chapterCount} ch.`]} />
              </span>
              <span
                role="img"
                aria-label={`${w.likeCount.toLocaleString('fr-FR')} j'aime`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}
              >
                <HeartIcon size={11} />
                {w.likeCount.toLocaleString('fr-FR')}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
