'use client';

// DR-4 FE-2 — reader top bar. Replica of the redesign P3 « LECTEUR » bar: « ‹ Quitter la lecture »,
// the « TITRE · CH. N ▾ » favorites menu, then « Pages » · « Simple | Double » · « Sens : … » ·
// « Vue épurée » · « Plein écran ». No webtoon/scroll mode (F10): the read-mode control keeps its
// single active « Pages » segment — the redesign's « Défilement » segment is not drawn.
// All controls are direct children of ONE flex-wrap row, so none can overlap another (QA F1).
import { useState } from 'react';
import Link from 'next/link';
import type { FavoriteWorkDto } from '@encre-et-plume/shared';
import { CaretDownIcon } from '../icons';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import FavoritesMenu from './FavoritesMenu';
import type { ReadingDirection } from './readingDirection';
import Parts from '../Parts';

type Props = {
  workTitle: string;
  workSlug: string;
  currentChapterNumber: number;
  favorites: FavoriteWorkDto[];
  signedIn: boolean;
  spreadMode: 'single' | 'double';
  onSpreadChange: (mode: 'single' | 'double') => void;
  readingDirection: ReadingDirection;
  onDirectionChange: (direction: ReadingDirection) => void;
  isFullscreen: boolean;
  onFullscreenToggle: () => void;
  clearViewActive: boolean;
  onToggleClearView: () => void;
};

const MENU_WIDTH = 258;

export default function Topbar({
  workTitle,
  workSlug,
  currentChapterNumber,
  favorites,
  signedIn,
  spreadMode,
  onSpreadChange,
  readingDirection,
  onDirectionChange,
  isFullscreen,
  onFullscreenToggle,
  clearViewActive,
  onToggleClearView,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    menuOpen,
    (restoreFocus) => {
      setMenuOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width: MENU_WIDTH },
  );
  const rtl = readingDirection === 'rtl';
  const sens = rtl ? 'droite à gauche' : 'gauche à droite';

  return (
    <div className="ep-reader-bar">
      {/* Back to the current work (story update 2026-07-04), the redesign's « Quitter la lecture ». */}
      <Link href={`/oeuvre/${workSlug}`} className="ep-rd-quit">
        <span aria-hidden="true">‹ </span>Quitter la lecture
      </Link>

      <div ref={rootRef} style={{ position: 'relative', minWidth: 0 }}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
          aria-haspopup="true"
          className="ep-rd-title"
        >
          <Parts items={[workTitle, `Ch. ${currentChapterNumber}`]} /> <CaretDownIcon size={12} />
        </button>
        {menuOpen && (
          <div ref={panelRef} style={anchoredPanelStyle(pos, MENU_WIDTH)}>
            <FavoritesMenu favorites={favorites} signedIn={signedIn} workSlug={workSlug} />
          </div>
        )}
      </div>

      <span className="ep-reader-bar-spacer" />

      <span className="ep-rd-seg">
        <span className="is-active">Pages</span>
      </span>
      {/* Spread toggle — enabled for roman too (two A4 surfaces); narrow viewports still fall back
          to single automatically (Reader.tsx forceSingleSpread). */}
      <span className="ep-rd-seg">
        <button type="button" onClick={() => onSpreadChange('single')} aria-pressed={spreadMode === 'single'}>
          Simple
        </button>
        <button type="button" onClick={() => onSpreadChange('double')} aria-pressed={spreadMode === 'double'}>
          Double
        </button>
      </span>
      {/* DR-4 delta: ONE switch flips the reading direction; pressed = RTL. Its visible label is the
          accessible name and announces the current direction. */}
      <button
        type="button"
        onClick={() => onDirectionChange(rtl ? 'ltr' : 'rtl')}
        aria-pressed={rtl}
        className="ep-rd-tool ep-rd-tool--plain"
      >
        Sens : {sens}
      </button>
      {/* Clear view — collapses both asides for a bigger, distraction-free panel (the topbar stays). */}
      <button
        type="button"
        onClick={onToggleClearView}
        aria-pressed={clearViewActive}
        title={clearViewActive ? 'Rétablir les panneaux' : 'Réduire les panneaux pour lire sans distraction'}
        className="ep-rd-tool"
      >
        Vue épurée
      </button>
      <button
        type="button"
        onClick={onFullscreenToggle}
        aria-label={isFullscreen ? 'Quitter le plein écran' : 'Passer en plein écran'}
        className="ep-btn-primary"
        style={{ fontSize: 12, padding: '8px 13px', whiteSpace: 'nowrap', flex: '0 0 auto' }}
      >
        {isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
      </button>
    </div>
  );
}
