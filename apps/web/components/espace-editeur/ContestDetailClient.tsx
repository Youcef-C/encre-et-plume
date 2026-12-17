'use client';

// PE-6 — one contest for its organizer: state, publish, entries to scout (accept / reject, notes, scores,
// ranking) and the final « Publier les résultats ». AD-9 « Approuver »: an editor submits the draft, the staff
// approve it (it goes live) or refuse it with a reason (back to draft, the reason shown to the editor). Every action is a server decision that is audited;
// results publication is explicit, final, and confirmed in two steps.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { OrganizerContestDto, OrganizerEntriesResponse, OrganizerEntryDto } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { contestBackend, type ContestScope } from '../../lib/contestBackend';
import { apiErrorMessage } from '../../lib/apiError';
import { CONTENT_TYPE_LABEL, LENGTH_LABEL, LEVEL_LABEL, STATE_LABEL } from '../../lib/contestOrganizer';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import { dotAvatar } from '../oeuvre/Sidebar';
import Parts from '../Parts';
import ContestAddEntry from './ContestAddEntry';
import ContestFormModal from './ContestFormModal';
import ContestJury from './ContestJury';
import ContestRanking from './ContestRanking';
import { useReadOnly } from '../../lib/viewAs';
import './espace-editeur.css';

const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const small = { fontSize: 12, padding: '8px 12px' } as const;

function EntryRow({ contest, backend, e, frozen, rank, onRank, onChanged }: { contest: OrganizerContestDto; backend: ReturnType<typeof contestBackend>; e: OrganizerEntryDto; frozen: boolean; rank: string; onRank: (v: string) => void; onChanged: () => void }) {
  const [note, setNote] = useState('');
  const [visible, setVisible] = useState(false);
  const [scores, setScores] = useState<Record<string, string>>(Object.fromEntries(Object.entries(e.myScores ?? {}).map(([k, v]) => [k, String(v)])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'scores' | 'comment' | 'decision' | null>(null); // which save is running
  const [reason, setReason] = useState<string | null>(null); // non-null = the disqualification reason field is open
  const title = e.submission.title;
  const { lock } = useReadOnly(); // « Voir en tant que »

  async function run(kind: 'scores' | 'comment' | 'decision', fn: () => Promise<unknown>) {
    setError(null);
    setBusy(kind);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }
  const saveScores = () =>
    run('scores', () => backend.decide(contest.id, e.id, { scores: Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])) }));
  const saving = (kind: typeof busy, idle: string) => (busy === kind ? 'Enregistrement...' : idle);

  return (
    <li style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {e.submission.image ? (
          // The submitted work or illustration, as a thumbnail (plain img + CDN URL, per the media rule).
          <img src={e.submission.image} alt="" width={40} height={52} style={{ objectFit: 'cover', borderRadius: 4, border: '1px solid var(--line)', flex: 'none' }} />
        ) : (
          <span aria-hidden style={{ width: 40, height: 52, borderRadius: 4, border: '1px solid var(--line)', flex: 'none', background: 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)' }} />
        )}
        <span aria-hidden style={dotAvatar(28, e.participant.avatar)} />
        <span style={{ fontSize: 14, minWidth: 0, flex: '1 1 200px' }}>
          <Link href={e.submission.href} style={{ fontWeight: 700, color: 'inherit' }}>{title}</Link>{' '}
          <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
            <Parts items={[e.participant.slug ? <Link key="p" href={`/${e.participant.slug}`} style={{ color: 'inherit' }}>{e.participant.name}</Link> : e.participant.name, e.submission.type === 'work' ? 'Œuvre' : 'Illustration', date(e.createdAt), ...(contest.publicVoting ? [`${e.publicVotes} votes`] : []), e.accepted ? 'Acceptée' : 'Disqualifiée']} />
          </span>
        </span>
        {!frozen && (
          <button type="button" className={`${e.accepted ? 'ep-btn-danger-outline' : 'ep-btn-success'} ed-tap`} style={small} disabled={busy === 'decision'} aria-busy={busy === 'decision'}
            {...lock} onClick={() => (e.accepted ? setReason('') : run('decision', () => backend.decide(contest.id, e.id, { accepted: true })))}>
            {busy === 'decision' && reason === null ? 'Enregistrement...' : e.accepted ? 'Disqualifier' : 'Accepter'}
          </button>
        )}
      </div>
      {reason !== null && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, flex: '1 1 240px' }}>
            Motif de la disqualification
            <input className="ep-input" value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} style={{ padding: '8px 10px' }} />
          </label>
          <button type="button" className="ep-btn-secondary ed-tap" style={small} onClick={() => setReason(null)}>Annuler</button>
          <button type="button" className="ep-btn-danger ed-tap" style={small} disabled={!reason.trim() || busy === 'decision'} aria-busy={busy === 'decision'} {...lock} onClick={() => run('decision', () => backend.decide(contest.id, e.id, { accepted: false, reason: reason.trim() }))}>
            {saving('decision', 'Confirmer la disqualification')}
          </button>
        </div>
      )}
      {e.scores && Object.keys(e.scores).length > 0 && (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
          <b>Moyenne du jury</b>{' '}<Parts items={Object.entries(e.scores).map(([k, v]) => `${k} ${v}`)} />
        </p>
      )}
      {e.accepted && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {contest.judgingCriteria.map((k) => (
            <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700 }}>
              {k}
              <input aria-label={`${k}, ${title}`} className="ep-input" inputMode="numeric" disabled={frozen} value={scores[k] ?? ''} onChange={(ev) => setScores({ ...scores, [k]: ev.target.value })} style={{ width: 72, padding: '8px 10px' }} />
            </label>
          ))}
          {!frozen && contest.judgingCriteria.length > 0 && (
            <button type="button" className="ep-btn-secondary ed-tap" style={small} disabled={busy === 'scores'} aria-busy={busy === 'scores'} {...lock} onClick={saveScores}>{saving('scores', 'Enregistrer les notes')}</button>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700 }}>
            Rang
            <input aria-label={`Rang, ${title}`} className="ep-input" inputMode="numeric" disabled={frozen} value={rank} onChange={(ev) => onRank(ev.target.value)} style={{ width: 72, padding: '8px 10px' }} />
          </label>
        </div>
      )}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {e.comments.map((m) => (
          <li key={m.id} style={{ fontSize: 12, color: 'var(--muted)' }}>
            <b>{m.visibleToApplicant ? 'Visible par la personne' : 'Note interne'}</b>{' '}{m.body}
          </li>
        ))}
      </ul>
      {!frozen && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input aria-label={`Commentaire, ${title}`} className="ep-input" value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={2000} style={{ flex: '1 1 220px', padding: '8px 10px' }} />
          <OnBrandCheckbox label="Visible par la personne" checked={visible} onChange={(ev) => setVisible(ev.target.checked)} />
          <button type="button" className="ep-btn-secondary ed-tap" style={small} disabled={!note.trim() || busy === 'comment'} aria-busy={busy === 'comment'} {...lock} onClick={() => run('comment', async () => { await backend.comment(contest.id, e.id, { body: note, visibleToApplicant: visible }); setNote(''); })}>
            {saving('comment', 'Commenter')}
          </button>
        </div>
      )}
      {error && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
    </li>
  );
}

/** `scope`: the editor's own contest, the staff console (lifecycle actions on top), or a reviewer's judging view. */
export default function ContestDetailClient({ id, scope = 'editeur' }: { id: string; scope?: ContestScope }) {
  const backend = contestBackend(scope);
  const staff = scope === 'admin';
  const { lock } = useReadOnly(); // « Voir en tant que »: every lifecycle, ranking and entry action
  const contest = useFetchState<OrganizerContestDto & { owner?: string | null }>(() => backend.get(id), [id, scope]);
  const [ladder, setLadder] = useState(0); // bumps when entries or winners change, so the leaderboard re-reads
  const [type, setType] = useState('');
  const [items, setItems] = useState<OrganizerEntryDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [ranks, setRanks] = useState<Record<string, string>>({});
  // The rank the server holds for every entry seen so far; an edit is whatever differs from it. A reload or a filter
  // change adopts the server ranks but keeps the edits, so unsaved work is never silently discarded.
  const known = useRef<Record<string, string>>({});
  const adopt = (rows: OrganizerEntryDto[]) => {
    const server = Object.fromEntries(rows.map((e) => [e.id, e.rank ? String(e.rank) : '']));
    setRanks((cur) => {
      const kept = Object.fromEntries(Object.entries(cur).filter(([k, v]) => k in known.current && v !== known.current[k]));
      return { ...server, ...kept };
    });
    known.current = { ...known.current, ...server };
  };
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null); // non-null = the staff's refusal reason field is open
  const [error, setError] = useState<string | null>(null);
  const [override, setOverride] = useState<(OrganizerContestDto & { owner?: string | null }) | null>(null);
  // A refresh re-reads the contest (data drops to null meanwhile): keep showing the last one, or the whole page would
  // swap to the skeleton and remount, losing what the user is typing in the panels (the jury search).
  const lastContest = useRef(contest.data);
  if (contest.data) lastContest.current = contest.data;
  const c = override ?? contest.data ?? (lastContest.current?.id === id ? lastContest.current : null);

  // Loads `pages` pages from the start (a refresh keeps what was already loaded), then adopts the server ranks.
  const load = useCallback(async (pages: number) => {
    setLoadState('loading');
    try {
      const all: OrganizerEntryDto[] = [];
      let next: string | undefined;
      let last: string | null = null;
      for (let i = 0; i < pages; i++) {
        const r = await backend.entries(id, { type, cursor: next });
        all.push(...r.items);
        last = r.nextCursor;
        if (!last) break;
        next = last;
      }
      setItems(all);
      setCursor(last);
      adopt(all);
      setLoadState('ready');
    } catch {
      setLoadState('error');
    }
  }, [id, type, scope]);
  const [pageCount, setPageCount] = useState(1);
  useEffect(() => { setPageCount(1); void load(1); }, [load]);
  const refresh = () => { void load(pageCount); contest.retry(); setLadder((n) => n + 1); };
  async function more() {
    if (!cursor) return;
    try {
      const r = await backend.entries(id, { type, cursor });
      setItems((cur) => [...cur, ...r.items]);
      adopt(r.items);
      setCursor(r.nextCursor);
      setPageCount((n) => n + 1);
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }

  const [saving, setSaving] = useState(false); // a lifecycle or ranking save is running (buttons show a spinner label)
  async function run(fn: () => Promise<unknown>, after?: () => void) {
    setError(null);
    setSaving(true);
    try {
      await fn();
      after?.();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  const label = (idle: string) => (saving ? 'Enregistrement...' : idle);
  // Only edited ranks are sent (null clears one): the rest of the podium, filtered out or not loaded, is untouched.
  const changed = Object.keys(ranks).filter((k) => ranks[k] !== known.current[k]);
  const saveRanking = () => {
    const sent = changed.map((entryId) => ({ entryId, rank: ranks[entryId].trim() ? Number(ranks[entryId]) : null }));
    return run(() => backend.rank(id, { ranks: sent }), () => {
      for (const r of sent) known.current[r.entryId] = r.rank === null ? '' : String(r.rank);
      refresh();
    });
  };

  if (contest.state === 'error' || loadState === 'error') {
    return <p role="alert" style={{ padding: 30, textAlign: 'center', color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger le concours.</p>;
  }
  if (!c) return <div role="status" aria-label="Chargement du concours" className="ep-skeleton-delayed ed-row" style={{ minHeight: 56 }} />;
  const frozen = c.state === 'results' || c.state === 'draft' || c.state === 'pending';
  const platform = !c.owner; // staff create, edit and publish only the platform's own contests
  const back = scope === 'admin' ? '/admin/concours' : scope === 'jury' ? `/concours/${id}` : '/espace-editeur/concours';
  const owner = scope === 'admin' ? (c.owner ?? 'Plateforme') : null;
  const Title = scope === 'jury' ? 'h1' : 'h2'; // the staff spaces' side panel carries the page's h1
  const filters: [string, string][] = [['', 'Toutes'], ...c.contentTypes.map((t): [string, string] => [t, CONTENT_TYPE_LABEL[t]])];

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <Link href={back} style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: 'var(--red-text)' }}>Concours</Link>
          <Title className="ed-title">{c.title}</Title>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            <Parts items={[STATE_LABEL[c.state], ...(owner ? [owner] : []), `Date limite ${date(c.deadline)}`, LEVEL_LABEL[c.level], c.contentTypes.map((t) => CONTENT_TYPE_LABEL[t]).join(', '), ...(c.lengthTypes.length ? [c.lengthTypes.map((t) => LENGTH_LABEL[t]).join(', ')] : [])]} />
          </span>
        </div>
        <div className="ed-spacer" />
        <div className="ed-head-actions">
          {scope === 'editeur' && (
            <Link href={`/espace-editeur/actualites/nouveau?concours=${c.id}`} className="ep-btn-secondary ed-tap" style={{ ...small, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
              Rédiger l&apos;actualité du concours
            </Link>
          )}
          {/* AD-9: a pending contest is frozen while the staff review it (the API refuses the edit too). */}
          {scope !== 'jury' && c.state !== 'results' && c.state !== 'pending' && (scope === 'editeur' || platform) && <button type="button" className="ep-btn-secondary ed-tap" style={small} {...lock} onClick={() => setEditing(true)}>Modifier</button>}
          {staff && platform && c.state === 'draft' && (
            <button type="button" className="ep-btn-primary ed-tap" style={small} disabled={saving} aria-busy={saving} {...lock} onClick={() => run(async () => setOverride(await api.setAdminContestStatus(id, 'publish')), refresh)}>{label('Publier le concours')}</button>
          )}
          {scope === 'editeur' && c.state === 'draft' && (
            // AD-9: an editor's contest goes live once the staff approve it (the route submits it).
            <button type="button" className="ep-btn-primary ed-tap" style={small} disabled={saving} aria-busy={saving} {...lock} onClick={() => run(async () => setOverride(await api.publishContest(id)), refresh)}>{label("Soumettre à l'approbation")}</button>
          )}
          {staff && c.state === 'pending' && refusal === null && (
            <>
              <button type="button" className="ep-btn-danger-outline ed-tap" style={small} disabled={saving} {...lock} onClick={() => setRefusal('')}>Refuser</button>
              <button type="button" className="ep-btn-success ed-tap" style={small} disabled={saving} aria-busy={saving} {...lock} onClick={() => run(async () => setOverride(await api.setAdminContestStatus(id, 'approve', { submittedAt: c.submittedAt ?? undefined })), refresh)}>{label('Approuver')}</button>
            </>
          )}
          {staff && c.state === 'live' && <button type="button" className="ep-btn-dark ed-tap" style={small} disabled={saving} aria-busy={saving} {...lock} onClick={() => run(() => api.setAdminContestStatus(id, 'close'), () => { setOverride(null); refresh(); })}>{label('Clôturer')}</button>}
          {scope !== 'jury' && c.state === 'closed' && !confirming && <button type="button" className="ep-btn-dark ed-tap" style={small} {...lock} onClick={() => setConfirming(true)}>Publier les résultats</button>}
        </div>
      </div>
      <div className="ed-body" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 16 }}>
        {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--red-text)', fontWeight: 700 }}>{error}</p>}
        {c.state === 'pending' && (
          <p role="status" className="ep-card" style={{ margin: 0, padding: '12px 16px', fontSize: 13 }}>
            {staff ? "En attente de l'approbation de l'équipe." : "En attente d'approbation : l'équipe Encre & Plume le met en ligne dès qu'elle l'a validé. Il ne se modifie plus pendant l'examen."}
          </p>
        )}
        {scope === 'editeur' && c.state === 'draft' && c.rejectionReason && (
          <div className="ep-card" style={{ padding: '12px 16px', fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <b style={{ color: 'var(--red-text)' }}>Refusé par l&apos;équipe</b>
            <span>{c.rejectionReason}</span>
          </div>
        )}
        {refusal !== null && (
          <div role="alertdialog" aria-label="Refuser le concours" className="ep-card" style={{ padding: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, flex: '1 1 260px' }}>
              Motif du refus
              <input className="ep-input" value={refusal} maxLength={500} onChange={(ev) => setRefusal(ev.target.value)} style={{ padding: '8px 10px' }} />
            </label>
            <button type="button" className="ep-btn-secondary ed-tap" style={small} onClick={() => setRefusal(null)}>Annuler</button>
            <button type="button" className="ep-btn-danger ed-tap" style={small} disabled={!refusal.trim() || saving} aria-busy={saving} {...lock} onClick={() => run(async () => setOverride(await api.setAdminContestStatus(id, 'reject', { reason: refusal.trim() })), () => { setRefusal(null); refresh(); })}>
              {label('Confirmer le refus')}
            </button>
          </div>
        )}
        {confirming && (
          <div role="alertdialog" aria-label="Publier les résultats" className="ep-card" style={{ padding: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <p style={{ margin: 0, fontSize: 13, flex: '1 1 260px' }}>Le classement et les notes deviennent publics et les participations ne pourront plus changer. Cette action est définitive.</p>
            <button type="button" className="ep-btn-secondary ed-tap" style={small} onClick={() => setConfirming(false)}>Annuler</button>
            <button type="button" className="ep-btn-success ed-tap" style={small} disabled={saving} aria-busy={saving} {...lock} onClick={() => run(() => (staff ? api.setAdminContestStatus(id, 'publish_results') : api.publishContestResults(id)), () => { setConfirming(false); setOverride(null); refresh(); })}>{label('Confirmer la publication')}</button>
          </div>
        )}
        <section className="ep-card ed-main" aria-labelledby="ce-entries" style={{ overflow: 'hidden', gap: 0 }}>
          <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <h2 id="ce-entries" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0, flex: 1 }}>
              Participations ({c.entryCount})
            </h2>
            <div role="group" aria-label="Type de contenu" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {filters.map(([v, l]) => (
                <button key={v} type="button" aria-pressed={type === v} className={`${type === v ? 'ep-btn-dark' : 'ep-btn-secondary'} ed-tap`} style={small} onClick={() => setType(v)}>{l}</button>
              ))}
            </div>
            {!frozen && <button type="button" className="ep-btn-secondary ed-tap" style={small} disabled={!changed.length || saving} aria-busy={saving} {...lock} onClick={saveRanking}>{label('Enregistrer le classement')}</button>}
          </div>
          {loadState === 'ready' && items.length === 0 && <p style={{ padding: '18px 16px', margin: 0, fontSize: 13, color: 'var(--muted)' }}>Aucune participation pour l&apos;instant.</p>}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {items.map((e) => (
              <EntryRow key={`${e.id}-${e.accepted}-${e.rank}`} contest={c} backend={backend} e={e} frozen={frozen} rank={ranks[e.id] ?? ''} onRank={(v) => setRanks((cur) => ({ ...cur, [e.id]: v }))} onChanged={refresh} />
            ))}
          </ul>
          {cursor && (
            <div style={{ padding: 14, textAlign: 'center' }}>
              <button type="button" className="ep-btn-secondary ed-tap" style={small} onClick={more}>Charger plus</button>
            </div>
          )}
        </section>
        {staff && !frozen && <ContestAddEntry id={id} onAdded={refresh} />}
        {c.state !== 'draft' && c.state !== 'pending' && <ContestRanking id={id} frozen={c.state === 'results'} canOperate={scope !== 'jury'} refreshKey={ladder} onChanged={refresh} />}
        <ContestJury id={id} />
      </div>
      {editing && <ContestFormModal contest={c} staff={staff} onClose={() => setEditing(false)} onSaved={(n) => { setOverride(n); setEditing(false); }} />}
    </div>
  );
}
