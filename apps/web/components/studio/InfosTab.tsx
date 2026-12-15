'use client';

// Studio · Infos tab — 5C « La fiche publique » by default, 5E « La fiche du chapitre » with
// `?view=chapitre` (ChapterSheet). Redesign « Studio - Directions » section 5c. Every field autosaves
// (debounced PATCH /projects/:slug); « Enregistrer » flushes now. Genre / Public / Langue live on the
// Work and are written through by the API.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  CATALOG_AUDIENCE_RATINGS,
  CATALOG_LANGUAGES,
  CONTENT_WARNINGS,
  GENRES,
  PROJECT_RHYTHMS,
  PROJECT_SYNOPSIS_MAX,
  chapterChipLabel,
  resolveGenreId,
  type ProjectVisibility,
  type ProjectWorkspaceResponse,
  type UpdateProjectInfoRequest,
  type WorkspaceChapter,
} from '@encre-et-plume/shared';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import { updateProjectInfo } from '../../lib/api';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import ChapterSheet from './ChapterSheet';
import DeleteProject from './DeleteProject';
import ReviewsSection from '../oeuvre/ReviewsSection';
import { useSession } from '../../lib/session';
import {
  CHAPTER_RESUME_MIN,
  CoverColumn,
  Field,
  KeyValues,
  SaveStatus,
  TagEditor,
  asideCard,
  asideHead,
  audienceLabel,
  darkCard,
  darkMuted,
  fieldBox,
  hintText,
  BackToPlanches,
  infosHref,
  selectStyle,
  useAutosave,
} from './infos-kit';

export default function InfosTab() {
  const view = useSearchParams().get('view');
  const { chapter } = useStudioProject();
  if (view !== 'chapitre') return <WorkSheet />;
  if (!chapter) {
    return (
      <div className="ep-infos" role="status" style={{ color: 'var(--muted)', fontSize: 13 }}>
        Aucun chapitre pour le moment.
      </div>
    );
  }
  // Keyed: switching chapter remounts the sheet, whose unmount flush saves the previous chapter's edits.
  return <ChapterSheet key={chapter.id} chapter={chapter} />;
}

const VISIBILITIES: [ProjectVisibility, string][] = [
  ['public', 'Publié'],
  ['invitation', 'Sur invitation'],
  ['prive', 'Privé'],
];

/** The redesign's credit labels for the two creator roles. */
const CREDIT_LABEL: Record<string, string> = { scenariste: 'scénario', dessinateur: 'dessin' };

/** « À compléter avant publication » — derived from the current chapter and the work, never stored. */
function toComplete(ws: ProjectWorkspaceResponse, chapter: WorkspaceChapter | null): { text: string; blocking: boolean }[] {
  const out: { text: string; blocking: boolean }[] = [];
  if (!ws.cover) out.push({ text: 'Couverture de l’œuvre manquante', blocking: true });
  if (!ws.synopsis.trim()) out.push({ text: 'Résumé de l’œuvre vide', blocking: true });
  if (chapter) {
    const ch = chapterChipLabel(chapter);
    const resume = (chapter.resume ?? '').trim();
    if (!chapter.coverImage) out.push({ text: `Couverture du ${ch} manquante`, blocking: true });
    if (!resume) out.push({ text: `Résumé du ${ch} vide`, blocking: true });
    else if (resume.length < CHAPTER_RESUME_MIN) out.push({ text: `Résumé du ${ch} trop court`, blocking: true });
    if ((chapter.warnings ?? []).length === 0) out.push({ text: `Aucun avertissement pour le ${ch}`, blocking: false });
  }
  return out;
}

function WorkSheet() {
  const aside = usePanelSize('infos-aside', 274, 200, 460); // the right column, resizable from 1100px
  const { slug, workspace: ws, setWorkspace, chapter } = useStudioProject();
  const { account } = useSession();
  const readOnly = !ws.viewer.canWrite;
  const wsRef = useRef(ws);
  useEffect(() => {
    wsRef.current = ws;
  });

  const [title, setTitle] = useState(ws.title);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [altTitle, setAltTitle] = useState(ws.altTitle ?? '');
  const [genre, setGenre] = useState(ws.genre ?? '');
  const [audience, setAudience] = useState(ws.audienceRating ?? CATALOG_AUDIENCE_RATINGS[0]);
  const [rhythm, setRhythm] = useState(ws.rhythm ?? '');
  const [language, setLanguage] = useState(ws.language ?? CATALOG_LANGUAGES[0]);
  const [complete, setComplete] = useState(ws.complete ?? false);
  const [synopsis, setSynopsis] = useState(ws.synopsis);
  const [tags, setTags] = useState(ws.hashtags);
  const [warnings, setWarnings] = useState<string[]>(ws.warnings ?? []);

  const { state, error, schedule, flush, saveNow } = useAutosave<UpdateProjectInfoRequest>(async (delta) => {
    const res = await updateProjectInfo(slug, delta);
    setWorkspace({ ...wsRef.current, ...res }); // the bar's title and the other tabs follow
  });

  const genreId = resolveGenreId(genre) ?? '';
  const published = ws.chapters.filter((c) => c.status === 'published').map((c) => c.number);
  const lastOnline = published.length ? Math.max(...published) : null;
  // CS-14: no completion axis for illustrations; a one-shot that is online is always Terminé.
  const hasStatut = ws.format !== 'Illustration(s)';
  // Same rule as the server (Work.publishedAt is set when a chapter is published OR scheduled).
  const oneShotOnline = ws.format === 'One-shot' && ws.chapters.some((c) => c.status === 'published' || c.status === 'scheduled');
  // Failed save: revert to the value the server holds (ws only changes on success).
  useEffect(() => {
    if (state === 'error') setComplete(ws.complete ?? false);
  }, [state, ws.complete]);
  const todo = toComplete(ws, chapter);
  const nf = new Intl.NumberFormat('fr-FR');

  return (
    <div className="ep-infos">
      <div className="ep-infos-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <BackToPlanches slug={slug} chapterNumber={chapter?.number ?? null} novel={!!ws.novel} />
          <div className="ep-eyebrow" style={{ overflowWrap: 'anywhere' }}>
            <Parts lead items={['Infos', ws.title]} />
          </div>
          <h1 className="ep-infos-title">La fiche publique</h1>
        </div>
        <div className="ep-infos-actions">
          <SaveStatus state={state} error={error} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}>
            {chapter && (
              // Owner 2026-12-13: the way across to the chapter's fiche (the mirror of its « ‹ Fiche de l'œuvre »).
              <Link href={infosHref(slug, 'chapitre', chapter.number)} className="ep-btn-secondary ep-infos-tap" style={{ fontSize: 12, padding: '9px 14px', textDecoration: 'none' }}>
                Fiche du chapitre {chapter.number} ›
              </Link>
            )}
            <Link href={`/oeuvre/${ws.workSlug}`} className="ep-btn-secondary ep-infos-tap" style={{ fontSize: 12, padding: '9px 14px', textDecoration: 'none' }}>
              Aperçu public
            </Link>
            {!readOnly && (
              <button type="button" className="ep-btn-dark ep-infos-tap" onClick={() => void flush()} style={{ fontSize: 12, padding: '9px 15px' }}>
                Enregistrer
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="ep-infos-body">
        <div className="ep-infos-main">
          <div className="ep-infos-top">
            <CoverColumn
              url={ws.cover}
              width={132}
              alt="Couverture de l'œuvre"
              buttonLabel="Changer"
              hint={<Parts items={['Couverture', '1400 × 1900']} />}
              readOnly={readOnly}
              onUploaded={(mediaId) => saveNow({ cover: { mediaId } })}
            />
            <div className="ep-infos-grid">
              <Field label="Titre" htmlFor="infos-titre">
                <input
                  id="infos-titre"
                  value={title}
                  maxLength={120}
                  readOnly={readOnly}
                  aria-invalid={titleError ? true : undefined}
                  onChange={(e) => {
                    const v = e.target.value;
                    setTitle(v);
                    if (!v.trim()) return setTitleError('Un titre est requis');
                    setTitleError(null);
                    schedule({ title: v.trim() });
                  }}
                  className="ep-input"
                  style={fieldBox}
                />
                {titleError && (
                  <div role="alert" className="ep-error" style={{ marginTop: 0 }}>
                    {titleError}
                  </div>
                )}
              </Field>
              <Field label="Titre alternatif" htmlFor="infos-alt">
                <input
                  id="infos-alt"
                  value={altTitle}
                  maxLength={120}
                  placeholder="optionnel"
                  readOnly={readOnly}
                  onChange={(e) => {
                    setAltTitle(e.target.value);
                    schedule({ altTitle: e.target.value.trim() || null });
                  }}
                  className="ep-input"
                  style={fieldBox}
                />
              </Field>
              <Field label="Genre">
                <OnBrandSelect
                  aria-label="Genre"
                  searchable
                  searchPlaceholder="Chercher un genre"
                  value={genreId}
                  disabled={readOnly}
                  style={selectStyle}
                  onChange={(e) => {
                    const g = GENRES.find((x) => x.id === e.target.value);
                    if (!g) return;
                    setGenre(g.fr);
                    schedule({ genre: g.id });
                  }}
                >
                  {!genreId && <option value="">{genre || 'Choisir un genre'}</option>}
                  {GENRES.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.fr}
                    </option>
                  ))}
                </OnBrandSelect>
              </Field>
              <Field label="Public">
                <OnBrandSelect
                  aria-label="Public"
                  value={audience}
                  disabled={readOnly}
                  style={selectStyle}
                  onChange={(e) => {
                    setAudience(e.target.value);
                    schedule({ audienceRating: e.target.value });
                  }}
                >
                  {CATALOG_AUDIENCE_RATINGS.map((r) => (
                    <option key={r} value={r}>
                      {audienceLabel(r)}
                    </option>
                  ))}
                </OnBrandSelect>
              </Field>
              <Field label="Rythme annoncé" hint="Affiché sur la fiche et utilisé par les relances.">
                <OnBrandSelect
                  aria-label="Rythme annoncé"
                  value={rhythm}
                  disabled={readOnly}
                  style={selectStyle}
                  onChange={(e) => {
                    setRhythm(e.target.value);
                    schedule({ rhythm: e.target.value || null });
                  }}
                >
                  <option value="">Non annoncé</option>
                  {PROJECT_RHYTHMS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </OnBrandSelect>
              </Field>
              <Field label="Langue">
                <OnBrandSelect
                  aria-label="Langue"
                  value={language}
                  disabled={readOnly}
                  style={selectStyle}
                  onChange={(e) => {
                    setLanguage(e.target.value);
                    schedule({ language: e.target.value });
                  }}
                >
                  {CATALOG_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </OnBrandSelect>
              </Field>
              {hasStatut && (
                <Field label="Statut">
                  <OnBrandSelect
                    aria-label="Statut"
                    value={oneShotOnline || complete ? 'termine' : 'en-cours'}
                    disabled={readOnly || oneShotOnline}
                    style={selectStyle}
                    onChange={(e) => {
                      const v = e.target.value === 'termine';
                      setComplete(v);
                      schedule({ complete: v });
                    }}
                  >
                    <option value="en-cours">En cours</option>
                    <option value="termine">Terminé</option>
                  </OnBrandSelect>
                </Field>
              )}
            </div>
          </div>

          <div className="ep-infos-section">
            <label htmlFor="infos-resume" className="ep-label" style={{ marginBottom: 0 }}>
              Résumé
            </label>
            <textarea
              id="infos-resume"
              value={synopsis}
              maxLength={PROJECT_SYNOPSIS_MAX}
              readOnly={readOnly}
              rows={3}
              onChange={(e) => {
                setSynopsis(e.target.value);
                schedule({ synopsis: e.target.value });
              }}
              className="ep-input"
              style={{ ...fieldBox, padding: 12, lineHeight: 1.6, resize: 'vertical' }}
            />
            <div style={{ ...hintText, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
              <span>
                {synopsis.length} / {PROJECT_SYNOPSIS_MAX} caractères
              </span>
              <span>Affiché sur la fiche œuvre et dans le catalogue.</span>
            </div>
          </div>

          <div className="ep-infos-split" style={{ borderTop: '1px solid var(--line)', paddingTop: 18 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ep-label" style={{ marginBottom: 0 }}>
                Étiquettes
              </div>
              <TagEditor
                tags={tags}
                label="Ajouter une étiquette"
                readOnly={readOnly}
                onChange={(next) => {
                  setTags(next);
                  schedule({ hashtags: next });
                }}
              />
            </div>
            <fieldset className="ep-infos-side" style={{ border: 0, margin: 0, padding: 0 }}>
              <legend className="ep-label" style={{ marginBottom: 8, padding: 0 }}>
                Avertissements de contenu
              </legend>
              <div className="ep-infos-checks" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {CONTENT_WARNINGS.map((w) => (
                  <OnBrandCheckbox
                    key={w}
                    label={w}
                    checked={warnings.includes(w)}
                    disabled={readOnly}
                    onChange={(e) => {
                      const next = e.target.checked ? [...warnings, w] : warnings.filter((x) => x !== w);
                      setWarnings(next);
                      schedule({ warnings: next });
                    }}
                  />
                ))}
              </div>
            </fieldset>
          </div>

          <div className="ep-infos-section" style={{ gap: 10 }}>
            <div className="ep-label" style={{ marginBottom: 0 }}>
              Crédits affichés
            </div>
            <ul style={{ display: 'flex', gap: 10, flexWrap: 'wrap', listStyle: 'none', margin: 0, padding: 0 }}>
              {(ws.credits ?? ws.members).map((m) => {
                const role = m.role ?? m.roles[0] ?? '';
                return (
                  <li
                    key={m.accountId}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--surface2)', border: '1px solid var(--line)', padding: '7px 11px', fontSize: 12 }}
                  >
                    {m.avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element -- plain <img> + CDN (F-10)
                      <img src={m.avatar} alt="" width={22} height={22} style={{ borderRadius: '50%', objectFit: 'cover' }} />
                    ) : (
                      <span
                        aria-hidden="true"
                        style={{ width: 22, height: 22, borderRadius: '50%', background: 'var(--chip) radial-gradient(var(--ink) 1.3px, transparent 1.4px) 0 0 / 5px 5px', flex: 'none' }}
                      />
                    )}
                    <b>{m.displayName}</b> <span style={{ color: 'var(--muted2)' }}>{CREDIT_LABEL[role] ?? role}</span>
                  </li>
                );
              })}
            </ul>
            <div style={hintText}>L&apos;ordre vient de la page Groupe. Les invitées en attente n&apos;apparaissent pas.</div>
          </div>

          {/* CS-2 « Retours du lectorat » (owner 2026-12-15; induced deviation, 5C draws none): the Œuvre
              page's « Avis du lectorat », with the AD-5 moderation the work's creators hold. Reviews only
              exist on an online work (Work.publishedAt: a chapter published or scheduled). */}
          {ws.workId && ws.chapters.some((c) => c.status === 'published' || c.status === 'scheduled') && (
            <div className="ep-infos-section" style={{ borderTop: '1px solid var(--line)', paddingTop: 18 }}>
              <ReviewsSection
                work={{ id: ws.workId, reviews: [], ratingAvg: 0, ratingStoryAvg: 0, ratingArtAvg: 0, reviewCount: 0, team: ws.members.map((m) => ({ id: m.accountId })) }}
                account={account}
              />
            </div>
          )}
        </div>

        <aside className="ep-infos-aside" aria-label="Publication de l'œuvre" style={{ '--infos-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1100} />
          <div style={darkCard}>
            <div style={{ ...asideHead, color: 'var(--red-text)' }} id="infos-visibilite">
              Visibilité
            </div>
            <div role="radiogroup" aria-labelledby="infos-visibilite" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, lineHeight: 1.45 }}>
              {VISIBILITIES.map(([value, label]) => {
                const on = ws.visibility === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className="ep-infos-row"
                    disabled={!ws.viewer.canManage}
                    onClick={() => !on && void saveNow({ visibility: value })}
                    style={{ color: on ? 'inherit' : darkMuted }}
                  >
                    <span aria-hidden="true" style={{ width: 14, height: 14, flex: 'none', ...(on ? { background: 'var(--red)' } : { border: '1px solid var(--bar-line)' }) }} />
                    <span>
                      {on ? <b>{label}</b> : label}
                      {value === 'public' && on && lastOnline !== null && `, ${chapterChipLabel({ number: lastOnline })} en ligne`}
                    </span>
                  </button>
                );
              })}
            </div>
            {chapter && (
              <Link
                href={infosHref(slug, 'chapitre', chapter.number)}
                className="ep-btn-primary ep-infos-tap"
                style={{ textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}
              >
                Publier le {chapterChipLabel(chapter)}
              </Link>
            )}
          </div>

          {/* CS-2 « Demandes de collaboration » (MC-3 Mode B): not drawn in 5C, it has no other home (induced). Who may ask
              to join is a leadership call, like the visibility above (server-enforced). */}
          <div style={asideCard}>
            <div style={asideHead}>Demandes de collaboration</div>
            <OnBrandCheckbox
              label="Accepter les demandes pour rejoindre le projet"
              checked={ws.collabOpen}
              disabled={!ws.viewer.canManage}
              onChange={(e) => void saveNow({ collabOpen: e.target.checked })}
            />
            <div style={hintText}>
              Depuis la page de l&apos;œuvre, une personne peut demander à rejoindre le groupe. Toute l&apos;équipe est prévenue et
              chaque responsable doit accepter.
            </div>
          </div>

          <div style={asideCard}>
            <div style={asideHead}>Fiche publique</div>
            {/* ponytail: « Classement » omitted — the API exposes no per-work rank. */}
            <KeyValues
              rows={[
                ['Adresse', `/${ws.workSlug}`],
                ['Abonnés', nf.format(ws.favoriteCount ?? 0)],
                ['Lectures', nf.format(ws.readCount ?? 0)],
              ]}
            />
            <Link href={`/oeuvre/${ws.workSlug}`} className="ep-btn-secondary ep-infos-tap" style={{ textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
              Voir la fiche
            </Link>
          </div>

          <div style={{ ...asideCard, gap: 11 }}>
            <div style={asideHead}>À compléter avant publication</div>
            {todo.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Rien à compléter.</div>
            ) : (
              <ul style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, lineHeight: 1.45, listStyle: 'none', margin: 0, padding: 0 }}>
                {todo.map((t) => (
                  <li key={t.text} style={t.blocking ? { color: 'var(--red-text)', fontWeight: 700 } : { color: 'var(--muted)' }}>
                    {t.text}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <DeleteProject />
        </aside>
      </div>
    </div>
  );
}
