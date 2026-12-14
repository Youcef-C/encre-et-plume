'use client';

// AD-9 — « Classement »: the live leaderboard (jury mean, public votes, blended per the contest's weighting).
// Winners are designated from it: « Marquer gagnant » takes the next free place, up to the contest's winnerCount.
import { useState } from 'react';
import type { ContestRankingResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';

export default function ContestRanking({ id, frozen, refreshKey, onChanged }: { id: string; frozen: boolean; refreshKey: number; onChanged: () => void }) {
  const feed = useFetchState<ContestRankingResponse>(() => api.getContestRanking(id), [id, refreshKey]);
  const [error, setError] = useState<string | null>(null);
  const r = feed.data;
  const used = new Set(r?.items.filter((i) => i.rank).map((i) => i.rank));
  const nextPlace = (() => { let n = 1; while (used.has(n)) n++; return n; })();
  const full = !!r && used.size >= r.winnerCount;

  async function mark(entryId: string, rank: number | null) {
    setError(null);
    try {
      await api.rankJudgingEntries(id, { ranks: [{ entryId, rank }] });
      onChanged();
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }

  return (
    <section className="ep-card ed-main" aria-labelledby="cr-title" style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)' }}>
        <h2 id="cr-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>Classement</h2>
        {r?.publicVoting && <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted)' }}>Vote du public : {r.publicWeight} % du classement, jury : {100 - r.publicWeight} %.</p>}
      </div>
      {feed.state === 'loading' && !r && <div role="status" aria-label="Chargement du classement" className="ep-skeleton-delayed ed-row" style={{ minHeight: 48 }} />}
      {feed.state === 'error' && <p role="alert" style={{ margin: 0, padding: 16, fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger le classement.</p>}
      {r && r.items.length === 0 && <p style={{ margin: 0, padding: 16, fontSize: 13, color: 'var(--muted)' }}>Aucune participation à classer.</p>}
      {r && r.items.length > 0 && (
        <ol aria-label="Classement du jury" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {r.items.map((i, idx) => (
            <li key={i.entryId} className="ed-row" aria-label={`Rang ${idx + 1}`} style={{ gap: 12, justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ minWidth: 0 }}>
                <b>{idx + 1}.</b> <b>{i.title}</b>{' '}
                <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                  <Parts items={[i.participant.name, `Jury ${i.juryScore} %`, ...(r.publicVoting ? [`${i.publicVotes} votes`] : []), `Score ${i.score} %`]} />
                </span>
              </span>
              {!frozen && (i.rank ? (
                <button type="button" className="ep-btn-secondary ed-tap" aria-label={`Retirer le rang de ${i.title}`} style={{ fontSize: 12, padding: '8px 12px' }} onClick={() => mark(i.entryId, null)}>Place {i.rank}, retirer</button>
              ) : (
                <button type="button" className="ep-btn-success ed-tap" aria-label={`Marquer ${i.title} gagnant`} disabled={full} style={{ fontSize: 12, padding: '8px 12px' }} onClick={() => mark(i.entryId, nextPlace)}>Marquer gagnant</button>
              ))}
            </li>
          ))}
        </ol>
      )}
      {error && <p role="alert" style={{ margin: 0, padding: '0 16px 14px', fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
    </section>
  );
}
