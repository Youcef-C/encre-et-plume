'use client';

// DR-4 — "Plein écran" immersive mode's bottom control bar (redesign P3 « barre flottante pleine
// largeur »): « Favoris ▾ » (the same FavoritesMenu as the top bar), « Ch. N ▾ » (ChapterAside's
// ChapterRows — same lock/paywall semantics), ‹ track N / M › (ReaderNav), « Sens ⇄ » and
// « Quitter ». Overlaid on the stage while the top bar + both asides are unmounted. Both menus are
// anchored out of the bar (useAnchoredPopover), never position:absolute inside it.
//
// Auto-hide (story update, 2026-07-04): after ~2.8s with no pointer move / key press / touch,
// the bar fades out (instantly under prefers-reduced-motion — see .ep-immersive-bar in
// globals.css) so the manga fills the screen uninterrupted. `data-hidden` is the single source
// of truth the CSS reads; hover-while-hidden is a pure-CSS override (`:hover` in globals.css, no
// JS needed) but keyboard focus is tracked in React state so a focused control is NEVER masked
// mid-Tab — `shown` is true whenever either is true.
import { useEffect, useRef, useState } from 'react';
import type { FavoriteWorkDto, WorkChapterDto } from '@encre-et-plume/shared';
import { CaretDownIcon } from '../icons';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import FavoritesMenu from './FavoritesMenu';
import { ChapterRows } from './ChapterAside';
import ReaderNav from './ReaderNav';
import type { ReadingDirection } from './readingDirection';

const HIDE_DELAY_MS = 2800;

type Props = {
  page: number;
  totalPages: number;
  step: number;
  direction: ReadingDirection;
  onPrev: () => void;
  onNext: () => void;
  onSetPage: (page: number) => void;
  workSlug: string;
  favorites: FavoriteWorkDto[];
  signedIn: boolean;
  chapters: WorkChapterDto[];
  currentChapterNumber: number;
  onLoadChapter: (chapter: WorkChapterDto) => void;
  onOpenPaywall: (chapter: WorkChapterDto) => void;
  /** Flip the reading direction (RTL⇄LTR) — same handler the Topbar's « Sens » switch uses. */
  onToggleDirection: () => void;
  onExitFullscreen: () => void;
};

/** A bar switch (« Favoris ▾ », « Ch. N ▾ ») whose panel is anchored out of the bar (top layer). */
function BarMenu({ label, width, panelStyle, children }: { label: React.ReactNode; width: number; panelStyle?: React.CSSProperties; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width },
  );
  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button ref={triggerRef} type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="ep-rd-tool ep-rd-tool--plain ep-rd-tap">
        {label} <CaretDownIcon size={11} />
      </button>
      {open && (
        <div ref={panelRef} style={{ ...anchoredPanelStyle(pos, width), ...panelStyle }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export default function ImmersiveBar({
  page,
  totalPages,
  step,
  direction,
  onPrev,
  onNext,
  onSetPage,
  workSlug,
  favorites,
  signedIn,
  chapters,
  currentChapterNumber,
  onLoadChapter,
  onOpenPaywall,
  onToggleDirection,
  onExitFullscreen,
}: Props) {
  const [visible, setVisible] = useState(true);
  const [focusWithin, setFocusWithin] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    function reveal() {
      setVisible(true);
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setVisible(false), HIDE_DELAY_MS);
    }
    reveal(); // start the idle timer as soon as the immersive mode mounts
    document.addEventListener('pointermove', reveal);
    document.addEventListener('keydown', reveal);
    document.addEventListener('touchstart', reveal);
    return () => {
      clearTimeout(hideTimer.current);
      document.removeEventListener('pointermove', reveal);
      document.removeEventListener('keydown', reveal);
      document.removeEventListener('touchstart', reveal);
    };
  }, []);

  const shown = visible || focusWithin;

  return (
    <div
      role="toolbar"
      aria-label="Contrôles du mode plein écran"
      className="ep-reader-page-enter ep-immersive-bar"
      data-hidden={shown ? 'false' : 'true'}
      onFocus={() => setFocusWithin(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
      }}
      style={{
        // QA (round 2): overlay the stage's bottom edge instead of a flex row that reserves its
        // own layout height — that reservation is exactly what kept the stage at ~91%/~77% of
        // the viewport and stopped it growing back when the bar auto-hid. `data-hidden` still
        // drives visibility (globals.css); this element occupies zero layout space either way.
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        // Above the Stage page-turn click zones (zIndex 5) so every control in the bar — the exit
        // button and the ReaderNav prev/next — stays clickable (the zones would otherwise overlay it).
        zIndex: 12,
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        padding: '11px 16px',
        background: 'color-mix(in srgb, var(--bar) 94%, transparent)',
        borderTop: '1px solid var(--bar-line)',
        color: 'var(--bar-text)',
        flexWrap: 'wrap',
      }}
    >
      {/* « Le même menu apparaît dans la barre du mode plein écran » — the top bar's favorites menu. */}
      <BarMenu label="Favoris" width={258}>
        {() => <FavoritesMenu favorites={favorites} signedIn={signedIn} workSlug={workSlug} />}
      </BarMenu>

      <BarMenu
        label={`Ch. ${currentChapterNumber}`}
        width={216}
        panelStyle={{ background: 'var(--bar)', border: '1px solid var(--bar-line)', maxHeight: 280, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}
      >
        {(close) => (
          <ChapterRows
            chapters={chapters}
            currentChapterNumber={currentChapterNumber}
            onLoadChapter={(chapter) => {
              close();
              onLoadChapter(chapter);
            }}
            onOpenPaywall={(chapter) => {
              close();
              onOpenPaywall(chapter);
            }}
          />
        )}
      </BarMenu>

      <div style={{ flex: '1 1 200px', minWidth: 160 }}>
        <ReaderNav direction={direction} page={page} totalPages={totalPages} step={step} onPrev={onPrev} onNext={onNext} onSetPage={onSetPage} />
      </div>

      {/* Reading-direction switch — the Topbar's is unmounted in fullscreen, so it lives here too.
          Pressed = RTL; the accessible name announces the current sense. */}
      <button
        type="button"
        onClick={onToggleDirection}
        aria-pressed={direction === 'rtl'}
        aria-label={`Sens de lecture : ${direction === 'rtl' ? 'droite à gauche' : 'gauche à droite'}`}
        title={`Sens de lecture : ${direction === 'rtl' ? 'droite à gauche' : 'gauche à droite'}`}
        className="ep-btn-primary ep-rd-tap"
        style={{ fontSize: 12, padding: '7px 10px', whiteSpace: 'nowrap' }}
      >
        Sens ⇄
      </button>

      <button
        type="button"
        onClick={onExitFullscreen}
        aria-label="Quitter le plein écran"
        className="ep-btn-primary ep-rd-ring ep-rd-tap"
        style={{ fontSize: 12, padding: '7px 10px' }}
      >
        Quitter
      </button>
    </div>
  );
}
