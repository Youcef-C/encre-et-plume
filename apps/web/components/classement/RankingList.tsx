// DR-7 FE-3 — ranked list. Replica of the redesign CLASSEMENT list (Plateforme - Ecrans, p21): rank
// tile (ink → grey ramp, a red crown over Nº1), 52px 3/4 cover, title + meta, outlined row action.
// The « Dessinateurs & Scénaristes » tab (`creators`) swaps the cover for a round avatar and uses the
// tighter row the redesign draws for it. Title and the action are two separate links (no nested
// interactive elements inside the <li>). Only the first INITIAL_ROWS show until « Voir les N
// premiers » (the API returns the top 50).
'use client';

import { useState, type CSSProperties } from 'react';
import Link from 'next/link';
import type { RankingEntry } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';
import { CrownIcon } from '../icons';

const INITIAL_ROWS = 10;

function overlayLabel(href: string): string {
  return href.startsWith('/illustration/') ? 'Illustration 18+' : 'Œuvre 18+';
}

/** Rank tile colors, per the redesign. 2–4 are theme-invariant greys, defined in classement.css. */
export function rankTileColors(rank: number): CSSProperties {
  if (rank === 1) return { background: 'var(--ink)', color: 'var(--paper)' };
  if (rank <= 4) return { background: `var(--rank-${rank})`, color: `var(--rank-${rank}-ink)` };
  if (rank === 5) return { background: 'var(--chip)', color: 'var(--ink)' };
  return { background: 'var(--paper)', color: rank === 6 ? 'var(--muted)' : 'var(--muted2)' };
}

export default function RankingList({
  items,
  actionLabel = 'Lire',
  creators = false,
}: {
  items: RankingEntry[];
  actionLabel?: string;
  creators?: boolean;
}) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, INITIAL_ROWS);
  const tile = creators ? 34 : 40;

  return (
    <div className="ep-card" style={{ overflow: 'hidden' }}>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {shown.map((item) => (
          <li
            key={item.id}
            aria-label={`Nº${item.rank}, ${item.title}`}
            className="ep-classement-row"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: creators ? 14 : 16,
              padding: creators ? (item.rank === 1 ? '22px 15px 12px' : '12px 15px') : item.rank === 1 ? '24px 18px 14px' : '14px 18px',
              borderBottom: '1px solid var(--line)',
            }}
          >
            <span aria-hidden="true" style={{ position: 'relative', flex: '0 0 auto', display: 'flex' }}>
              {item.rank === 1 && (
                <span style={{ position: 'absolute', top: creators ? -15 : -17, left: '50%', transform: 'translateX(-50%)', color: 'var(--red-text)' }}>
                  <CrownIcon size={creators ? 14 : 16} />
                </span>
              )}
              <span
                style={{
                  width: tile,
                  height: tile,
                  borderRadius: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: 'var(--font-display)',
                  fontSize: creators ? 17 : 19,
                  ...rankTileColors(item.rank),
                }}
              >
                {item.rank}
              </span>
            </span>
            <div
              data-testid="ranking-cover"
              style={{ position: 'relative', width: creators ? 40 : 52, height: creators ? 40 : 70, flex: '0 0 auto' }}
            >
              <div
                aria-hidden="true"
                style={{
                  width: '100%',
                  height: '100%',
                  border: '1px solid var(--line)',
                  borderRadius: creators ? '50%' : 4,
                  ...(creators && !item.cover
                    ? {
                        background: 'var(--chip)',
                        backgroundImage: 'radial-gradient(var(--ink) 1.4px,transparent 1.5px)',
                        backgroundSize: '5px 5px',
                      }
                    : coverStyle(item.id, item.cover)),
                }}
              />
              <Cover18Overlay is18plus={item.is18plus} cleared={cleared} label={overlayLabel(item.href)} />
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Link href={item.href} style={{ color: 'inherit', textDecoration: 'none' }}>
                <b style={{ fontSize: creators ? 14 : 16 }}>{item.title}</b>
              </Link>
              <div style={{ fontSize: creators ? 12 : 13, color: 'var(--muted2)' }}>{item.meta}</div>
            </div>
            <Link
              href={item.href}
              aria-label={`${actionLabel}, ${item.title}`}
              className="ep-btn-secondary"
              style={{
                flex: '0 0 auto',
                whiteSpace: 'nowrap',
                textDecoration: 'none',
                ...(creators ? { fontSize: 12, padding: '7px 12px' } : null),
              }}
            >
              {actionLabel}
            </Link>
          </li>
        ))}
      </ol>
      {!expanded && items.length > INITIAL_ROWS && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          style={{
            display: 'block',
            width: '100%',
            padding: '14px 18px',
            fontSize: 13,
            fontWeight: 700,
            color: 'var(--muted2)',
            textAlign: 'center',
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          Voir les {items.length} premiers
        </button>
      )}
    </div>
  );
}
