// 4A — « Sorties de la semaine ». Replica of the redesign Accueil section (Studio - Directions, #4a):
// a 6-column grid of 3:4 covers, title, « Ch. N · genre », « Calendrier » link.
// Data: GET /home/scheduled-releases — upcoming chapters only (no cover, no "already out" flag), so
// the redesign's NOUVEAU badge and « mise à jour chaque jeudi » are not drawn; the meta line ends with
// the real countdown (« dans N j »). Hidden by the page when the feed is empty.
import Link from 'next/link';
import type { ScheduledRelease } from '@encre-et-plume/shared';
import { countdownLabel } from '../lib/home';
import { coverStyle } from '../lib/cover';
import Parts from './Parts';

export default function ScheduledReleases({
  items,
  now,
}: {
  items: ScheduledRelease[];
  /** Injected for deterministic tests; defaults to real time. */
  now?: Date;
}) {
  return (
    <section className="acc-section" aria-labelledby="acc-releases-title">
      <div className="acc-head">
        <h2 id="acc-releases-title">Sorties de la semaine</h2>
        <Link href="/calendrier" className="acc-head-link">
          Calendrier
        </Link>
      </div>
      <div className="acc-releases">
        {items.map((item) => (
          <Link
            key={item.id}
            href={`/oeuvre/${item.workSlug}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 8, color: 'inherit', textDecoration: 'none', minWidth: 0 }}
          >
            <span aria-hidden="true" style={{ aspectRatio: '3 / 4', borderRadius: 4, ...coverStyle(item.workId, null) }} />
            <b className="acc-ellipsis" style={{ fontSize: 13 }}>
              {item.workTitle}
            </b>
            <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
              <Parts lead items={[`Ch. ${item.chapterNumber}`, item.genre, countdownLabel(item.releaseAt, now)]} />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
