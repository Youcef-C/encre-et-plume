'use client';

// DR-4 FE-3 — left « Chapitres » aside. Replica of the redesign P3: header with « Réduire », rows
// (hatched thumb + « Ch. N · Titre », the current one red) and a footer note on the chapters reserved
// to supporters. A locked row still opens the paywall.
import type { WorkChapterDto } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { CollapseRightIcon, StarIcon } from '../icons';
import Parts from '../Parts';

type Props = {
  chapters: WorkChapterDto[];
  currentChapterNumber: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onLoadChapter: (chapter: WorkChapterDto) => void;
  onOpenPaywall: (chapter: WorkChapterDto) => void;
};

export const asideHead: React.CSSProperties = { padding: '14px 16px 11px', display: 'flex', alignItems: 'center', gap: 8 };
export const asideTitle: React.CSSProperties = { fontFamily: 'var(--font-display)', fontSize: 15, textTransform: 'uppercase', color: 'var(--bar-text)' };

export function chapterLabel(chapter: WorkChapterDto): string {
  return `Ch. ${chapter.number}${chapter.title ? `, ${chapter.title}` : ''}`;
}

// Extracted so the « Plein écran » bar's chapter-switch popover (ImmersiveBar) reuses the exact
// same rows/lock semantics without duplicating them.
export function ChapterRows({
  chapters,
  currentChapterNumber,
  onLoadChapter,
  onOpenPaywall,
}: Pick<Props, 'chapters' | 'currentChapterNumber' | 'onLoadChapter' | 'onOpenPaywall'>) {
  return (
    <>
      {chapters.map((chapter) => {
        const active = chapter.number === currentChapterNumber;
        const label = chapterLabel(chapter);
        return (
          <button
            key={chapter.id}
            type="button"
            onClick={() => (chapter.locked ? onOpenPaywall(chapter) : onLoadChapter(chapter))}
            aria-current={active ? 'true' : undefined}
            aria-label={chapter.locked ? `${label}, réservé aux soutiens` : undefined}
            className="ep-rd-chap"
            style={{ opacity: chapter.locked ? 0.55 : 1 }}
          >
            <span
              aria-hidden="true"
              style={{ width: 20, height: 26, flex: '0 0 auto', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(chapter.id, null) }}
            />
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <Parts items={[`Ch. ${chapter.number}`, chapter.title]} />
            </span>
            {chapter.locked && <StarIcon size={11} style={{ marginLeft: 'auto', color: 'var(--red-text)' }} />}
          </button>
        );
      })}
    </>
  );
}

/** « Ch. 13 réservé aux soutiens. » — the redesign's footer note, from the real lock flags. */
function lockedNote(chapters: WorkChapterDto[]): string | null {
  const locked = chapters.filter((c) => c.locked).map((c) => c.number);
  if (locked.length === 0) return null;
  if (locked.length === 1) return `Ch. ${locked[0]} réservé aux soutiens.`;
  return `Ch. ${locked[0]} à ${locked[locked.length - 1]} réservés aux soutiens.`;
}

export default function ChapterAside({
  chapters,
  currentChapterNumber,
  collapsed,
  onToggleCollapsed,
  onLoadChapter,
  onOpenPaywall,
}: Props) {
  if (collapsed) {
    return (
      <aside className="ep-reader-aside ep-rd-aside ep-rd-aside--left" style={{ width: 48, flex: 'none', padding: '14px 0' }}>
        <button
          type="button"
          className="ep-aside-rail-btn ep-rd-tap"
          onClick={onToggleCollapsed}
          aria-label="Développer"
          title="Développer"
          style={{
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            width: '100%',
            background: 'none',
            border: 'none',
            color: 'var(--bar-text)',
            fontFamily: 'inherit',
          }}
        >
          <CollapseRightIcon size={16} />
          <span className="ep-aside-rail-label" style={{ ...asideTitle, writingMode: 'vertical-rl', fontSize: 14, letterSpacing: '.08em' }}>
            Chapitres
          </span>
        </button>
      </aside>
    );
  }

  const note = lockedNote(chapters);
  return (
    <aside data-side="left" className="ep-reader-aside ep-rd-aside ep-rd-aside--left" style={{ width: 216, flex: 'none' }}>
      <div style={asideHead}>
        <span style={asideTitle}>Chapitres</span>
        <button type="button" onClick={onToggleCollapsed} className="ep-rd-reduce ep-rd-tap">
          Réduire
        </button>
      </div>
      <div style={{ padding: '0 16px 14px', display: 'flex', flexDirection: 'column', gap: 7 }}>
        <ChapterRows chapters={chapters} currentChapterNumber={currentChapterNumber} onLoadChapter={onLoadChapter} onOpenPaywall={onOpenPaywall} />
      </div>
      <div style={{ flex: 1 }} />
      {note && (
        <div style={{ padding: '13px 16px', borderTop: '1px solid var(--rd-line)', fontSize: 11, color: 'var(--bar-muted)', lineHeight: 1.45 }}>{note}</div>
      )}
    </aside>
  );
}
