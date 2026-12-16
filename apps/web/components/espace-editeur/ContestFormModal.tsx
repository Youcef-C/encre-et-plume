'use client';

// PE-6 — « Lancer un concours ». Inferred story (the prototype draws only the modal hook), so this is the
// shared dialog shell with a clearly sectioned form: brief, announcement and banner, dates, récompenses, jury.
// A live contest is a promise to entrants, so only its text and a later deadline are editable (the API refuses
// the rest). On creation: « Rédiger l'article » opens the AD-8 editor pre-linked once the draft exists, « Lier un
// article existant » links one the caller wrote, and the jury picked here is appointed right after creation.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  CONTEST_CONTENT_TYPES,
  CONTEST_DESCRIPTION_MAX,
  CONTEST_LENGTH_TYPES,
  CONTEST_LEVELS,
  CONTEST_RULES_MAX,
  type ContestBrief,
  type ContestContentType,
  type ContestLengthType,
  type ContestLevel,
  type AdminArticleItem,
  type OrganizerContestDto,
  type PeopleSearchItem,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { contestBackend, type ContestScope } from '../../lib/contestBackend';
import { apiErrorMessage } from '../../lib/apiError';
import { CONTENT_TYPE_LABEL, LENGTH_LABEL, LEVEL_LABEL, prizeText, rankLabel } from '../../lib/contestOrganizer';
import { useScrollLock } from '../../lib/useScrollLock';
import OnBrandSelect from '../form/OnBrandSelect';
import OnBrandMultiSelect from '../form/OnBrandMultiSelect';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import GenreChip from '../GenreChip';
import GenreSuggestInput from '../GenreSuggestInput';
import RichTextEditor from '../richtext/RichTextEditor';
import { XIcon } from '../icons';
import { bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';

const FAILED = 'Échec de la création du concours.';
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
/** A date input holds a day; the deadline is the end of that day, local time. */
const endOfDay = (d: string) => new Date(`${d}T23:59:00`).toISOString();
const startOfDay = (d: string) => new Date(`${d}T00:00:00`).toISOString();

export default function ContestFormModal({
  contest,
  staff = false,
  onClose,
  onSaved,
}: {
  contest?: OrganizerContestDto;
  /** AD-9: a staff member saving a platform contest (admin routes). */
  staff?: boolean;
  onClose: () => void;
  onSaved: (c: OrganizerContestDto) => void;
}) {
  useScrollLock();
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const live = !!contest?.publishedAt; // the terms are frozen, text and a later deadline stay editable
  const [title, setTitle] = useState(contest?.title ?? '');
  const [theme, setTheme] = useState(contest?.theme ?? '');
  const [description, setDescription] = useState(contest?.description ?? '');
  const [rules, setRules] = useState(contest?.rules ?? '');
  const [types, setTypes] = useState<ContestContentType[]>(contest?.contentTypes ?? ['manga']);
  const [lengths, setLengths] = useState<ContestLengthType[]>(contest?.lengthTypes ?? []);
  const [genres, setGenres] = useState<string[]>(contest?.genres ?? []);
  const [addingGenre, setAddingGenre] = useState(false);
  const [level, setLevel] = useState<ContestLevel>(contest?.level ?? 'ouvert');
  const [teams, setTeams] = useState(contest?.participation === 'teams');
  const [teamSize, setTeamSize] = useState(contest?.maxTeamSize ? String(contest.maxTeamSize) : '');
  const [startAt, setStartAt] = useState(day(contest?.startAt ?? null));
  const [deadline, setDeadline] = useState(day(contest?.deadline ?? null));
  const [resultsAt, setResultsAt] = useState(day(contest?.resultsAt ?? null));
  const [prizes, setPrizes] = useState(contest ? contest.prizes.map(prizeText) : ['']);
  const [winners, setWinners] = useState(String(contest?.winnerCount ?? 1));
  const [criteria, setCriteria] = useState((contest?.judgingCriteria ?? ['Narration', 'Dessin', 'Originalité']).join(', '));
  const [scale, setScale] = useState(String(contest?.scoreScale ?? 10));
  const [voting, setVoting] = useState(contest?.publicVoting ?? false);
  const [weight, setWeight] = useState(String(contest?.publicWeight ?? 0));
  const [branded, setBranded] = useState(!!contest?.branding);
  const [articleMode, setArticleMode] = useState<'later' | 'write' | 'link'>('later');
  const [articleId, setArticleId] = useState('');
  const [articles, setArticles] = useState<AdminArticleItem[] | null>(null);
  const [articlesCursor, setArticlesCursor] = useState<string | null>(null);
  // After creation, the jury appointments that were refused (named before leaving the dialog).
  const [created, setCreated] = useState<{ contest: OrganizerContestDto; refused: string[] } | null>(null);
  const [jurors, setJurors] = useState<PeopleSearchItem[]>([]);
  const [jq, setJq] = useState('');
  const [found, setFound] = useState<PeopleSearchItem[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    firstRef.current?.focus();
  }, []);
  // « Lier un article existant »: the caller's own articles; an editor relinks only one not yet published (AD-8).
  useEffect(() => {
    if (articleMode !== 'link' || articles) return;
    api.getAdminArticles({ mine: 'true' }).then((r) => { setArticles(r.items); setArticlesCursor(r.nextCursor); }, () => setArticles([]));
  }, [articleMode, articles]);
  const moreArticles = () => {
    if (!articlesCursor) return;
    api.getAdminArticles({ mine: 'true', cursor: articlesCursor }).then((r) => { setArticles((cur) => [...(cur ?? []), ...r.items]); setArticlesCursor(r.nextCursor); }, () => setArticlesCursor(null));
  };
  const linkable = (articles ?? []).filter((a) => staff || a.status === 'draft' || a.status === 'pending_review');
  useEffect(() => {
    const term = jq.trim();
    if (term.length < 2) return setFound([]);
    const t = setTimeout(() => { api.searchPeople(term).then((r) => setFound(r.items), () => setFound([])); }, 300);
    return () => clearTimeout(t);
  }, [jq]);

  const filled = prizes.map((p) => p.trim()).filter(Boolean);
  const ready = !!title.trim() && !!theme.trim() && !!types.length && !!filled.length && !!deadline && (articleMode !== 'link' || !!articleId);

  async function save() {
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    const brief: ContestBrief = {
      title: title.trim(), theme: theme.trim(), description: description.trim() || null, rules: rules.trim() || null,
      contentTypes: types, lengthTypes: lengths, genres, level, participation: teams ? 'teams' : 'solo', maxTeamSize: teams && teamSize ? Number(teamSize) : null,
      startAt: startAt ? startOfDay(startAt) : null, deadline: endOfDay(deadline), resultsAt: resultsAt ? endOfDay(resultsAt) : null,
      winnerCount: Number(winners) || 1, prizes: filled.map((p, i) => `${rankLabel(i)} : ${p}`),
      judgingCriteria: criteria.split(',').map((c) => c.trim()).filter(Boolean), scoreScale: Number(scale) || 10, publicVoting: voting, publicWeight: voting ? Number(weight) || 0 : 0,
      ...(staff ? {} : { branded }), ...(articleMode === 'link' && articleId ? { articleId } : {}),
    };
    try {
      const b = contestBackend(staff ? 'admin' : 'editeur');
      const saved = contest ? await b.update(contest.id, brief) : await b.create(brief);
      if (!contest) {
        // Appointed one by one once the contest exists (the AD-9 route and its rights; they are told when it goes live).
        const refused: string[] = [];
        for (const j of jurors) await api.addContestReviewer(saved.id, j.userId).catch(() => refused.push(j.name));
        if (refused.length) return setCreated({ contest: saved, refused }); // named before leaving; « Continuer » goes on
        return finish(saved);
      }
      onSaved(saved);
    } catch (e) {
      const reason = apiErrorMessage(e, '');
      setError(reason ? `${FAILED} ${reason}` : FAILED);
    } finally {
      setPending(false);
    }
  }

  /** After a creation: the AD-8 editor pre-linked (« Rédiger l'article »), else the new contest. */
  function finish(saved: OrganizerContestDto) {
    if (articleMode === 'write') return router.push(`${staff ? '/admin/articles/nouveau' : '/espace-editeur/actualites/nouveau'}?concours=${saved.id}`);
    onSaved(saved);
  }
  const close = () => (created ? finish(created.contest) : onClose());

  // justify-content: flex-end puts the free space above the label, so the inputs of a side-by-side row share one
  // bottom line even when one label wraps onto two lines.
  const field = (fid: string, label: string, input: ReactNode) => (
    <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 6, minWidth: 0 }}>
      <label htmlFor={fid} style={sectionLabel}>{label}</label>
      {input}
    </div>
  );
  const legend = (t: string) => <legend style={{ ...sectionLabel, fontFamily: 'var(--font-display)', fontSize: 14, color: 'var(--ink)', padding: 0, marginBottom: 6 }}>{t}</legend>;
  const grid = (min: number) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 12 }) as const;
  const set = { border: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 } as const;
  const input = { padding: '10px 12px' } as const;

  return (
    <div onClick={close} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={contest ? 'Modifier le concours' : 'Lancer un concours'}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? close() : focusTrap(e, dialogRef))}
        style={panelStyle(620)}
      >
        <div style={{ flex: 'none', padding: '12px 15px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 20, textTransform: 'uppercase', lineHeight: 1, margin: 0 }}>
            {contest ? 'Modifier le concours' : 'Lancer un concours'}
          </h2>
          <button type="button" onClick={close} aria-label="Fermer" className="ed-tap" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 4 }}>
            <XIcon size={14} />
          </button>
        </div>
        <div style={{ ...bodyStyle, padding: 15, gap: 18 }}>
          {live && <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Le concours est publié : seuls la description, le règlement et une date limite plus tardive sont modifiables.</p>}
          <fieldset style={set} disabled={live}>
            {legend('Le concours')}
            {field(`${id}-title`, 'Titre', <input ref={firstRef} id={`${id}-title`} className="ep-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} style={input} />)}
            {field(`${id}-theme`, 'Thème', <input id={`${id}-theme`} className="ep-input" value={theme} onChange={(e) => setTheme(e.target.value)} maxLength={200} style={input} />)}
          </fieldset>
          <fieldset style={set}>
            {legend('Annonce et bannière')}
            {staff ? (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Concours de la plateforme, sous la bannière Encre & Plume.</p>
            ) : (
              <OnBrandCheckbox label="Présenter le concours sous la bannière de ma maison (concours sponsorisé)" checked={branded} onChange={(e) => setBranded(e.target.checked)} />
            )}
            {!contest && field(`${id}-art`, "Article d'annonce", (
              <OnBrandSelect id={`${id}-art`} value={articleMode} onChange={(e) => setArticleMode(e.target.value as typeof articleMode)} style={input}>
                <option value="later">Plus tard</option>
                <option value="write">Rédiger l&apos;article</option>
                <option value="link">Lier un article existant</option>
              </OnBrandSelect>
            ))}
            {!contest && articleMode === 'write' && <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>{staff ? "L'éditeur d'article s'ouvre une fois le brouillon créé, déjà lié au concours." : "L'éditeur d'article s'ouvre une fois le brouillon créé, déjà lié au concours. L'article paraît après l'approbation de l'administration."}</p>}
            {!contest && articleMode === 'link' && (articles === null ? (
              <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Chargement de vos articles...</p>
            ) : linkable.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Aucun article à lier : rédigez-en un.</p>
            ) : (
              field(`${id}-artid`, 'Article à lier', (
                <OnBrandSelect id={`${id}-artid`} value={articleId} onChange={(e) => setArticleId(e.target.value)} style={input}>
                  <option value="">Choisir un article</option>
                  {linkable.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                </OnBrandSelect>
              ))
            ))}
            {!contest && articleMode === 'link' && articlesCursor && (
              <button type="button" className="ep-btn-secondary ed-tap" style={{ alignSelf: 'flex-start', fontSize: 12, padding: '8px 12px' }} onClick={moreArticles}>Voir plus d&apos;articles</button>
            )}
          </fieldset>
          <RichTextEditor id={`${id}-desc`} label="Description" value={description} onChange={setDescription} maxTextLength={CONTEST_DESCRIPTION_MAX} imageKind="contest" documentKind="article_document" />
          <RichTextEditor id={`${id}-rules`} label="Règlement et conditions" value={rules} onChange={setRules} maxTextLength={CONTEST_RULES_MAX} imageKind="contest" documentKind="article_document" />
          <fieldset style={set} disabled={live}>
            {legend('Participation')}
            <div role="group" aria-label="Type de contenu jugé" style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              {CONTEST_CONTENT_TYPES.map((t) => (
                <OnBrandCheckbox key={t} label={CONTENT_TYPE_LABEL[t]} checked={types.includes(t)} onChange={(e) => setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))} />
              ))}
            </div>
            <OnBrandMultiSelect
              label="Format et longueur"
              options={CONTEST_LENGTH_TYPES.map((v) => ({ value: v, label: LENGTH_LABEL[v] }))}
              values={lengths}
              onChange={(next) => setLengths(next as ContestLengthType[])}
            />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={sectionLabel}>Genres</span>
              {genres.length === 0 && !addingGenre && <span style={{ fontSize: 12, color: 'var(--muted)' }}>Tous genres</span>}
              {genres.map((g) => <GenreChip key={g} label={g} onRemove={() => setGenres(genres.filter((x) => x !== g))} />)}
              {addingGenre ? (
                <GenreSuggestInput ariaLabel="Ajouter un genre" onAdd={(g) => { setGenres((cur) => (cur.includes(g) ? cur : [...cur, g])); setAddingGenre(false); }} onCancel={() => setAddingGenre(false)} />
              ) : (
                <button type="button" className="ep-btn-secondary ed-tap" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setAddingGenre(true)}>＋ Genre</button>
              )}
            </div>
            <div style={grid(160)}>
              {field(`${id}-level`, 'Niveau', (
                <OnBrandSelect id={`${id}-level`} value={level} onChange={(e) => setLevel(e.target.value as ContestLevel)} style={input}>
                  {CONTEST_LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                </OnBrandSelect>
              ))}
              {field(`${id}-part`, 'Participation', (
                <OnBrandSelect id={`${id}-part`} value={teams ? 'teams' : 'solo'} onChange={(e) => setTeams(e.target.value === 'teams')} style={input}>
                  <option value="solo">Solo</option>
                  <option value="teams">En équipe autorisée</option>
                </OnBrandSelect>
              ))}
              {teams && field(`${id}-team`, "Taille maximale d'équipe", <input id={`${id}-team`} className="ep-input" inputMode="numeric" value={teamSize} onChange={(e) => setTeamSize(e.target.value)} style={input} />)}
            </div>
          </fieldset>
          <fieldset style={{ ...set, ...grid(160) }}>
            <legend style={{ ...sectionLabel, fontFamily: 'var(--font-display)', fontSize: 14, color: 'var(--ink)', padding: 0, marginBottom: 6 }}>Dates</legend>
            {field(`${id}-start`, 'Début (facultatif)', <input id={`${id}-start`} type="date" className="ep-input" value={startAt} disabled={live} onChange={(e) => setStartAt(e.target.value)} style={input} />)}
            {field(`${id}-dl`, 'Date limite', <input id={`${id}-dl`} type="date" className="ep-input" value={deadline} onChange={(e) => setDeadline(e.target.value)} style={input} />)}
            {field(`${id}-res`, 'Annonce des résultats (facultatif)', <input id={`${id}-res`} type="date" className="ep-input" value={resultsAt} disabled={live} onChange={(e) => setResultsAt(e.target.value)} style={input} />)}
          </fieldset>
          <fieldset style={set} disabled={live}>
            {legend('Récompenses')}
            {prizes.map((p, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700, minWidth: 64 }}>{rankLabel(i)}</span>
                <input aria-label={`Récompense, ${rankLabel(i)}`} className="ep-input" value={p} onChange={(e) => setPrizes(prizes.map((x, j) => (j === i ? e.target.value : x)))} maxLength={280} style={{ ...input, flex: 1, minWidth: 0 }} />
                {prizes.length > 1 && (
                  <button type="button" aria-label={`Retirer la récompense, ${rankLabel(i)}`} className="ep-btn-secondary ed-tap" style={{ padding: 8 }} onClick={() => setPrizes(prizes.filter((_, j) => j !== i))}>
                    <XIcon size={12} />
                  </button>
                )}
              </div>
            ))}
            <button type="button" className="ep-btn-secondary ed-tap" style={{ alignSelf: 'flex-start', fontSize: 12, padding: '8px 12px' }} onClick={() => setPrizes([...prizes, ''])}>＋ Ajouter une récompense</button>
            {field(`${id}-win`, 'Nombre de gagnantes et gagnants', <input id={`${id}-win`} className="ep-input" inputMode="numeric" value={winners} onChange={(e) => setWinners(e.target.value)} style={input} />)}
          </fieldset>
          <fieldset style={set} disabled={live}>
            {legend('Jury et évaluation')}
            {field(`${id}-crit`, 'Critères de notation, séparés par des virgules', <input id={`${id}-crit`} className="ep-input" value={criteria} onChange={(e) => setCriteria(e.target.value)} style={input} />)}
            {field(`${id}-scale`, 'Échelle de notation (de 0 à ...)', <input id={`${id}-scale`} className="ep-input" inputMode="numeric" value={scale} onChange={(e) => setScale(e.target.value)} style={input} />)}
            <OnBrandCheckbox label="Ouvrir le vote du public" checked={voting} onChange={(e) => setVoting(e.target.checked)} />
            {voting && field(`${id}-weight`, 'Part du vote public dans le classement (de 0 à 100 %)', <input id={`${id}-weight`} className="ep-input" inputMode="numeric" value={weight} onChange={(e) => setWeight(e.target.value)} style={input} />)}
            {!contest && (
              <>
                {field(`${id}-jury`, 'Ajouter une personne au jury', <input id={`${id}-jury`} className="ep-input" value={jq} onChange={(e) => setJq(e.target.value)} placeholder="Rechercher par nom" style={input} />)}
                <ul aria-label="Résultats de la recherche" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {found.filter((p) => !jurors.some((j) => j.userId === p.userId)).slice(0, 5).map((p) => (
                    <li key={p.userId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 13 }}>
                      <b>{p.name}</b>
                      <button type="button" className="ep-btn-secondary ed-tap" aria-label={`Ajouter ${p.name} au jury`} style={{ fontSize: 12, padding: '6px 10px' }} onClick={() => { setJurors([...jurors, p]); setJq(''); }}>Ajouter</button>
                    </li>
                  ))}
                </ul>
                {jurors.length > 0 && (
                  <div role="group" aria-label="Jury désigné" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {jurors.map((j) => <GenreChip key={j.userId} label={j.name} onRemove={() => setJurors(jurors.filter((x) => x.userId !== j.userId))} />)}
                  </div>
                )}
              </>
            )}
          </fieldset>
        </div>
        <div style={{ ...footerStyle, padding: '12px 15px', flexWrap: 'wrap' }}>
          {error && <span role="alert" style={{ ...errText, margin: 0, flex: '1 1 100%' }}>{error}</span>}
          {created ? (
            <>
              <span role="alert" style={{ ...errText, margin: 0, flex: '1 1 100%' }}>
                Le concours est créé, mais ces personnes n&apos;ont pas pu rejoindre le jury : {created.refused.join(', ')}. Vous pourrez les désigner depuis la page du concours.
              </span>
              <button type="button" onClick={() => finish(created.contest)} className="ep-btn-primary" style={footerBtn}>Continuer</button>
            </>
          ) : (
            <>
              <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>Annuler</button>
              <button type="button" onClick={save} disabled={!ready || pending} aria-busy={pending} className="ep-btn-primary" style={footerBtn}>
                {pending ? 'Enregistrement...' : contest ? 'Enregistrer' : 'Créer le brouillon'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
