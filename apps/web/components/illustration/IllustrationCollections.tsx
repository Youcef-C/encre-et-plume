'use client';

// DR-12 (2026-07-09) — illustration-detail Collections box. Redesign P19: a surface card with the
// "COLLECTIONS" label + red "Tout voir", then 104px collection covers (3:4, closed by a 2px ink
// rule) with the title under each, in a horizontally scrollable strip. Each card is a focusable
// <Link> to the collection Œuvre. The owner also gets "Gérer les collections" (`onManage` — the
// modal lives in IllustrationClient so the ⋯ menu opens the same one). The illustration's own
// hashtags remain owned by EditIllustrationForm.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { AccountSummary, IllustrationDetail } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { ChevronLeftIcon, ChevronRightIcon } from '../icons';

// Overlay arrow — absolute, vertically centred on the carousel edge (like HeroCarousel), not beside the card.
function overlayArrow(side: 'left' | 'right'): React.CSSProperties {
  return {
    position: 'absolute',
    top: '50%',
    [side]: -6,
    transform: 'translateY(-50%)',
    zIndex: 2,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 30,
    height: 30,
    background: 'var(--surface)',
    color: 'var(--ink)',
    border: '1px solid var(--line)',
    borderRadius: 4,
    cursor: 'pointer',
    fontFamily: 'inherit',
    padding: 0,
  };
}

export default function IllustrationCollections({
  detail,
  account,
  onManage,
}: {
  detail: IllustrationDetail;
  account: AccountSummary | null;
  /** Owner-only: opens the « Gérer les collections » modal. */
  onManage?: () => void;
}) {
  const isOwner = !!account && account.id === detail.artist.id;
  const collections = detail.collections ?? [];

  // Horizontally scrollable strip: all cards render; ~2 are visible; the user swipes (touch/
  // trackpad) or drags (mouse) through them, and the overlay arrows page by ~2. Arrow visibility
  // is driven by the real scroll position (measured from the ref), so each hides at the true end.
  const stripRef = useRef<HTMLDivElement>(null);
  const [arrows, setArrows] = useState({ prev: false, next: false });
  const drag = useRef({ down: false, startX: 0, startLeft: 0, moved: false });

  const updateArrows = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const overflow = el.scrollWidth - el.clientWidth > 1;
    setArrows({
      prev: overflow && el.scrollLeft > 1,
      next: overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    });
  }, []);

  useEffect(() => {
    updateArrows();
    window.addEventListener('resize', updateArrows);
    return () => window.removeEventListener('resize', updateArrows);
  }, [updateArrows, collections.length]);

  function scrollByPage(dir: 1 | -1) {
    // Scroll by roughly the visible width (~2 cards); scroll-snap settles the strip on a card.
    stripRef.current?.scrollBy({ left: dir * (stripRef.current.clientWidth || 240), behavior: 'smooth' });
  }

  // Mouse pointer-drag to scroll (touch/trackpad already scroll natively). A drag that actually
  // moved swallows the click so it doesn't follow the card's link.
  function onPointerDown(e: React.PointerEvent) {
    const el = stripRef.current;
    if (!el || e.pointerType === 'touch') return; // let native touch scrolling handle touch
    drag.current = { down: true, startX: e.clientX, startLeft: el.scrollLeft, moved: false };
  }
  function onPointerMove(e: React.PointerEvent) {
    const el = stripRef.current;
    if (!el || !drag.current.down) return;
    const dx = e.clientX - drag.current.startX;
    if (Math.abs(dx) > 3) drag.current.moved = true;
    el.scrollLeft = drag.current.startLeft - dx;
  }
  function endDrag() {
    drag.current.down = false;
  }
  function onClickCapture(e: React.MouseEvent) {
    if (drag.current.moved) {
      e.preventDefault();
      e.stopPropagation();
      drag.current.moved = false;
    }
  }

  // A visitor on an illustration with no collections sees nothing (no empty label noise).
  if (!isOwner && collections.length === 0) return null;

  return (
    <div style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.06em', color: 'var(--muted2)' }}>COLLECTIONS</span>
        {collections.length > 0 && (
          <Link
            // All of this user's collections, browsed in the Galerie via the exact creator-slug
            // filter (artist=Account.profileSlug) — not the profile, not the global collections view.
            href={`/galerie?category=collections&artist=${encodeURIComponent(detail.artist.slug ?? '')}`}
            style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--red-text)', textDecoration: 'none' }}
          >
            Tout voir
          </Link>
        )}
      </div>

      {collections.length > 0 ? (
        // ~2 cards visible, all reachable by swipe/drag; arrows OVERLAY the edges and page by ~2,
        // hiding at the true start/end.
        <div style={{ position: 'relative' }}>
          <div
            ref={stripRef}
            data-testid="collections-strip"
            className="ep-hscroll"
            role="group"
            aria-label="Collections"
            tabIndex={0}
            onScroll={updateArrows}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerLeave={endDrag}
            onClickCapture={onClickCapture}
            style={{
              display: 'flex',
              gap: 10,
              overflowX: 'auto',
              scrollSnapType: 'x mandatory',
              cursor: 'grab',
              touchAction: 'pan-x',
            }}
          >
            {collections.map((c) => (
              <Link
                key={c.id}
                href={`/oeuvre/${c.slug}`}
                style={{ flex: '0 0 104px', width: 104, scrollSnapAlign: 'start', display: 'block', color: 'var(--ink)', textDecoration: 'none' }}
              >
                <span
                  aria-hidden="true"
                  style={{ display: 'block', aspectRatio: '3 / 4', border: '1px solid var(--line)', borderBottom: '2px solid var(--ink)', ...coverStyle(c.id, c.cover) }}
                />
                <b style={{ display: 'block', padding: '8px 2px 0', fontSize: 13, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{c.title}</b>
              </Link>
            ))}
          </div>
          {/* Arrows simply disappear at the start/end rather than dimming. */}
          {arrows.prev && (
            <button
              type="button"
              onClick={() => scrollByPage(-1)}
              aria-label="Collections précédentes"
              className="ep-carousel-arrow"
              style={overlayArrow('left')}
            >
              <ChevronLeftIcon size={14} />
            </button>
          )}
          {arrows.next && (
            <button
              type="button"
              onClick={() => scrollByPage(1)}
              aria-label="Collections suivantes"
              className="ep-carousel-arrow"
              style={overlayArrow('right')}
            >
              <ChevronRightIcon size={14} />
            </button>
          )}
        </div>
      ) : (
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>Aucune collection</p>
      )}

      {isOwner && (
        <button type="button" onClick={onManage} className="ep-btn-secondary" style={{ width: '100%' }}>
          Gérer les collections
        </button>
      )}
    </div>
  );
}
