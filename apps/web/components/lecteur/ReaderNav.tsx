'use client';

// DR-4 FE-5 — page navigation row. Redesign P3: « Planche » · the red progress track (a styled range
// input — seeking stays real) · « 14 / 22 » · « Chapitre suivant », with the ‹ › page turns at the
// track's ends (as in the redesign's plein-écran bar, which reuses this row).
// Owns the ArrowLeft/ArrowRight keyboard-paging listener (F11) so it stays testable in isolation;
// guarded against stealing keys from a focused text input (e.g. the Réactions comment composer).
import { useEffect } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '../icons';
import type { ReadingDirection } from './readingDirection';

type Props = {
  direction: ReadingDirection;
  page: number;
  totalPages: number;
  step: number; // 1 in single-page mode, 2 in 2-pages spread mode
  onPrev: () => void;
  onNext: () => void;
  onSetPage: (page: number) => void;
  /** « Planche » (manga) / « Page » (roman) label before the track; omitted in the plein-écran bar. */
  unit?: string;
  /** « Chapitre suivant » — rendered when given, disabled without a next chapter. */
  onNextChapter?: () => void;
  hasNextChapter?: boolean;
};

export default function ReaderNav({ direction, page, totalPages, step, onPrev, onNext, onSetPage, unit, onNextChapter, hasNextChapter }: Props) {
  const rtl = direction === 'rtl';
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      // RTL inverts the arrow mapping so it matches how manga is read: → = page précédente,
      // ← = page suivante. `page` stays the logical reading-order number; only the input maps.
      if (e.key === 'ArrowLeft') (rtl ? onNext : onPrev)();
      else if (e.key === 'ArrowRight') (rtl ? onPrev : onNext)();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onPrev, onNext, rtl]);

  const prevDisabled = page <= 1;
  const nextDisabled = page + step > totalPages;
  // Buttons stay POSITIONAL (left keeps ‹, right keeps ›) so the glyph always points the way the
  // tap moves; in RTL the handler/label/disabled each position carries is swapped instead.
  const left = rtl
    ? { onClick: onNext, label: 'Page suivante', disabled: nextDisabled }
    : { onClick: onPrev, label: 'Page précédente', disabled: prevDisabled };
  const right = rtl
    ? { onClick: onPrev, label: 'Page précédente', disabled: prevDisabled }
    : { onClick: onNext, label: 'Page suivante', disabled: nextDisabled };
  // Track fill follows the thumb and the reading direction (RTL fills from the right).
  const pct = totalPages > 1 ? ((page - 1) / (totalPages - 1)) * 100 : 100;

  return (
    <div className="ep-rd-navrow" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 11px', width: '100%', minWidth: 0 }}>
      {unit && <span className="ep-rd-unit" style={{ fontSize: 12, color: 'var(--bar-muted)', flex: '0 0 auto' }}>{unit}</span>}
      <button type="button" aria-label={left.label} onClick={left.onClick} disabled={left.disabled} className="ep-rd-chevron ep-rd-tap">
        <ChevronLeftIcon size={14} />
      </button>
      {/* Native `dir` gives the RTL fill AND inverted arrow semantics while the slider is focused,
          with zero custom code. `aria-valuetext` stays reading-order "page N sur M" (AC10). */}
      <input
        type="range"
        dir={direction}
        min={1}
        max={totalPages}
        value={page}
        aria-label="Page"
        aria-valuetext={`page ${page} sur ${totalPages}`}
        onChange={(e) => onSetPage(Number(e.target.value))}
        className="ep-rd-range"
        style={{ '--pct': `${pct}%`, '--fill-dir': rtl ? 'left' : 'right' } as React.CSSProperties}
      />
      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--bar-text)', flex: '0 0 auto', whiteSpace: 'nowrap' }}>
        {page} / {totalPages}
      </span>
      <button type="button" aria-label={right.label} onClick={right.onClick} disabled={right.disabled} className="ep-rd-chevron ep-rd-tap">
        <ChevronRightIcon size={14} />
      </button>
      {onNextChapter && (
        <button type="button" onClick={onNextChapter} disabled={!hasNextChapter} className="ep-rd-tool ep-rd-tool--plain ep-rd-tap ep-rd-next" style={{ marginLeft: 3 }}>
          Chapitre suivant
        </button>
      )}
    </div>
  );
}
