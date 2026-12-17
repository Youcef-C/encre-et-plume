'use client';

// AD-9 — « Jury »: who judges this contest and how far each juror got. The creator (or an admin) appoints any
// person by search (F-7), any role; the right is for this contest only. Staff and the owning editor are jurors by default.
import { useEffect, useState } from 'react';
import type { ContestReviewersResponse, PeopleSearchItem } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';
import { XIcon } from '../icons';
import { useReadOnly } from '../../lib/viewAs';

export default function ContestJury({ id }: { id: string }) {
  const { lock } = useReadOnly(); // « Voir en tant que »
  const feed = useFetchState<ContestReviewersResponse>(() => api.getContestReviewers(id), [id]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<PeopleSearchItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null); // two-step: the juror whose removal awaits confirmation
  const jury = feed.data;

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound([]); return; }
    const t = setTimeout(() => { api.searchPeople(term).then((r) => setFound(r.items), () => setFound([])); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      feed.retry();
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }
  const taken = new Set(jury?.items.map((r) => r.accountId));

  return (
    <section className="ep-card ed-main" aria-labelledby="cj-title" style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)' }}>
        <h2 id="cj-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>Jury</h2>
      </div>
      {feed.state === 'loading' && <div role="status" aria-label="Chargement du jury" className="ep-skeleton-delayed ed-row" style={{ minHeight: 48 }} />}
      {feed.state === 'error' && <p role="alert" style={{ margin: 0, padding: 16, fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger le jury.</p>}
      {jury && (
        <>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {jury.owner && <li className="ed-row" style={{ fontSize: 13 }}><Parts items={[jury.owner.name, 'Organisation du concours', ...(jury.owner.scored !== null ? [`${jury.owner.scored} sur ${jury.entryCount} notées`] : [])]} /></li>}
            {jury.items.length === 0 && <li className="ed-row" style={{ fontSize: 13, color: 'var(--muted)' }}>Aucune personne désignée.</li>}
            {jury.items.map((r) => (
              <li key={r.accountId} className="ed-row" style={{ fontSize: 13, justifyContent: 'space-between', gap: 10 }}>
                <span><Parts items={[r.name, ...(r.scored !== null ? [`${r.scored} sur ${jury.entryCount} notées`] : [])]} /></span>
                {jury.canManage && (removing === r.accountId ? (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '8px 12px' }} onClick={() => setRemoving(null)}>Annuler</button>
                    <button type="button" className="ep-btn-danger ed-tap" aria-label={`Confirmer le retrait de ${r.name}`} style={{ fontSize: 12, padding: '8px 12px' }} {...lock} onClick={() => run(async () => { await api.removeContestReviewer(id, r.accountId); setRemoving(null); })}>Confirmer le retrait</button>
                  </span>
                ) : (
                  <button type="button" className="ep-btn-danger-outline ed-tap" aria-label={`Retirer ${r.name} du jury`} style={{ fontSize: 12, padding: '8px 12px' }} {...lock} onClick={() => setRemoving(r.accountId)}>
                    <XIcon size={12} /> Retirer
                  </button>
                ))}
              </li>
            ))}
          </ul>
          {jury.canManage && (
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 12, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 6 }}>
                Désigner une personne du jury
                <input className="ep-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher par nom" style={{ padding: '8px 10px' }} />
              </label>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Résultats de la recherche">
                {found.filter((p) => !taken.has(p.userId)).map((p) => (
                  <li key={p.userId} className="ed-row" style={{ justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
                    <b>{p.name}</b>
                    <button type="button" className="ep-btn-secondary ed-tap" aria-label={`Ajouter ${p.name} au jury`} style={{ fontSize: 12, padding: '8px 12px' }} {...lock} onClick={() => run(async () => { await api.addContestReviewer(id, p.userId); setQ(''); })}>Ajouter</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" style={{ margin: 0, padding: '0 16px 14px', fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
    </section>
  );
}
