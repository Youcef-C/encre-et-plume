// 4A — dark « Côté création » band. Replica of the redesign Accueil band (Studio - Directions, #4a):
// red eyebrow, Anton headline « Il manque le dessin à N scénarios », intro, « Voir les
// annonces » / « Publier une annonce », and the latest open calls with « Répondre » (URGENT in red).
// Data: GET /calls (signed-in only) — the four newest open calls, and the open calls seeking a
// dessinateur·rice for the headline count. Anonymous visitors (or no such call) get the previous
// band's headline and no list. A call card has no creation date, so the redesign's « il y a N j » is
// replaced by the real deadline (« clôture dans N j », « urgent » at ≤ 3 days).
import Link from 'next/link';
import type { CallCard } from '@encre-et-plume/shared';
import { ROLE_LABEL } from '../lib/calls';
import { dotAvatar } from './oeuvre/Sidebar';
import Parts from './Parts';

export interface CreationBandData {
  calls: CallCard[];
  /** Open calls seeking a dessinateur·rice. */
  missingIllustrators: number;
}

const URGENT_DAYS = 3;

function CallRow({ call }: { call: CallCard }) {
  const roles = call.seekingRoles.map((r) => ROLE_LABEL[r].toLowerCase()).join(' & ');
  const urgent = call.closesInDays !== null && call.closesInDays <= URGENT_DAYS;
  return (
    <div className="acc-call">
      <span aria-hidden="true" style={dotAvatar(34, call.authorAvatar)} />
      <span className="acc-call-text">
        <b style={{ fontSize: 14, display: 'block' }}>
          <Parts items={[`Cherche ${roles}`, call.title]} />
        </b>
        <span style={{ fontSize: 12, color: 'var(--bar-muted)' }}><Parts peers items={[...call.tags, call.authorName]} /></span>
      </span>
      {call.closesInDays !== null && (
        <span className="acc-call-when" data-urgent={urgent}>
          {urgent ? 'urgent' : `clôture dans ${call.closesInDays} j`}
        </span>
      )}
      <Link
        href={`/appels?call=${call.id}`}
        aria-label={`Répondre à l'annonce « ${call.title} »`}
        className={urgent ? 'ep-btn-primary' : 'acc-ghost'}
        style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', whiteSpace: 'nowrap', flex: 'none' }}
      >
        Répondre
      </Link>
    </div>
  );
}

export default function CommunityBand({ data }: { data: CreationBandData | null }) {
  const missing = data?.missingIllustrators ?? 0;
  const calls = data?.calls.slice(0, 4) ?? [];

  return (
    <section className="acc-band" aria-labelledby="acc-band-title">
      <div className="acc-band-intro" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.22em', textTransform: 'uppercase', color: 'var(--red-text)' }}>
          Côté création
        </div>
        <h2 id="acc-band-title" className="acc-band-title">
          {missing > 0 ? (
            <>
              Il manque le dessin
              <br />
              à {missing} scénario{missing > 1 ? 's' : ''}
            </>
          ) : (
            <>
              Une histoire à raconter,
              <br />
              un trait à poser ?
            </>
          )}
        </h2>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--bar-dim)', maxWidth: 420, margin: 0 }}>
          Les annonces ouvertes cette semaine, par rôle recherché. Répondre prend deux minutes ; le studio s&apos;ouvre dès que le duo est formé.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
          <Link href="/appels" className="ep-btn-primary" style={{ padding: '12px 22px', textDecoration: 'none', whiteSpace: 'nowrap' }}>
            Voir les annonces
          </Link>
          <Link href="/appels" className="acc-ghost" style={{ fontSize: 13, padding: '12px 20px' }}>
            Publier une annonce
          </Link>
        </div>
      </div>
      {calls.length > 0 && (
        <div className="acc-band-calls">
          {calls.map((c) => (
            <CallRow key={c.id} call={c} />
          ))}
        </div>
      )}
    </section>
  );
}
