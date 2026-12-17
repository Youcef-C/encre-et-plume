'use client';

// AD-9 — « Classement »: the live leaderboard (jury mean, public votes, blended per the contest's weighting).
// Places are attributed from it, up to the contest's winnerCount (the server enforces the same cap). The owning
// editor and staff can also switch public voting on or off and change its weight while the contest runs.
import { useEffect, useState } from 'react';
import type { ContestRankingResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import Parts from '../Parts';
import { useReadOnly } from '../../lib/viewAs';

const small = { fontSize: 12, padding: '8px 12px' } as const;

export default function ContestRanking({ id, frozen, canOperate, refreshKey, onChanged }: { id: string; frozen: boolean; canOperate: boolean; refreshKey: number; onChanged: () => void }) {
  const { lock } = useReadOnly(); // « Voir en tant que »
  const feed = useFetchState<ContestRankingResponse>(() => api.getContestRanking(id), [id, refreshKey]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const r = feed.data;
  const [voting, setVoting] = useState(false);
  const [weight, setWeight] = useState('0');
  useEffect(() => { if (r) { setVoting(r.publicVoting); setWeight(String(r.publicWeight)); } }, [r?.publicVoting, r?.publicWeight]); // eslint-disable-line react-hooks/exhaustive-deps
  const used = new Set(r?.items.filter((i) => i.rank).map((i) => i.rank));
  const nextPlace = (() => { let n = 1; while (used.has(n)) n++; return n; })();
  const full = !!r && nextPlace > r.winnerCount;

  async function save(fn: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const mark = (entryId: string, rank: number | null) => save(() => api.rankJudgingEntries(id, { ranks: [{ entryId, rank }] }));
  const dirty = !!r && (voting !== r.publicVoting || (voting && Number(weight) !== r.publicWeight));

  return (
    <section className="ep-card ed-main" aria-labelledby="cr-title" style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)' }}>
        <h2 id="cr-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>Classement</h2>
        {r?.publicVoting && <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted)' }}>Vote du public : {r.publicWeight} % du classement, jury : {100 - r.publicWeight} %.</p>}
      </div>
      {canOperate && !frozen && r && (
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <OnBrandCheckbox label="Vote du public ouvert" checked={voting} onChange={(e) => setVoting(e.target.checked)} />
          {voting && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700 }}>
              Part du vote public (de 0 à 100 %)
              <input className="ep-input" inputMode="numeric" value={weight} onChange={(e) => setWeight(e.target.value)} style={{ width: 96, padding: '8px 10px' }} />
            </label>
          )}
          <button type="button" className="ep-btn-secondary ed-tap" style={small} disabled={!dirty || busy} {...lock} aria-busy={busy} onClick={() => save(() => api.setContestVoting(id, { publicVoting: voting, publicWeight: voting ? Number(weight) || 0 : 0 }))}>
            {busy ? 'Enregistrement...' : 'Enregistrer le vote du public'}
          </button>
        </div>
      )}
      {feed.state === 'loading' && !r && <div role="status" aria-label="Chargement du classement" className="ep-skeleton-delayed ed-row" style={{ minHeight: 48 }} />}
      {feed.state === 'error' && <p role="alert" style={{ margin: 0, padding: 16, fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger le classement.</p>}
      {r && r.items.length === 0 && <p style={{ margin: 0, padding: 16, fontSize: 13, color: 'var(--muted)' }}>Aucune participation à classer.</p>}
      {r && r.items.length > 0 && (
        <ol aria-label="Classement du jury" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {r.items.map((i, idx) => (
            <li key={i.entryId} className="ed-row" style={{ gap: 12, justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ minWidth: 0 }}>
                <b>{idx + 1}.</b> <b>{i.title}</b>{' '}
                <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                  <Parts items={[i.participant.name, `Jury ${i.juryScore} %`, ...(r.publicVoting ? [`${i.publicVotes} votes`] : []), `Score ${i.score} %`]} />
                </span>
              </span>
              {!frozen && (i.rank ? (
                <button type="button" className="ep-btn-secondary ed-tap" aria-label={`Retirer la place de ${i.title}`} disabled={busy} {...lock} style={small} onClick={() => mark(i.entryId, null)}>Place {i.rank}, retirer</button>
              ) : (
                <button type="button" className="ep-btn-success ed-tap" aria-label={`Attribuer une place à ${i.title}`} disabled={full || busy} {...lock} aria-busy={busy} style={small} onClick={() => mark(i.entryId, nextPlace)}>Attribuer une place</button>
              ))}
            </li>
          ))}
        </ol>
      )}
      {r?.truncated && <p style={{ margin: 0, padding: '10px 16px', fontSize: 12, color: 'var(--muted)' }}>Le classement affiche les meilleures participations seulement.</p>}
      {error && <p role="alert" style={{ margin: 0, padding: '0 16px 14px', fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
    </section>
  );
}
