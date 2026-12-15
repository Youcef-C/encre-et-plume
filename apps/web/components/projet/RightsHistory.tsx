'use client';

// CS-11 « Historique des versions »: the append-only record of the agreement, read on demand, newest first, paged.
// Every rights-holder reads it (a former co-author included, on /droits/[slug]). Each version: who wrote it and when,
// its ownership and withdrawn clauses, and who accepted it.
import { useState } from 'react';
import { RIGHTS_CLAUSES, RIGHTS_CLAUSE_LABEL, RIGHTS_OWNERSHIP_LABEL, type ApiError, type RightsVersionDto } from '@encre-et-plume/shared';
import { getRightsVersions } from '../../lib/api';
import Parts from '../Parts';

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const lc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export default function RightsHistory({ slug }: { slug: string }) {
  const [items, setItems] = useState<RightsVersionDto[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(before?: number) {
    setBusy(true);
    setError(null);
    try {
      const page = await getRightsVersions(slug, before);
      setItems((cur) => [...(before ? (cur ?? []) : []), ...page.items]);
      setNext(page.nextBefore);
    } catch (e) {
      setError((e as ApiError)?.message ?? "L'historique est indisponible. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ padding: '16px 18px', borderTop: '1px solid var(--line)' }}>
      {items === null ? (
        <button type="button" className="ep-btn-secondary" disabled={busy} aria-busy={busy || undefined} onClick={() => void load()} style={{ minHeight: 44 }}>
          Historique des versions
        </button>
      ) : (
        <>
          <h3 style={{ margin: '0 0 8px', fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: 'var(--muted2)' }}>Historique des versions</h3>
          <ol aria-label="Historique des versions" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            {items.map((v) => {
              const withdrawn = RIGHTS_CLAUSES.filter((c) => !v.clauses[c]);
              return (
                <li key={v.version} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span>
                    <Parts items={[`Version ${v.version}`, `${dateLabel(v.updatedAt)}, par ${v.updatedBy}`]} />
                  </span>
                  <span>
                    {RIGHTS_OWNERSHIP_LABEL[v.ownershipModel]}
                    {v.soleOwner ? ` (${v.soleOwner.name})` : ''}
                    {withdrawn.length ? ` ; retiré : ${withdrawn.map((c) => lc(RIGHTS_CLAUSE_LABEL[c])).join(', ')}` : ' ; toutes les clauses accordées'}
                  </span>
                  <span style={{ color: 'var(--muted)' }}>
                    {v.consents.length ? `Acceptée par ${v.consents.map((c) => `${c.name} (${dateLabel(c.acceptedAt)})`).join(', ')}` : 'Aucune acceptation'}
                  </span>
                </li>
              );
            })}
          </ol>
          {next !== null && (
            <button type="button" className="ep-btn-secondary" disabled={busy} aria-busy={busy || undefined} onClick={() => void load(next)} style={{ minHeight: 44, marginTop: 12 }}>
              Versions précédentes
            </button>
          )}
        </>
      )}
      {error && (
        <p role="alert" style={{ margin: '10px 0 0', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
          {error}
        </p>
      )}
    </div>
  );
}
