// 4A — « Reprendre la lecture · N séries en cours ». Replica of the redesign Accueil section (Studio -
// Directions, #4a): three surface cards — cover, title, « Ch. N · planche X / Y », 3px red progress —
// and « Tout voir » → /reprendre (P26). Signed-in only; hidden when nothing is in progress.
// Data: GET /me/reading-history (most recent first). It carries no cover (hatch placeholder) and no
// format, so every row says « planche ».
import Link from 'next/link';
import type { ReadingHistoryEntry } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import Parts from '../Parts';

export function resumeHref(e: ReadingHistoryEntry): string {
  return `/lecteur/${e.workSlug}?chapitre=${e.chapterNumber}&page=${e.page}`;
}

export function progressPct(e: ReadingHistoryEntry): number {
  return e.totalPages > 0 ? Math.min(100, Math.max(0, Math.round((e.page / e.totalPages) * 100))) : 0;
}

/** « Ch. 9 » + « planche 14 / 22 » + the 3px red rule, shared by the home cards and /reprendre. */
export function ResumeProgressLine({ entry, color = 'var(--muted2)' }: { entry: ReadingHistoryEntry; color?: string }) {
  const pct = progressPct(entry);
  return (
    <>
      <span style={{ fontSize: 12, color }}>
        <Parts lead items={[`Ch. ${entry.chapterNumber}`, `planche ${entry.page} / ${entry.totalPages}`]} />
      </span>
      <span
        className="acc-progress"
        role="progressbar"
        aria-label={`Progression dans le chapitre ${entry.chapterNumber}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span style={{ width: `${pct}%` }} />
      </span>
    </>
  );
}

export default function ContinueReading({ items, total }: { items: ReadingHistoryEntry[]; total: number }) {
  if (items.length === 0) return null;
  return (
    <section className="acc-section" aria-labelledby="acc-continue-title">
      <div className="acc-head">
        <h2 id="acc-continue-title">Reprendre la lecture</h2>
        <span className="acc-head-sub">
          {total} série{total > 1 ? 's' : ''} en cours
        </span>
        <Link href="/reprendre" className="acc-head-link">
          Tout voir
        </Link>
      </div>
      <div className="acc-continue">
        {items.slice(0, 3).map((e) => (
          <Link key={e.workSlug} href={resumeHref(e)} className="acc-card" style={{ display: 'flex', gap: 14, padding: 14, alignItems: 'center', minWidth: 0 }}>
            <span aria-hidden="true" className="acc-thumb" style={{ width: 52, height: 70, ...coverStyle(e.workSlug, null) }} />
            <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <b className="acc-ellipsis" style={{ fontSize: 14 }}>
                {e.workTitle}
              </b>
              <ResumeProgressLine entry={e} />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
