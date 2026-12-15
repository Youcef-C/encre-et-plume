'use client';

// MC-1 — "Appels à projets" panel of the /trouver aside, replica of the redesign P4 card: Anton
// title + red "Tout voir" (→ the MC-4 board), then the newest open calls as eyebrow / title / meta
// rows split by 1px rules. Each title deep-links to that call's detail on the board (?call=).
import Link from 'next/link';
import type { CallPreview } from '@encre-et-plume/shared';

// ponytail: the preview contract carries `closesInDays`, not the deadline date, so the meta reads as
// a countdown instead of the drawn "Clôture le 30 septembre".
function callMeta(call: CallPreview): string {
  return call.closesInDays != null ? `Clôture dans ${call.closesInDays} j` : `${call.applicationCount} candidatures`;
}

export default function CallsPreview({ calls }: { calls: CallPreview[] }) {
  return (
    <section
      aria-labelledby="appels-heading"
      style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <h2
          id="appels-heading"
          style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 17, textTransform: 'uppercase', margin: 0 }}
        >
          Appels à projets
        </h2>
        <Link
          href="/appels"
          style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--red-text)', textDecoration: 'none' }}
        >
          Tout voir
        </Link>
      </div>

      {calls.length === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--muted2)', margin: 0 }}>Aucun appel ouvert pour le moment.</p>
      ) : (
        <ul style={{ display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.45, listStyle: 'none', margin: 0, padding: 0 }}>
          {calls.map((call, i) => (
            <li key={call.id} style={i > 0 ? { borderTop: '1px solid var(--line)', paddingTop: 11 } : undefined}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', color: 'var(--red-text)' }}>{call.heading}</div>
              <Link
                href={`/appels?call=${call.id}`}
                style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none' }}
              >
                {call.title}
              </Link>
              <br />
              <span style={{ color: 'var(--muted2)' }}>{callMeta(call)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
