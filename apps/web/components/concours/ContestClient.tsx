'use client';

// PUB-7: contest page. Rules and prizes, the « Participer » form (a published work or illustration),
// the public entries with the vote toggle, and, on my own entry, the feedback the jury released and its
// withdrawal (AD-9, owner 2026-12-15: until the results are out, two steps like every destructive move).
// Server-enforced: the deadline, one entry per account, no vote on your own entry, who may withdraw.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ContestDetail, ContestEntriesResponse, ContestEntryItem, ContestEntryFeedback } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { deadlineLabel, entryCountLabel, rankLabel } from '../../lib/contests';
import { useSession } from '../../lib/session';
import { useAuthGate } from '../../lib/useAuthGate';
import { useFetchState } from '../../lib/useFetchState';
import BackButton from '../BackButton';
import { CheckIcon } from '../icons';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import RichTextView from '../richtext/RichTextView';
import Toast from '../Toast';
import './contests.css';
import { useReadOnly } from '../../lib/viewAs';

const errMsg = (e: unknown, fallback: string) => (e as { message?: string } | null)?.message ?? fallback;

function Participate({ contest, onEntered, notify }: { contest: ContestDetail; onEntered: () => void; notify: (m: string) => void }) {
  const { account, loading } = useSession();
  const { lock } = useReadOnly(); // Task 25
  const [choice, setChoice] = useState('');
  const [sending, setSending] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const options = useFetchState(() => (account && contest.status === 'active' && !contest.myEntryId ? api.getContestSubmissionOptions() : Promise.resolve(null)), [account?.id, contest.status, contest.myEntryId]);
  const box = { padding: 18 } as const;

  if (contest.myEntryId) {
    return (
      <div style={box}>
        <p role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14, margin: 0 }}>
          <CheckIcon size={16} style={{ color: 'var(--green)' }} /> Votre participation est enregistrée
        </p>
      </div>
    );
  }
  if (contest.status === 'closed') {
    return (
      <div style={box}>
        <button type="button" className="ep-btn-primary" disabled style={{ width: '100%', minHeight: 44 }}>Concours clôturé</button>
      </div>
    );
  }
  if (!account) {
    return (
      <div style={box}>
        <Link
          href="/connexion"
          className="ep-btn-primary"
          aria-label={`Se connecter pour participer à ${contest.title}`}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, textDecoration: 'none', opacity: loading ? 0.6 : 1 }}
        >
          Se connecter pour participer
        </Link>
      </div>
    );
  }

  const all = options.data ? [...options.data.works.map((w) => ({ key: `w:${w.id}`, label: `${w.title} (œuvre)` })), ...options.data.illustrations.map((i) => ({ key: `i:${i.id}`, label: `${i.title} (illustration)` }))] : [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!choice) {
      setInvalid(true);
      return;
    }
    setSending(true);
    try {
      const id = choice.slice(2);
      await api.enterContest(contest.id, choice.startsWith('w:') ? { workId: id } : { illustrationId: id });
      notify('Participation envoyée.');
      onEntered();
    } catch (err) {
      notify(errMsg(err, 'Impossible d’envoyer votre participation.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ ...box, display: 'flex', flexDirection: 'column', gap: 12 }} noValidate>
      <label htmlFor="contest-submission" style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted2)', letterSpacing: '.05em', textTransform: 'uppercase' }}>
        Ma participation
      </label>
      {options.state === 'ready' && all.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>Publiez une œuvre ou une illustration pour pouvoir participer.</p>
      ) : (
        <>
          <OnBrandSelect id="contest-submission" value={choice} onChange={(e) => { setChoice(e.target.value); setInvalid(false); }} aria-label="Œuvre ou illustration à présenter">
            <option value="">Choisir une œuvre ou une illustration</option>
            {all.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </OnBrandSelect>
          {invalid && <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: 0 }}>Choisissez ce que vous présentez.</p>}
          <button type="submit" className="ep-btn-primary" disabled={sending} {...lock} aria-label={`Participer au concours ${contest.title}`} style={{ minHeight: 44 }}>
            {sending ? 'Envoi en cours…' : 'Envoyer ma participation'}
          </button>
        </>
      )}
    </form>
  );
}

function Feedback({ contestId, entryId }: { contestId: string; entryId: string }) {
  const f = useFetchState<ContestEntryFeedback>(() => api.getContestEntryFeedback(contestId, entryId), [contestId, entryId]);
  if (f.state === 'loading') return <p role="status" style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>Chargement des retours…</p>;
  if (f.state === 'error' || !f.data) return <p role="alert" style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, margin: 0 }}>Impossible de charger les retours.</p>;
  const { comments, scores, rank } = f.data;
  const scoreRows = Object.entries(scores ?? {});
  return (
    <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rank !== null && <div style={{ fontWeight: 700 }}>Classement final : {rankLabel(rank)}</div>}
      {scoreRows.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {scoreRows.map(([k, v]) => (
            <li key={k}>{k} : <b>{v}</b></li>
          ))}
        </ul>
      )}
      {comments.length === 0 ? <span style={{ color: 'var(--muted)' }}>Aucun retour pour le moment.</span> : comments.map((m) => <p key={m.id} style={{ margin: 0, lineHeight: 1.5 }}>{m.body}</p>)}
    </div>
  );
}

function Entry({ entry, contest, notify, onWithdrawn }: { entry: ContestEntryItem; contest: ContestDetail; notify: (m: string) => void; onWithdrawn: () => void }) {
  const { account } = useSession();
  const gate = useAuthGate(account);
  const { lock } = useReadOnly(); // Task 25
  const [vote, setVote] = useState({ votes: entry.votes, hasVoted: entry.hasVoted });
  const [busy, setBusy] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function withdraw() {
    setBusy(true);
    try {
      await api.withdrawContestEntry(contest.id, entry.id);
      notify('Participation retirée.');
      onWithdrawn();
    } catch (err) {
      notify(errMsg(err, 'Impossible de retirer la participation.'));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }
  const votable = contest.publicVoting && contest.status === 'active' && !contest.resultsPublished && !entry.isOwn;
  const winner = contest.resultsPublished && entry.rank !== null && entry.rank <= 3;

  const toggle = () => gate(() => void toggleNow());
  async function toggleNow() {
    const prev = vote;
    setVote({ votes: (prev.votes ?? 0) + (prev.hasVoted ? -1 : 1), hasVoted: !prev.hasVoted });
    setBusy(true);
    try {
      await (prev.hasVoted ? api.unvoteContestEntry(contest.id, entry.id) : api.voteContestEntry(contest.id, entry.id));
    } catch (err) {
      setVote(prev);
      notify(errMsg(err, 'Impossible d’enregistrer votre vote.'));
    } finally {
      setBusy(false);
    }
  }

  const s = entry.submission;
  return (
    <li className={winner ? 'ep-contest-entry ep-contest-entry--winner' : 'ep-contest-entry'}>
      <Link href={s.href} aria-label={`${s.title}, voir la participation`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {s.image ? <img src={s.image} alt="" className="ep-contest-thumb" loading="lazy" /> : <span aria-hidden="true" className="ep-contest-thumb" />}
      </Link>
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
        {contest.resultsPublished && entry.rank !== null && <span style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase' }}>{rankLabel(entry.rank)}</span>}
        <Link href={s.href} className="ep-contest-link" style={{ fontWeight: 700, fontSize: 14 }}>{s.title}</Link>
        <div style={{ fontSize: 13 }}>
          {entry.participant.slug ? <Link href={`/${entry.participant.slug}`} className="ep-contest-link">{entry.participant.name}</Link> : entry.participant.name}
        </div>
        <div style={{ fontSize: 12 }}>
          <Parts items={[`${s.likes} ${s.likes > 1 ? 'mentions j’aime' : 'mention j’aime'}`, ...(vote.votes !== null ? [`${vote.votes} ${vote.votes > 1 ? 'votes' : 'vote'}`] : [])]} />
        </div>
        {votable && (
          <button
            type="button"
            onClick={() => void toggle()}
            aria-busy={gate.pending || undefined}
            disabled={busy}
            {...lock}
            aria-pressed={vote.hasVoted}
            aria-label={`${vote.hasVoted ? 'Retirer mon vote pour' : 'Voter pour'} ${s.title}`}
            className={vote.hasVoted ? 'ep-btn-dark' : 'ep-btn-secondary'}
            style={{ minHeight: 44, marginTop: 'auto' }}
          >
            {vote.hasVoted ? 'Vote enregistré' : 'Voter'}
          </button>
        )}
        {entry.isOwn && (
          <>
            <button type="button" className="ep-btn-secondary" aria-expanded={showFeedback} onClick={() => setShowFeedback((v) => !v)} style={{ minHeight: 44, marginTop: 'auto' }}>
              Mes retours
            </button>
            {showFeedback && <Feedback contestId={contest.id} entryId={entry.id} />}
          </>
        )}
        {entry.canWithdraw &&
          (confirming ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>La participation, ses votes et les retours du jury seront supprimés.</span>
              <button type="button" className="ep-btn-danger" disabled={busy} aria-busy={busy || undefined} onClick={() => void withdraw()} style={{ minHeight: 44 }}>
                Confirmer le retrait
              </button>
              <button type="button" className="ep-btn-secondary" disabled={busy} onClick={() => setConfirming(false)} style={{ minHeight: 44 }}>
                Annuler
              </button>
            </div>
          ) : (
            <button type="button" className="ep-btn-danger-outline" aria-label={`Retirer la participation, ${s.title}`} onClick={() => setConfirming(true)} {...lock} style={{ minHeight: 44 }}>
              Retirer la participation
            </button>
          ))}
      </div>
    </li>
  );
}

function Entries({ contest, version, notify, onWithdrawn }: { contest: ContestDetail; version: number; notify: (m: string) => void; onWithdrawn: () => void }) {
  const first = useFetchState(() => api.getContestEntries(contest.id), [contest.id, version]);
  const [more, setMore] = useState<ContestEntriesResponse | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => setMore(null), [version]);

  if (first.state === 'loading') return <div role="status" aria-label="Chargement des participations…" className="ep-skeleton-delayed ep-card" style={{ height: 160 }} />;
  if (first.state === 'error') {
    return (
      <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les participations.</p>
        <button type="button" onClick={first.retry} className="ep-btn-primary">Réessayer</button>
      </div>
    );
  }
  const items = [...(first.data?.items ?? []), ...(more?.items ?? [])];
  const nextCursor = more ? more.nextCursor : (first.data?.nextCursor ?? null);
  if (!items.length) {
    return (
      <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucune participation pour le moment</p>
      </div>
    );
  }
  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api.getContestEntries(contest.id, { cursor: nextCursor });
      setMore((m) => ({ items: [...(m?.items ?? []), ...page.items], nextCursor: page.nextCursor }));
    } catch {
      notify('Impossible de charger la suite.');
    } finally {
      setLoadingMore(false);
    }
  }
  return (
    <>
      <ul className="ep-contest-entries" aria-label="Participations">
        {items.map((e) => (
          <Entry key={e.id} entry={e} contest={contest} notify={notify} onWithdrawn={onWithdrawn} />
        ))}
      </ul>
      {nextCursor && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <button type="button" className="ep-btn-secondary" onClick={() => void loadMore()} disabled={loadingMore} style={{ minHeight: 44, padding: '0 22px' }}>
            Afficher plus
          </button>
        </div>
      )}
    </>
  );
}

export default function ContestClient({ id }: { id: string }) {
  const { account } = useSession();
  const [version, setVersion] = useState(0);
  const { state, data: c, error, retry } = useFetchState(() => api.getContest(id), [id, account?.id, version]);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const notify = (m: string) => {
    setToast(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 3500);
  };

  let body: React.ReactNode;
  if (state === 'loading' && !c) {
    body = <div role="status" aria-label="Chargement du concours…" className="ep-skeleton-delayed" style={{ height: 240, marginTop: 14, borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />;
  } else if (!c) {
    const code = (error as { statusCode?: number } | null)?.statusCode;
    body = code === 404 || code === 400 ? (
      <div style={{ textAlign: 'center', padding: '50px 0' }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(32px, 6vw, 56px)', textTransform: 'uppercase', margin: '0 0 12px' }}>Concours introuvable</h1>
        <p style={{ color: 'var(--ink2)', fontSize: 15, margin: 0 }}>Ce concours n’existe pas.</p>
      </div>
    ) : (
      <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center', marginTop: 14 }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger le concours. Veuillez réessayer.</p>
        <button type="button" onClick={retry} className="ep-btn-primary">Réessayer</button>
      </div>
    );
  } else {
    const label = { fontSize: 11, fontWeight: 700, color: 'var(--muted2)', letterSpacing: '.05em', textTransform: 'uppercase' } as const;
    body = (
      <div className="ep-contest-layout">
        <div style={{ minWidth: 0 }}>
          {/* PE-6: a sponsored contest names its house; a platform contest carries the Encre & Plume banner. */}
          {c.presentedBy && <div style={{ ...label, color: 'var(--red-text)', marginBottom: 8 }}>Présenté par {c.presentedBy}</div>}
          <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(30px, 5vw, 46px)', lineHeight: 1, textTransform: 'uppercase', margin: '0 0 10px' }}>{c.title}</h1>
          <div style={{ fontSize: 13, marginBottom: 16 }}>
            <Parts lead items={[...(c.theme ? [`Thème « ${c.theme} »`] : []), deadlineLabel(c.deadline), entryCountLabel(c.entryCount)]} />
          </div>
          {/* AD-8: both are the server's sanitized rich text. */}
          {c.description && <RichTextView html={c.description} />}
          {c.rules && (
            <section aria-label="Règlement" style={{ marginBottom: 18 }}>
              <div style={{ ...label, marginBottom: 8 }}>Règlement</div>
              <RichTextView html={c.rules} />
            </section>
          )}
          <h2 style={{ ...label, margin: '28px 0 12px' }}>Participations</h2>
          <Entries contest={c} version={version} notify={notify} onWithdrawn={() => setVersion((v) => v + 1)} />
        </div>
        <aside className="ep-card" aria-label="Participer" style={{ overflow: 'hidden' }}>
          <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', padding: 18 }}>
            <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--red-text)' }}>{c.status === 'active' ? 'Concours ouvert' : 'Concours clôturé'}</span>
            <div style={{ fontSize: 13, marginTop: 8, opacity: 0.85 }}>{deadlineLabel(c.deadline)}</div>
          </div>
          {c.prizes.length > 0 && (
            <div style={{ padding: '18px 18px 0' }}>
              <div style={{ ...label, marginBottom: 10 }}>Récompenses</div>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                {c.prizes.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          <Participate contest={c} onEntered={() => setVersion((v) => v + 1)} notify={notify} />
          {c.isJuror && (
            <div style={{ padding: '0 18px 18px' }}>
              <Link href={`/concours/${c.id}/jury`} className="ep-btn-secondary" style={{ display: 'inline-block', padding: '10px 14px', fontSize: 13, minHeight: 44 }}>Jury</Link>
            </div>
          )}
        </aside>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
      <BackButton fallbackHref="/concours" fallbackLabel="Concours" />
      {body}
      <Toast message={toast} />
    </div>
  );
}
