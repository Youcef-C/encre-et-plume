// DR-3 FE-5 — « Illustrations & planches » grid. Replica of the redesign P2: square hatched tiles,
// 6 across on desktop (3 on phones, oeuvre.css). Hidden entirely when there are no planches (AC-F7/F14).
import Link from 'next/link';
import type { PlancheDto } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { sectionTitle } from './SynopsisBlock';

export default function PlancheGrid({ planches }: { planches: PlancheDto[] }) {
  if (planches.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 style={sectionTitle}>Illustrations &amp; planches</h2>
      <div className="ep-oeuvre-planches">
        {planches.map((planche) => (
          <Link
            key={planche.id}
            href={`/illustration/${planche.id}`}
            aria-label={planche.caption ?? 'Planche'}
            style={{
              display: 'block',
              aspectRatio: '1',
              border: '1px solid var(--line)',
              borderRadius: 4,
              overflow: 'hidden',
              ...coverStyle(planche.id, planche.image),
            }}
          />
        ))}
      </div>
    </div>
  );
}
