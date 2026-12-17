'use client';

// AD-9: staff add an existing public work or illustration of a named creator as an entry (found by search, F-7).
// The server applies the participation gates (public, the creator's own, 18+, blocks), audits it and tells the creator.
import { useEffect, useState } from 'react';
import type { ContestSubmissionOptions, PeopleSearchItem } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useReadOnly } from '../../lib/viewAs';

const small = { fontSize: 12, padding: '8px 12px' } as const;

export default function ContestAddEntry({ id, onAdded }: { id: string; onAdded: () => void }) {
  const { lock } = useReadOnly(); // « Voir en tant que »
  const [q, setQ] = useState('');
  const [found, setFound] = useState<PeopleSearchItem[]>([]);
  const [creator, setCreator] = useState<PeopleSearchItem | null>(null);
  const [options, setOptions] = useState<ContestSubmissionOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (creator || term.length < 2) { setFound([]); return; }
    const t = setTimeout(() => { api.searchPeople(term).then((r) => setFound(r.items), () => setFound([])); }, 300);
    return () => clearTimeout(t);
  }, [q, creator]);

  async function pick(p: PeopleSearchItem) {
    setError(null);
    setCreator(p);
    setFound([]);
    try {
      setOptions(await api.getJudgingSubmissionOptions(id, p.userId));
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }
  async function add(target: { workId?: string; illustrationId?: string }) {
    if (!creator) return;
    setError(null);
    setBusy(true);
    try {
      await api.addJudgingEntry(id, { creatorId: creator.userId, ...target });
      setCreator(null); setOptions(null); setQ('');
      onAdded();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const items = options ? [...options.works.map((w) => ({ key: `w${w.id}`, title: w.title, kind: 'Œuvre', target: { workId: w.id } })), ...options.illustrations.map((i) => ({ key: `i${i.id}`, title: i.title, kind: 'Illustration', target: { illustrationId: i.id } }))] : [];

  return (
    <section className="ep-card ed-main" aria-labelledby="cae-title" style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)' }}>
        <h2 id="cae-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>Ajouter une participation</h2>
      </div>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {!creator ? (
          <>
            <label style={{ fontSize: 12, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 6 }}>
              Personne à inscrire
              <input className="ep-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher par nom" style={{ padding: '8px 10px' }} />
            </label>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Personnes trouvées">
              {found.map((p) => (
                <li key={p.userId} className="ed-row" style={{ justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
                  <b>{p.name}</b>
                  <button type="button" className="ep-btn-secondary ed-tap" style={small} aria-label={`Choisir ${p.name}`} onClick={() => pick(p)}>Choisir</button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p style={{ margin: 0, fontSize: 13 }}>Publications de <b>{creator.name}</b></p>
            {options && items.length === 0 && <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>Aucune publication disponible.</p>}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Publications disponibles">
              {items.map((it) => (
                <li key={it.key} className="ed-row" style={{ justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
                  <span><b>{it.title}</b>{' '}<span style={{ color: 'var(--muted2)', fontSize: 12 }}>{it.kind}</span></span>
                  <button type="button" className="ep-btn-success ed-tap" style={small} disabled={busy} {...lock} aria-busy={busy} aria-label={`Ajouter ${it.title} au concours`} onClick={() => add(it.target)}>{busy ? 'Enregistrement...' : 'Ajouter'}</button>
                </li>
              ))}
            </ul>
            <button type="button" className="ep-btn-secondary ed-tap" style={{ ...small, alignSelf: 'flex-start' }} onClick={() => { setCreator(null); setOptions(null); }}>Changer de personne</button>
          </>
        )}
        {error && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
      </div>
    </section>
  );
}
