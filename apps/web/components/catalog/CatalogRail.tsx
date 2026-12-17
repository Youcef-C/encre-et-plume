// DR-2 FE-7 — right rail, replica of the redesign DÉCOUVRIR rail (p1): an « Actualités » card and the
// dark « SÉLECTION ÉDITEUR » card. The news lines come from the real feeds — the active contest and
// the « en vogue cette semaine » top-3 — in the redesign's « <b>Sujet</b> texte / détail » line idiom.
// The API has no news timestamps, so the muted second line carries the contest CTA / genre + growth.
// Task 31: each « Sélection éditeur » pick is the work as drawn: 3/4 cover, bold title, « Repéré par … » + genre.
import Link from 'next/link';
import type { TrendingWork, ActiveContest, EditorPickItem } from '@encre-et-plume/shared';
import { useAgeCleared } from '../../lib/ageGate';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import Cover18Overlay from '../age/Cover18Overlay';
import { ArrowUpIcon } from '../icons';
import Parts from '../Parts';

export default function CatalogRail({
  contest,
  trending,
  editorPicks,
}: {
  contest: ActiveContest | null;
  trending: TrendingWork[];
  editorPicks: EditorPickItem[];
}) {
  const cleared = useAgeCleared(useSession().account);
  const hasNews = contest !== null || trending.length > 0;
  if (!hasNews && editorPicks.length === 0) return null;

  return (
    <aside className="ep-decouvrir-rail" style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {hasNews && (
        <div className="ep-card" style={{ padding: 17 }}>
          <h2 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 19, textTransform: 'uppercase', margin: '0 0 12px' }}>
            Actualités
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12, lineHeight: 1.45 }}>
            {contest && (
              <div>
                <Parts items={[contest.title, contest.subtitle]} />
                <br />
                <Link href={contest.href} className="ep-decouvrir-cta" style={{ color: 'var(--ink)', fontWeight: 700 }}>
                  {contest.ctaLabel}
                </Link>
              </div>
            )}
            {trending.map((item) => (
              <Link key={item.id} href={`/oeuvre/${item.slug}`} className="ep-decouvrir-tap" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
                <b>{item.title}</b> en vogue cette semaine
                <br />
                <Parts
                  lead
                  style={{ color: 'var(--muted2)' }}
                  items={[
                    item.genre,
                    <span key="growth" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <ArrowUpIcon size={10} /> {item.growthPct}%
                    </span>,
                  ]}
                />
              </Link>
            ))}
          </div>
        </div>
      )}

      {editorPicks.length > 0 && (
        <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17 }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', color: 'var(--red-text)', marginBottom: 12 }}>SÉLECTION ÉDITEUR</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {editorPicks.map((pick) => (
              <Link
                key={pick.id}
                href={`/oeuvre/${pick.workSlug}`}
                className="ep-decouvrir-tap"
                style={{ display: 'flex', gap: 12, alignItems: 'flex-start', color: 'inherit', textDecoration: 'none' }}
              >
                <span
                  style={{ position: 'relative', width: 52, aspectRatio: '3 / 4', border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden', flex: '0 0 auto' }}
                >
                  <span aria-hidden="true" style={{ position: 'absolute', inset: 0, ...coverStyle(pick.workId, pick.cover) }} />
                  <Cover18Overlay is18plus={pick.is18plus} cleared={cleared} label="Œuvre 18+" />
                </span>
                <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, lineHeight: 1.45 }}>
                  <b style={{ fontSize: 13 }}>{pick.title}</b>
                  <Parts style={{ color: 'var(--muted2)' }} items={[`Repéré par ${pick.pickedBy}`, pick.genre]} />
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
