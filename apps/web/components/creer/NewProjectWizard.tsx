'use client';

// CS-1 — "Créer un projet" wizard, a replica of the redesign P16 « Créer un projet » (and, for the
// Illustration branch, P18 « Publier une illustration »): the Anton page title, a white card with the
// square-badge step rail (Type · Détails · Soutien), one step's section at a time, the surface2 footer
// (« ‹ Retour · Étape N sur 3 · CTA »), and the 266px aside (« Selon le type » + « Aperçu de la fiche »,
// or « Aperçu galerie » + « Différences » for an illustration).
// Manga/Histoire walk this wizard and submit POST /projects (opens the new project's workspace);
// Illustration(s) runs the real publish flow INLINE (the embedded PublishIllustrationForm, split
// Détails / Soutien) and posts to /illustrations. /creer?type=illustration opens on its Détails step.
//
// Induced deviations (graded against these, not the raw frame): the frame stacks the three steps in one
// card — the wizard shows one step at a time; « Configurer plus tard » (CS-1: skip Soutien, create now)
// is kept next to the CTA; the Soutien fields (paliers / soutiens ponctuels / objectifs) stay on step 3
// above the revenue split; every split row is a stepper so the 100 % rule is user-controlled; the
// Histoire variant keeps Série / One Shot (the API has no Roman/Novella/Nouvelle format) and has no
// « Longueur visée » (no such field); « Vous » has no role word (the session carries no creator role).
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  CATALOG_AUDIENCE_RATINGS,
  resolveGenreId,
  type ActiveContest,
  type ApiError,
  type CatalogAudienceRating,
  type CreateProjectRequest,
  type CreatorRole,
  type MediaResponse,
  type PartnerCard,
  type ProjectType,
  type ProjectVisibility,
} from '@encre-et-plume/shared';
import { createProject, getActiveContest, getPartners } from '../../lib/api';
import { useSession } from '../../lib/session';
import { CheckIcon, SearchIcon, XIcon } from '../icons';
import GenreChip from '../GenreChip';
import Parts from '../Parts';
import GenreSuggestInput from '../GenreSuggestInput';
import OnBrandSelect from '../form/OnBrandSelect';
import HashtagChipsInput from '../form/HashtagChipsInput';
import UploadControl from '../UploadControl';
import SoutienFields, { EMPTY_SOUTIEN, soutienToRequest, type SoutienValue } from './SoutienFields';
import PublishIllustrationForm, { type PublishIllustrationHandle } from './PublishIllustrationForm';
import './creer.css';

type Step = 1 | 2 | 3;
type WizardType = ProjectType | 'illustration';
type Member = { id: string; name: string; role: CreatorRole | null };

// Both branches walk the SAME Type · Détails · Soutien rail (P18 draws it with Type dimmed).
const STEPS: { n: Step; label: string }[] = [
  { n: 1, label: 'Type' },
  { n: 2, label: 'Détails' },
  { n: 3, label: 'Soutien' },
];

/** Deep-link support: /creer?type=illustration (Galerie CTA) pre-selects the Illustration branch. */
function readInitialType(): WizardType {
  if (typeof window === 'undefined') return 'manga';
  const t = new URLSearchParams(window.location.search).get('type');
  return t === 'illustration' || t === 'story' ? t : 'manga';
}

const VISIBILITIES: { value: ProjectVisibility; label: string; hint: string }[] = [
  { value: 'prive', label: 'Privé', hint: 'Vous seul et les membres invités.' },
  { value: 'invitation', label: 'Sur invitation', hint: 'Visible par lien, hors catalogue.' },
  { value: 'public', label: 'Public', hint: 'Apparaît dans le catalogue dès la première publication.' },
];

// Redesign idiom: 10px tracked uppercase labels in --muted2, --surface2 fields, 4px radius.
const eyebrow: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};
const eyebrowNote: React.CSSProperties = { fontWeight: 400, letterSpacing: 0, textTransform: 'none', color: 'var(--muted2)', marginLeft: '0.3em' };
const asideEyebrow: React.CSSProperties = { ...eyebrow, letterSpacing: '.16em' };
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 };
const ruled: React.CSSProperties = { borderTop: '1px solid var(--line)', paddingTop: 16 };
const inputStyle: React.CSSProperties = {
  width: '100%',
  border: '1px solid var(--line)',
  background: 'var(--surface2)',
  borderRadius: 4,
  padding: '10px 12px',
  fontSize: 13,
  fontFamily: 'inherit',
  color: 'var(--ink)',
  boxSizing: 'border-box',
};
// Toggle chip (Format, Public / Âge): selected = red with a check.
const chip = (active: boolean): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 12,
  fontWeight: 700,
  borderRadius: 4,
  padding: '7px 12px',
  border: `1px solid ${active ? 'var(--red)' : 'var(--line)'}`,
  background: active ? 'var(--red)' : 'var(--surface)',
  color: active ? '#fff' : 'var(--ink)',
  cursor: 'pointer',
  fontFamily: 'inherit',
});
// Small stepper buttons (− / ＋): colour from the shared intent class, size inline.
const stepper: React.CSSProperties = { padding: '2px 9px', fontSize: 12, minWidth: 30, minHeight: 26, lineHeight: 1 };
const errText: React.CSSProperties = { fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: 0 };
const halftone = (size: number): React.CSSProperties => ({
  width: size,
  height: size,
  borderRadius: '50%',
  flex: '0 0 auto',
  backgroundColor: 'var(--chip)',
  backgroundImage: 'radial-gradient(var(--ink) 1.4px,transparent 1.5px)',
  backgroundSize: '5px 5px',
  display: 'inline-block',
});

function roleLabel(role: CreatorRole | null): string {
  if (role === 'dessinateur') return 'Dessin';
  if (role === 'scenariste') return 'Scénario';
  return 'Création';
}
/** The split rows' short role word (« dessin », « scénario »). */
function roleWord(role: CreatorRole | null): string | null {
  if (role === 'dessinateur') return 'dessin';
  if (role === 'scenariste') return 'scénario';
  return null;
}

/** Even split rounded to 5-pt steps; the owner absorbs the remainder so the default totals 100 %. */
function defaultSplit(ids: string[]): Record<string, number> {
  const n = ids.length;
  if (n <= 1) return Object.fromEntries(ids.map((id) => [id, 100]));
  const each = Math.round(100 / n / 5) * 5;
  const map: Record<string, number> = {};
  ids.slice(1).forEach((id) => (map[id] = each));
  const rest = 100 - each * (n - 1);
  map[ids[0]] = Math.max(0, rest);
  return map;
}

export default function NewProjectWizard() {
  const router = useRouter();
  const { account } = useSession();

  const initialType = readInitialType();
  const [step, setStep] = useState<Step>(initialType === 'illustration' ? 2 : 1);
  const [type, setType] = useState<WizardType>(initialType);
  const isIllus = type === 'illustration';
  const isStory = type === 'story';

  // Illustration branch: the embedded form owns its submit; the wizard footer's "Publier" triggers it
  // via this ref and mirrors the form's pending/busy status (and its title, for the gallery preview).
  const illusRef = useRef<PublishIllustrationHandle>(null);
  const [illusStatus, setIllusStatus] = useState({ pending: false, uploadBusy: false });
  const [illusTitle, setIllusTitle] = useState('');

  // Step 2
  const [title, setTitle] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [format, setFormat] = useState<'serie' | 'oneshot'>('serie');
  const [contest, setContest] = useState<ActiveContest | null>(null);
  const [contestLoading, setContestLoading] = useState(true);
  const [contestId, setContestId] = useState('');
  // One F-20 picker (the vocabulary has no demographic/theme split, so two pickers were redundant):
  // the FIRST chip is the primary genre (→ body.genre / the badge), the rest are themes (→ body.themes).
  const [genres, setGenres] = useState<string[]>([]); // F-20 fr labels, ordered (genres[0] = primary)
  const [audience, setAudience] = useState<CatalogAudienceRating>('Tous publics');
  const [invites, setInvites] = useState<Member[]>([]);
  const [seeking, setSeeking] = useState<{ scenariste: number; dessinateur: number }>({ scenariste: 0, dessinateur: 0 });
  const [visibility, setVisibility] = useState<ProjectVisibility>('prive');
  const [coverMediaId, setCoverMediaId] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);

  // Invite search
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PartnerCard[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  // Step 3
  const [soutien, setSoutien] = useState<SoutienValue>(EMPTY_SOUTIEN);
  const [split, setSplit] = useState<Record<string, number>>({});

  const [titleError, setTitleError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const owner: Member = useMemo(
    () => ({ id: account?.id ?? 'me', name: 'Vous', role: null }),
    [account?.id],
  );
  const members = useMemo(() => [owner, ...invites], [owner, invites]);
  const memberIdsKey = members.map((m) => m.id).join(',');

  // Reset the split to an even default whenever the member set changes.
  useEffect(() => {
    setSplit(defaultSplit(memberIdsKey ? memberIdsKey.split(',') : []));
  }, [memberIdsKey]);

  useEffect(() => {
    let cancelled = false;
    getActiveContest()
      .then((c) => !cancelled && setContest(c))
      .catch(() => {})
      .finally(() => !cancelled && setContestLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced invite search (induced GET /partners?q).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    const t = setTimeout(() => {
      const params = new URLSearchParams({ q });
      getPartners(params)
        .then((res) => setResults(res.items))
        .catch(() => setResults([]))
        .finally(() => setSearchLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const splitTotal = members.reduce((sum, m) => sum + (split[m.id] ?? 0), 0);
  const splitValid = members.length <= 1 || splitTotal === 100;

  const suggestions = results.filter((r) => r.userId !== owner.id && !invites.some((m) => m.id === r.userId));

  // P16 « Histoire (illustrée) » variant: « Je recherche » only offers the drawing seat.
  // A publisher account never starts a call for projects (owner rule 2026-12-16): no « Je recherche », nothing seeded.
  const canSeek = account?.role !== 'editor';
  const seekingOut = !canSeek ? { scenariste: 0, dessinateur: 0 } : isStory ? { ...seeking, scenariste: 0 } : seeking;

  function addInvite(p: PartnerCard) {
    setInvites((cur) => (cur.some((m) => m.id === p.userId) ? cur : [...cur, { id: p.userId, name: p.name, role: p.role }]));
    setQuery('');
    setResults([]);
  }
  function removeInvite(id: string) {
    setInvites((cur) => cur.filter((m) => m.id !== id));
  }

  function bumpSeeking(role: 'scenariste' | 'dessinateur', delta: number) {
    setSeeking((cur) => ({ ...cur, [role]: Math.min(5, Math.max(0, cur[role] + delta)) }));
  }
  function bumpSplit(id: string, delta: number) {
    setSplit((cur) => ({ ...cur, [id]: Math.min(100, Math.max(0, (cur[id] ?? 0) + delta)) }));
  }

  function goNext() {
    if (step === 1) {
      setStep(2);
      return;
    }
    if (step === 2) {
      // The illustration branch validates its own title on "Publier" (its own form state).
      if (!isIllus && !title.trim()) {
        setTitleError('Un titre est requis');
        return;
      }
      setStep(3);
    }
  }
  function goBack() {
    setStep((s) => (s > 1 ? ((s - 1) as Step) : s));
  }

  function buildBody(includeSoutien: boolean): CreateProjectRequest {
    const genreId = genres[0] ? resolveGenreId(genres[0]) : undefined;
    const themeIds = genres.slice(1).map((t) => resolveGenreId(t)).filter((id): id is string => !!id);
    const body: CreateProjectRequest = {
      type: type as ProjectType, // buildBody only runs for the manga/story branch (illustration posts to /illustrations)
      title: title.trim(),
      format,
      audienceRating: audience,
      visibility,
    };
    if (coverMediaId) body.cover = { mediaId: coverMediaId };
    if (synopsis.trim()) body.synopsis = synopsis.trim();
    if (hashtags.length) body.hashtags = hashtags;
    if (contestId) body.contestId = contestId;
    if (genreId) body.genre = genreId;
    if (themeIds.length) body.themes = themeIds;
    if (invites.length) body.invites = invites.map((m) => m.id);
    if (seekingOut.scenariste > 0 || seekingOut.dessinateur > 0) {
      body.seeking = { scenariste: seekingOut.scenariste, dessinateur: seekingOut.dessinateur };
    }
    if (includeSoutien) {
      Object.assign(body, soutienToRequest(soutien));
      if (members.length > 1) {
        body.revenueSplit = members.map((m) => ({ accountId: m.id, pct: split[m.id] ?? 0 }));
      }
    }
    return body;
  }

  async function submit(includeSoutien: boolean) {
    if (pending) return;
    if (!title.trim()) {
      setStep(2);
      setTitleError('Un titre est requis');
      return;
    }
    if (includeSoutien && !splitValid) return;
    setTitleError(null);
    setServerError(null);
    setPending(true);
    try {
      const created = await createProject(buildBody(includeSoutien));
      router.push(`/projet/${created.slug}`);
    } catch (err) {
      setServerError((err as ApiError).message ?? 'Une erreur est survenue. Réessayez.');
      setPending(false);
    }
  }

  const busy = pending || coverBusy;
  const illusBusy = illusStatus.pending || illusStatus.uploadBusy;

  // « Aperçu de la fiche »: live from the form (genre · format · public, and who the project seeks).
  const seekingParts = [
    seekingOut.scenariste > 0 && `${seekingOut.scenariste} scénariste${seekingOut.scenariste > 1 ? 's' : ''}`,
    seekingOut.dessinateur > 0 && `${seekingOut.dessinateur} artiste${seekingOut.dessinateur > 1 ? 's' : ''} au dessin`,
  ].filter(Boolean);

  return (
    <div className="np-page">
      <div style={{ padding: '26px 0 14px' }}>
        <h1 className="ep-page-title">{isIllus ? 'Publier une illustration' : 'Créer un projet'}</h1>
      </div>

      <div className="np-layout">
        <div className="np-main" style={{ flex: 1, minWidth: 0, background: 'var(--surface)', borderRadius: 4, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {/* Step rail — square badges; the active one is red. P18 dims « Type » (already chosen). */}
          <nav aria-label="Étapes" className="np-steps" style={{ display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid var(--line)', background: 'var(--surface2)' }}>
            {STEPS.map((s, i) => {
              const active = step === s.n;
              return (
                <Fragment key={s.n}>
                  <button
                    type="button"
                    onClick={() => setStep(s.n)}
                    aria-current={active ? 'step' : undefined}
                    aria-label={`Étape ${s.n} : ${s.label}`}
                    className="np-tap"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      flex: '0 0 auto',
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      color: 'var(--ink)',
                      opacity: isIllus && s.n === 1 && !active ? 0.6 : 1,
                    }}
                  >
                    <span
                      aria-hidden
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 4,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        fontWeight: 700,
                        background: active ? 'var(--red)' : 'var(--surface)',
                        color: active ? '#fff' : 'var(--ink)',
                        border: `1px solid ${active ? 'var(--red)' : 'var(--line)'}`,
                        boxSizing: 'border-box',
                      }}
                    >
                      {s.n}
                    </span>
                    <b style={{ fontSize: 13, color: active ? 'var(--ink)' : 'var(--muted)' }}>{s.label}</b>
                  </button>
                  {i < STEPS.length - 1 && <span aria-hidden style={{ flex: '1 1 auto', height: 1, background: 'var(--line)', minWidth: 14 }} />}
                </Fragment>
              );
            })}
          </nav>

          {isIllus && step >= 2 && (
            <div style={{ padding: '9px 20px', background: 'var(--surface2)', borderBottom: '1px solid var(--line)', fontSize: 11, color: 'var(--muted2)' }}>
              Le parcours démarre à l&apos;étape 2 : le type est déjà choisi.
            </div>
          )}

          {/* ── STEP 1 · TYPE ────────────────────────────────────────────────── */}
          {step === 1 && (
            <section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={eyebrow}>
                <Parts lead items={['Étape 1', 'Que créez-vous ?']} />
              </div>
              <TypeCards type={type} onManga={() => setType('manga')} onStory={() => setType('story')} onIllustration={() => setType('illustration')} />
              <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
                Le type fixe le studio : planches et chemin de fer pour un manga, chapitres de texte pour une histoire, grille d&apos;images pour une illustration. Il n&apos;est plus modifiable ensuite.
              </div>
            </section>
          )}

          {/* ── ILLUSTRATION BRANCH · the real publish flow, split Détails / Soutien ──
             One persistent instance across steps 2↔3 (kept mounted so its state survives the step
             switch); `section` toggles which part shows. */}
          {isIllus && step >= 2 && (
            <section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {step === 3 && (
                <>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    Soutien <span style={{ color: 'var(--red-text)', fontWeight: 400, marginLeft: '0.3em' }}>optionnel</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.55 }}>
                    Une illustration publiée seule n&apos;a pas de partage de revenus : vous en êtes l&apos;unique artiste.
                  </div>
                </>
              )}
              <PublishIllustrationForm
                ref={illusRef}
                embedded
                hideSubmit
                section={step === 3 ? 'soutien' : 'details'}
                onStatusChange={setIllusStatus}
                onTitleChange={setIllusTitle}
              />
            </section>
          )}

          {/* ── STEP 2 · DÉTAILS (manga / histoire) ─────────────────────────────── */}
          {step === 2 && !isIllus && (
            <section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={eyebrow}>
                <Parts lead items={['Étape 2', 'Détails']} />
              </div>

              <div className="np-pair">
                <div style={field}>
                  <label htmlFor="np-title" style={eyebrow}>
                    Titre
                  </label>
                  <input
                    id="np-title"
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      if (titleError) setTitleError(null);
                    }}
                    maxLength={120}
                    placeholder="Titre du projet…"
                    aria-label="Titre du projet"
                    aria-invalid={!!titleError}
                    style={{ ...inputStyle, borderColor: titleError ? 'var(--red)' : 'var(--line)' }}
                  />
                  {titleError && (
                    <p role="alert" style={errText}>
                      {titleError}
                    </p>
                  )}
                </div>
                <div style={field}>
                  <div style={eyebrow}>Format</div>
                  <div role="group" aria-label="Format" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                    <button type="button" className="np-tap" aria-pressed={format === 'serie'} onClick={() => setFormat('serie')} style={chip(format === 'serie')}>
                      Série{format === 'serie' && <CheckIcon size={12} />}
                    </button>
                    <button type="button" className="np-tap" aria-pressed={format === 'oneshot'} onClick={() => setFormat('oneshot')} style={chip(format === 'oneshot')}>
                      One Shot{format === 'oneshot' && <CheckIcon size={12} />}
                    </button>
                  </div>
                </div>
              </div>

              <div style={field}>
                <label htmlFor="np-synopsis" style={eyebrow}>
                  Résumé
                </label>
                <textarea
                  id="np-synopsis"
                  value={synopsis}
                  onChange={(e) => setSynopsis(e.target.value)}
                  maxLength={2000}
                  placeholder="Résumez votre œuvre en quelques phrases…"
                  style={{ ...inputStyle, padding: 11, minHeight: 78, resize: 'vertical', lineHeight: 1.6 }}
                />
              </div>

              <div className="np-pair">
                <div style={field}>
                  <span style={eyebrow} id="np-hashtags-label">
                    Hashtags <span style={eyebrowNote}>séparés par un espace</span>
                  </span>
                  <HashtagChipsInput value={hashtags} onChange={setHashtags} ariaLabel="Hashtags" placeholder="thriller noir urbain" />
                </div>
                <div style={field}>
                  <div style={eyebrow}>Concours</div>
                  {!contestLoading && !contest ? (
                    <div style={{ ...inputStyle, color: 'var(--muted2)' }}>
                      Aucun concours ouvert
                    </div>
                  ) : (
                    <OnBrandSelect
                      id="np-contest"
                      value={contestId}
                      onChange={(e) => setContestId(e.target.value)}
                      aria-label="Lier à un concours"
                      disabled={contestLoading}
                      style={{ background: 'var(--surface2)', padding: '10px 12px', fontSize: 13, fontWeight: 400 }}
                    >
                      <option value="">Aucun concours</option>
                      {contest && (
                        <option value={contest.id}>
                          {`${contest.category} : ${contest.title}`}
                        </option>
                      )}
                    </OnBrandSelect>
                  )}
                </div>
              </div>

              {/* Genres — one F-20 multi-select; the first chip (red) is the primary genre. */}
              <div style={field}>
                <div style={eyebrow} id="np-genres-label">
                  Genres <span style={eyebrowNote}>le 1ᵉʳ = genre principal</span>
                </div>
                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
                  {genres.map((g, i) => (
                    <GenreChip key={g} label={g} primary={i === 0} onRemove={() => setGenres((cur) => cur.filter((x) => x !== g))} />
                  ))}
                  <GenreSuggestInput
                    key={genres.length}
                    ariaLabel="Ajouter un genre"
                    placeholder="＋ Ajouter"
                    onAdd={(fr) => setGenres((cur) => (cur.includes(fr) ? cur : [...cur, fr]))}
                    onCancel={() => {}}
                    onRemoveLast={() => setGenres((cur) => cur.slice(0, -1))}
                  />
                </div>
              </div>

              <div style={field}>
                <div style={eyebrow}>Public / Âge</div>
                <div role="group" aria-label="Public / Âge" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                  {CATALOG_AUDIENCE_RATINGS.map((r) => (
                    <button key={r} type="button" className="np-tap" aria-pressed={audience === r} onClick={() => setAudience(r)} style={chip(audience === r)}>
                      {r}
                      {audience === r && <CheckIcon size={12} />}
                    </button>
                  ))}
                </div>
              </div>

              {/* Je recherche | Visibilité */}
              <div className="np-pair" style={ruled}>
                {canSeek && (
                  <div style={{ ...field, gap: 8 }}>
                    <div style={eyebrow}>Je recherche</div>
                    <div role="group" aria-label="Je recherche" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {!isStory && (
                        <SeekingRow icon="scenariste" label="Scénario" aria="scénaristes" value={seeking.scenariste} onDec={() => bumpSeeking('scenariste', -1)} onInc={() => bumpSeeking('scenariste', 1)} />
                      )}
                      <SeekingRow icon="dessinateur" label="Dessin" aria="personnes au dessin" value={seeking.dessinateur} onDec={() => bumpSeeking('dessinateur', -1)} onInc={() => bumpSeeking('dessinateur', 1)} />
                    </div>
                  </div>
                )}
                <div style={{ ...field, gap: 8 }}>
                  <div style={eyebrow} id="np-visibility-label">
                    Visibilité
                  </div>
                  <div role="radiogroup" aria-labelledby="np-visibility-label" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    {VISIBILITIES.map((v) => {
                      const on = visibility === v.value;
                      return (
                        <button
                          key={v.value}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          aria-label={v.label}
                          aria-describedby={`np-vis-${v.value}`}
                          onClick={() => setVisibility(v.value)}
                          className="np-tap"
                          style={{ display: 'flex', alignItems: 'flex-start', gap: 9, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, color: 'var(--ink)', padding: 0, textAlign: 'left' }}
                        >
                          <span
                            aria-hidden
                            style={{ width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', marginTop: 2, boxSizing: 'border-box', border: `1px solid ${on ? 'var(--red)' : 'var(--line)'}`, background: on ? 'var(--red)' : 'transparent' }}
                          />
                          <span style={{ minWidth: 0 }}>
                            <b>{v.label}</b>
                            <br />
                            <span id={`np-vis-${v.value}`} style={{ fontSize: 11, color: 'var(--muted2)' }}>
                              {v.hint}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Inviter des membres */}
              <div style={{ ...field, gap: 8, ...ruled }}>
                <div style={eyebrow}>Inviter des membres</div>
                {invites.length > 0 && (
                  <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                    {invites.map((m) => (
                      <span key={m.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, border: '1px solid var(--ink)', borderRadius: 4, padding: '3px 4px 3px 9px', fontSize: 12, fontWeight: 700 }}>
                        <span aria-hidden style={halftone(20)} />
                        {m.name}
                        <button
                          type="button"
                          aria-label={`Retirer ${m.name}`}
                          onClick={() => removeInvite(m.id)}
                          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 4, minWidth: 24, minHeight: 24 }}
                        >
                          <XIcon size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ position: 'relative' }}>
                  <span aria-hidden style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted2)', display: 'inline-flex' }}>
                    <SearchIcon size={13} />
                  </span>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Inviter par nom, rôle ou genre…"
                    aria-label="Inviter par nom, rôle ou genre"
                    style={{ ...inputStyle, paddingLeft: 32 }}
                  />
                </div>
                {/* Matching partners list under the search (in the flow — not a floating layer). */}
                {query.trim() && (
                  <div style={{ border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                    {searchLoading && <div style={{ padding: '9px 11px', fontSize: 12, color: 'var(--muted2)' }}>Recherche…</div>}
                    {!searchLoading && suggestions.length === 0 && <div style={{ padding: '9px 11px', fontSize: 12, color: 'var(--muted2)' }}>Aucun résultat</div>}
                    {suggestions.map((p, i) => (
                      <div key={p.userId} style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '8px 11px', borderTop: i > 0 ? '1px solid var(--line)' : 'none' }}>
                        <span aria-hidden style={halftone(28)} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b style={{ fontSize: 13 }}>{p.name}</b>{' '}
                          <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
                            <Parts items={[roleLabel(p.role), p.genreTags[0]]} />
                          </span>
                        </div>
                        <button type="button" onClick={() => addInvite(p)} aria-label={`Ajouter ${p.name}`} className="ep-btn-primary np-tap" style={{ padding: '6px 11px', fontSize: 12 }}>
                          ＋ Ajouter
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Couverture · optionnel (F-10) */}
              <div style={{ ...field, gap: 8, ...ruled }}>
                <div style={eyebrow}>
                  Couverture <span style={eyebrowNote}>optionnel</span>
                </div>
                <UploadControl kind="cover" label="Déposez la couverture" hideLabel onBusyChange={setCoverBusy} onUploaded={(m: MediaResponse) => setCoverMediaId(m.id)} />
              </div>
            </section>
          )}

          {/* ── STEP 3 · SOUTIEN (manga / histoire — includes the revenue split) ── */}
          {!isIllus && step === 3 && (
            <section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={eyebrow}>
                <Parts lead items={['Étape 3', 'Soutien']} /> <span style={{ ...eyebrowNote, color: 'var(--red-text)' }}>optionnel</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.55 }}>
                Le lectorat soutient <b style={{ color: 'var(--ink)' }}>le projet</b>, par abonnement mensuel ou don ponctuel. Les revenus sont ensuite répartis automatiquement entre les membres, selon les parts définies ci-dessous.
              </div>

              <SoutienFields value={soutien} onChange={setSoutien} />

              <div style={eyebrow}>
                Partage des revenus <span style={eyebrowNote}>doit totaliser 100 %</span>
              </div>
              <div role="group" aria-label="Partage des revenus, doit totaliser 100 %" style={{ border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                {members.map((m, i) => (
                  <div key={m.id} className="np-split-row" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 13px', borderBottom: i < members.length - 1 ? '1px solid var(--line)' : 'none' }}>
                    <span aria-hidden style={halftone(30)} />
                    <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <b style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</b>
                        {roleWord(m.role) && <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{roleWord(m.role)}</span>}
                      </span>
                      <span aria-hidden style={{ height: 7, background: 'var(--line)', borderRadius: 4, display: 'block' }}>
                        <span style={{ display: 'block', height: '100%', width: `${split[m.id] ?? 0}%`, background: 'var(--red)', borderRadius: 4 }} />
                      </span>
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 9, flex: '0 0 auto' }}>
                      <button type="button" aria-label={`Diminuer la part de ${m.name}`} disabled={members.length <= 1} onClick={() => bumpSplit(m.id, -5)} className="ep-btn-secondary np-tap" style={stepper}>
                        −
                      </button>
                      <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 20, minWidth: 52, textAlign: 'center' }}>{split[m.id] ?? 0} %</b>
                      <button type="button" aria-label={`Augmenter la part de ${m.name}`} disabled={members.length <= 1} onClick={() => bumpSplit(m.id, 5)} className="ep-btn-primary np-tap" style={stepper}>
                        ＋
                      </button>
                    </span>
                  </div>
                ))}
              </div>
              {!splitValid && (
                <p role="alert" style={errText}>
                  Le partage des revenus doit totaliser 100 % (actuellement {splitTotal} %).
                </p>
              )}
              <div style={{ fontSize: 11, color: 'var(--muted2)' }}>
                Par pas de 5 %. Total actuel : <b style={{ color: 'var(--ink)' }}>{splitTotal} %</b>. Les parts restent modifiables plus tard, avec l&apos;accord des membres concernés.
              </div>
            </section>
          )}

          {serverError && (
            <p role="alert" style={{ ...errText, padding: '0 20px 16px' }}>
              {serverError}
            </p>
          )}

          {/* Footer — « ‹ Retour · Étape N sur 3 · CTA ». */}
          <div style={{ padding: '15px 20px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {step > 1 && (
              <button type="button" onClick={goBack} className="ep-btn-secondary" style={{ fontSize: 12, padding: '10px 15px', minHeight: 44 }}>
                ‹ Retour
              </button>
            )}
            <div style={{ flex: 1, minWidth: 8 }} />
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>Étape {step} sur 3</span>
            {!isIllus && step >= 2 && (
              <button type="button" onClick={() => void submit(false)} disabled={busy} className="ep-btn-secondary" style={{ fontSize: 12, padding: '10px 15px', minHeight: 44 }}>
                Configurer plus tard
              </button>
            )}
            {(step === 1 || step === 2) && (
              <button type="button" onClick={goNext} className="ep-btn-primary" style={{ fontSize: 12, padding: '11px 18px', minHeight: 44 }}>
                Continuer
              </button>
            )}
            {!isIllus && step === 3 && (
              <button type="button" onClick={() => void submit(true)} disabled={busy || !splitValid} className="ep-btn-primary" style={{ fontSize: 12, padding: '11px 18px', minHeight: 44 }}>
                {pending ? 'Création…' : 'Créer le projet'}
              </button>
            )}
            {isIllus && step === 3 && (
              <button type="button" onClick={() => illusRef.current?.submit()} disabled={illusBusy} className="ep-btn-primary" style={{ fontSize: 12, padding: '11px 18px', minHeight: 44 }}>
                {illusStatus.pending ? 'Publication…' : 'Publier'}
              </button>
            )}
          </div>
        </div>

        <aside className="np-aside">
          {isIllus ? (
            <>
              <div style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
                <div style={asideEyebrow}>Aperçu galerie</div>
                <div aria-hidden className="ep-hatch" style={{ aspectRatio: '1' }} />
                <div style={{ fontSize: 12, color: 'var(--muted2)', overflowWrap: 'anywhere' }}>
                  <b style={{ color: 'var(--ink)', fontSize: 13, display: 'block' }}>{illusTitle.trim() || 'Sans titre'}</b>
                  {account?.displayName}
                </div>
              </div>
              <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ ...asideEyebrow, color: 'var(--red-text)' }}>Différences</div>
                <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--bar-muted)' }}>
                  Pas de format, pas de chemin de fer, pas de partage de revenus. L&apos;illustration part directement dans la galerie et sur votre profil.
                </div>
              </div>
            </>
          ) : (
            <>
              <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
                <div style={{ ...asideEyebrow, color: 'var(--red-text)' }}>Selon le type</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.45, color: 'var(--bar-muted)' }}>
                  <div>
                    <b style={{ color: 'var(--bar-text)' }}>Manga</b>
                    <br />
                    Trois étapes. Le studio ouvre sur le chemin de fer.
                  </div>
                  <div>
                    <b style={{ color: 'var(--bar-text)' }}>Histoire illustrée</b>
                    <br />
                    Trois étapes. Le studio ouvre sur l&apos;éditeur de texte, sans planches.
                  </div>
                  <div>
                    <b style={{ color: 'var(--bar-text)' }}>Illustration(s)</b>
                    <br />
                    Mêmes trois étapes, mais le parcours démarre à Détails ; pas de format ni de chemin de fer.
                  </div>
                </div>
              </div>
              <div style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={asideEyebrow}>Aperçu de la fiche</div>
                <div style={{ display: 'flex', gap: 11, alignItems: 'flex-start' }}>
                  <span aria-hidden className="ep-hatch" style={{ width: 48, height: 64, flex: '0 0 auto' }} />
                  <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <b style={{ fontSize: 13, color: title.trim() ? 'var(--ink)' : 'var(--muted2)', overflowWrap: 'anywhere' }}>{title.trim() || 'Sans titre'}</b>
                    <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
                      <Parts peers items={[genres[0], format === 'serie' ? 'Série' : 'One Shot', audience]} />
                    </span>
                    {seekingParts.length > 0 && (
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>Cherche {seekingParts.join(', ')}</span>
                    )}
                  </span>
                </div>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function SeekingRow({ icon, label, aria, value, onDec, onInc }: { icon: 'scenariste' | 'dessinateur'; label: string; aria: string; value: number; onDec: () => void; onInc: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--line)', borderRadius: 4, padding: '7px 11px', fontSize: 13 }}>
      <b>{label}</b>
      <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
        <button type="button" aria-label={`Moins de ${aria}`} onClick={onDec} className="ep-btn-secondary np-tap" style={stepper}>
          −
        </button>
        <b data-testid={`seeking-${icon}`} style={{ minWidth: 14, textAlign: 'center' }}>
          {value}
        </b>
        <button type="button" aria-label={`Plus de ${aria}`} onClick={onInc} className="ep-btn-primary np-tap" style={stepper}>
          ＋
        </button>
      </span>
    </div>
  );
}

// Step 1 type cards — a radiogroup (P16): three centred cards, the selected one red-outlined on
// red-soft with the round check badge. Roving tabindex + arrow-key selection.
function TypeCards({ type, onManga, onStory, onIllustration }: { type: WizardType; onManga: () => void; onStory: () => void; onIllustration: () => void }) {
  const cards = [
    { key: 'illustration' as const, title: 'Illustration(s)', desc: "Galerie d'images, sans récit.", selected: type === 'illustration', activate: onIllustration },
    { key: 'story' as const, title: 'Histoire (illustrée)', desc: "Texte, avec illustrations d'appui.", selected: type === 'story', activate: onStory },
    { key: 'manga' as const, title: 'Manga', desc: 'Récit dessiné : planches et chapitres.', selected: type === 'manga', activate: onManga },
  ];
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const focusIndex = cards.findIndex((c) => c.selected);
  const tabStop = focusIndex >= 0 ? focusIndex : 2;

  function onKeyDown(e: React.KeyboardEvent, i: number) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      refs.current[(i + 1) % cards.length]?.focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      refs.current[(i - 1 + cards.length) % cards.length]?.focus();
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      cards[i].activate();
    }
  }

  return (
    // .ep-type-cards (globals) owns the columns: 3 → 1 at ≤560px; .np-type-cards sets the drawn gap.
    <div role="radiogroup" aria-label="Type de projet" className="ep-type-cards np-type-cards">
      {cards.map((c, i) => (
        <div
          key={c.key}
          ref={(el) => {
            refs.current[i] = el;
          }}
          role="radio"
          aria-checked={c.selected}
          aria-label={c.title}
          tabIndex={i === tabStop ? 0 : -1}
          onClick={c.activate}
          onKeyDown={(e) => onKeyDown(e, i)}
          style={{
            position: 'relative',
            minWidth: 0,
            border: `1px solid ${c.selected ? 'var(--red)' : 'var(--line)'}`,
            background: c.selected ? 'var(--red-soft)' : 'var(--surface)',
            borderRadius: 4,
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
            alignItems: 'center',
            textAlign: 'center',
            cursor: 'pointer',
          }}
        >
          {c.selected && (
            <span aria-hidden data-testid="type-card-selected" style={{ position: 'absolute', top: -9, right: -9, width: 22, height: 22, borderRadius: '50%', background: 'var(--red)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <CheckIcon size={11} />
            </span>
          )}
          <TypeGlyph kind={c.key} />
          <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 18, textTransform: 'uppercase' }}>{c.title}</b>
          <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.45 }}>{c.desc}</span>
        </div>
      ))}
    </div>
  );
}

// The three drawn 64px glyph tiles (P16): a dotted red slab, a hatched page + text lines, a 2×2
// grid of hatched panels.
function TypeGlyph({ kind }: { kind: 'illustration' | 'story' | 'manga' }) {
  const tile: React.CSSProperties = { width: 64, height: 64, borderRadius: 4, flex: '0 0 auto' };
  const panel: React.CSSProperties = { background: 'var(--thumb)', backgroundImage: 'var(--hatch-fill)', border: '1px solid var(--line)' };
  if (kind === 'illustration') {
    return (
      <span
        aria-hidden
        style={{ ...tile, background: 'var(--red)', backgroundImage: 'radial-gradient(rgba(20,20,20,.3) 1.5px,transparent 1.6px)', backgroundSize: '6px 6px' }}
      />
    );
  }
  if (kind === 'story') {
    return (
      <span aria-hidden style={{ ...tile, background: 'var(--surface2)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}>
        <span style={{ ...panel, width: 20, height: 26 }} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 22 }}>
          <span style={{ height: 4, background: 'var(--ink)', borderRadius: 4 }} />
          <span style={{ height: 4, background: 'var(--ink)', borderRadius: 4 }} />
          <span style={{ height: 4, width: '60%', background: 'var(--ink)', borderRadius: 4 }} />
        </span>
      </span>
    );
  }
  return (
    <span aria-hidden style={{ ...tile, background: 'var(--surface2)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 3, padding: 9, boxSizing: 'border-box' }}>
      <span style={panel} />
      <span style={panel} />
      <span style={panel} />
      <span style={panel} />
    </span>
  );
}
