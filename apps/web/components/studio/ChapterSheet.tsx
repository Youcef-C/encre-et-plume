'use client';

// Studio · Infos — 5E « La fiche du chapitre » for the CURRENT chapter (redesign « Studio - Directions »
// section 5e). Autosaves through PATCH /chapters/:id. The work's warnings always apply (checked, locked,
// « hérité de l'œuvre »); the chapter can only ADD its own.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  CHAPTER_END_NOTE_MAX,
  CHAPTER_RESUME_MAX,
  CONTENT_WARNINGS,
  TARGET_PAGES_MAX,
  chapterChipLabel,
  type UpdateChapterRequest,
  type WorkspaceChapter,
} from '@encre-et-plume/shared';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import Parts from '../Parts';
import { updateChapter } from '../../lib/api';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import {
  CHAPTER_RESUME_MIN,
  CoverColumn,
  Field,
  KeyValues,
  RHYTHM_SHORT,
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
  useAutosave,
} from './infos-kit';

/** 'YYYY-MM-DD' in UTC (the API stores the announced day at 00:00 UTC). */
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The Chapitres card's status word, derived from the chapter's lifecycle and its planches. */
function statusWord(c: WorkspaceChapter): string {
  if (c.status === 'published') return 'en ligne';
  if (c.status === 'scheduled') return 'programmé';
  return c.plancheCount > 0 ? 'en cours' : 'brouillon';
}

export default function ChapterSheet({ chapter }: { chapter: WorkspaceChapter }) {
  const aside = usePanelSize('infos-aside', 274, 200, 460); // the right column, resizable from 1100px
  const { slug, workspace: ws, setWorkspace, setChapterId, chapterPages } = useStudioProject();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const readOnly = !ws.viewer.canWrite;
  const published = chapter.status === 'published';
  const wsRef = useRef(ws);
  useEffect(() => {
    wsRef.current = ws;
  });

  const today = isoDay(new Date());
  const announced = chapter.publishAt ? isoDay(new Date(chapter.publishAt)) : '';
  // A draft's publishAt defaults to its creation time: only a date still ahead is an announcement.
  const [number, setNumber] = useState(String(chapter.number));
  const [title, setTitle] = useState(chapter.title ?? '');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [publishAt, setPublishAt] = useState(published || announced >= today ? announced : '');
  const [resume, setResume] = useState(chapter.resume ?? '');
  const [warnings, setWarnings] = useState<string[]>(chapter.warnings ?? []);
  const [tags, setTags] = useState<string[]>(chapter.tags ?? []);
  const [endNote, setEndNote] = useState(chapter.endNote ?? '');
  const [numberConflict, setNumberConflict] = useState(false);
  const [target, setTarget] = useState(chapter.targetPages === null ? '' : String(chapter.targetPages));
  const [targetError, setTargetError] = useState<string | null>(null);

  const { state, error, schedule, flush, saveNow } = useAutosave<UpdateChapterRequest>(async (delta) => {
    let res;
    try {
      res = await updateChapter(chapter.id, delta);
    } catch (e) {
      if (delta.number !== undefined && (e as { statusCode?: number }).statusCode === 409) setNumberConflict(true);
      throw e;
    }
    if (delta.number !== undefined) setNumberConflict(false);
    const cur = wsRef.current;
    setWorkspace({
      ...cur,
      chapters: cur.chapters.map((c) =>
        c.id === res.id
          ? { ...c, number: res.number, title: res.title, resume: res.resume, coverImage: res.coverImage, warnings: res.warnings, tags: res.tags, endNote: res.endNote, publishAt: res.publishAt, targetPages: res.targetPages, progressPct: res.progressPct }
          : c,
      ),
    });
    // The Studio resolves the current chapter from `?ch=<number>`: follow a renumber.
    // ponytail: the URL update lands one render after the workspace, so the sheet may remount once.
    if (res.number !== chapter.number) {
      const qs = new URLSearchParams(search.toString());
      qs.set('ch', String(res.number));
      router.replace(`${pathname}?${qs.toString()}`, { scroll: false });
    }
  });

  const label = chapterChipLabel(chapter);
  const doubles = chapterPages.filter((p) => p.fileTags.includes('double')).length;
  const inherited = ws.warnings ?? [];
  const resumeLen = resume.trim().length;
  const blockers: [string, string][] = [];
  if (!chapter.coverImage) blockers.push(['Couverture du chapitre', 'Aucun fichier importé']);
  if (resumeLen < CHAPTER_RESUME_MIN) {
    blockers.push(['Résumé trop court', `${resumeLen} caractère${resumeLen > 1 ? 's' : ''}, ${CHAPTER_RESUME_MIN} minimum`]);
  }
  const chapters = [...ws.chapters].sort((a, b) => a.number - b.number);

  return (
    <div className="ep-infos">
      <div className="ep-infos-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <BackToPlanches slug={slug} chapterNumber={chapter.number} novel={!!ws.novel} />
          <div className="ep-eyebrow">Infos › Chapitre {chapter.number}</div>
          <h1 className="ep-infos-title">La fiche du chapitre</h1>
        </div>
        <div className="ep-infos-actions">
          <SaveStatus state={state} error={error} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}>
            <Link href={infosHref(slug, 'oeuvre', chapter.number)} className="ep-btn-secondary ep-infos-tap" style={{ fontSize: 12, padding: '9px 14px', textDecoration: 'none' }}>
              ‹ Fiche de l’œuvre
            </Link>
            <Link
              href={`/lecteur/${ws.workSlug}?chapitre=${chapter.number}`}
              className="ep-btn-secondary ep-infos-tap"
              style={{ fontSize: 12, padding: '9px 14px', textDecoration: 'none' }}
            >
              Aperçu lecteur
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
              url={chapter.coverImage ?? null}
              width={126}
              alt={`Couverture du ${label}`}
              buttonLabel="Importer"
              hint={<Parts peers items={['1400 × 1900', '3:4']} />}
              missingFlag
              readOnly={readOnly}
              onUploaded={(mediaId) => saveNow({ coverImage: { mediaId } })}
            />
            <div className="ep-infos-grid">
              <Field label="Numéro" htmlFor="chap-numero">
                <div style={{ ...fieldBox, display: 'flex', alignItems: 'center', gap: 4, padding: 0, paddingLeft: 12, borderColor: numberConflict ? 'var(--red)' : 'var(--line)' }}>
                  <span aria-hidden="true">Chapitre</span>
                  <input
                    id="chap-numero"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={number}
                    readOnly={readOnly}
                    aria-invalid={numberConflict ? true : undefined}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNumber(v);
                      if (/^\d+$/.test(v)) schedule({ number: Number(v) });
                    }}
                    style={{ flex: 1, minWidth: 0, border: 0, background: 'transparent', font: 'inherit', color: 'inherit', padding: '10px 12px 10px 0', outline: 'none' }}
                  />
                </div>
              </Field>
              <Field label="Titre du chapitre" htmlFor="chap-titre">
                <input
                  id="chap-titre"
                  value={title}
                  maxLength={120}
                  readOnly={readOnly}
                  aria-invalid={titleError ? true : undefined}
                  onChange={(e) => {
                    const v = e.target.value;
                    setTitle(v);
                    if (!v.trim()) return setTitleError('Le titre du chapitre est obligatoire.');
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
              <Field label="Planches">
                <div style={fieldBox}>
                  {chapterPages.length}
                  {doubles > 0 && <span style={{ color: 'var(--muted2)' }}> dont {doubles} double{doubles > 1 ? 's' : ''}</span>}
                </div>
              </Field>
              {!ws.novel && (
                <Field
                  label="Planches prévues"
                  htmlFor="chap-prevues"
                  hint="Facultatif. Le chemin de fer affiche les planches à venir jusqu’à ce nombre, et la progression du chapitre s’y rapporte."
                >
                  <input
                    id="chap-prevues"
                    inputMode="numeric"
                    maxLength={3}
                    value={target}
                    readOnly={readOnly}
                    aria-invalid={targetError ? true : undefined}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      setTarget(e.target.value);
                      if (v === '') {
                        setTargetError(null);
                        return schedule({ targetPages: null });
                      }
                      if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > TARGET_PAGES_MAX) {
                        setTargetError('Le nombre de planches prévues doit être un entier de 1 à 999.');
                        return schedule({ targetPages: chapter.targetPages }); // never send the invalid value (nor a stale partial one)
                      }
                      setTargetError(null);
                      schedule({ targetPages: Number(v) });
                    }}
                    className="ep-input"
                    style={fieldBox}
                  />
                  {targetError && (
                    <div role="alert" className="ep-error" style={{ marginTop: 0 }}>
                      {targetError}
                    </div>
                  )}
                </Field>
              )}
              <Field
                label="Sortie annoncée"
                htmlFor="chap-sortie"
                hint={ws.rhythm ? `Le rythme de l’œuvre est « ${ws.rhythm.charAt(0).toLowerCase()}${ws.rhythm.slice(1)} ».` : undefined}
              >
                <input
                  id="chap-sortie"
                  type="date"
                  min={published ? undefined : today}
                  value={publishAt}
                  readOnly={readOnly || published}
                  onChange={(e) => {
                    setPublishAt(e.target.value);
                    if (e.target.value) schedule({ publishAt: e.target.value });
                  }}
                  className="ep-input"
                  style={fieldBox}
                />
              </Field>
            </div>
          </div>

          <div className="ep-infos-section">
            <label htmlFor="chap-resume" className="ep-label" style={{ marginBottom: 0 }}>
              Résumé du chapitre
            </label>
            <textarea
              id="chap-resume"
              value={resume}
              maxLength={CHAPTER_RESUME_MAX}
              readOnly={readOnly}
              rows={3}
              placeholder="Ce qui se passe dans ce chapitre, sans tout dévoiler…"
              onChange={(e) => {
                setResume(e.target.value);
                schedule({ resume: e.target.value });
              }}
              className="ep-input"
              style={{ ...fieldBox, padding: 12, lineHeight: 1.6, minHeight: 96, resize: 'vertical' }}
            />
            <div style={{ ...hintText, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
              <span>
                {resume.length} / {CHAPTER_RESUME_MAX} caractères
              </span>
              <span>Affiché au-dessus du bouton « Lire » du chapitre.</span>
            </div>
          </div>

          <div className="ep-infos-split" style={{ borderTop: '1px solid var(--line)', paddingTop: 18 }}>
            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
              <legend className="ep-label" style={{ marginBottom: 9, padding: 0 }}>
                Avertissements de ce chapitre
              </legend>
              <div className="ep-infos-checks" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {CONTENT_WARNINGS.map((w) => {
                  const fromWork = inherited.includes(w);
                  const own = !fromWork && warnings.includes(w);
                  return (
                    <div key={w} style={{ display: 'flex', flexDirection: 'column' }}>
                      <OnBrandCheckbox
                        checked={fromWork || own}
                        disabled={readOnly && !fromWork}
                        aria-disabled={fromWork || undefined}
                        style={{ cursor: fromWork || readOnly ? 'default' : 'pointer' }}
                        onChange={(e) => {
                          if (fromWork || readOnly) return; // the work's warnings can't be removed here
                          const next = e.target.checked ? [...warnings, w] : warnings.filter((x) => x !== w);
                          setWarnings(next);
                          schedule({ warnings: next });
                        }}
                        label={
                          <span>
                            {w}
                            {fromWork && <span style={{ color: 'var(--muted2)' }}> hérité de l’œuvre</span>}
                          </span>
                        }
                      />
                      {own && <div style={{ ...hintText, paddingLeft: 23 }}>Propre au {label}</div>}
                    </div>
                  );
                })}
              </div>
              <div style={hintText}>
                Les avertissements de l’œuvre s’appliquent d’office ; on ne peut qu’en ajouter. Un chapitre plus sensible que sa fiche fait remonter
                l’âge conseillé de l’œuvre.
              </div>
            </fieldset>
            <div className="ep-infos-side" style={{ ['--side-w' as string]: '296px', gap: 16 }}>
              <Field label="Âge conseillé" gap={8}>
                {/* ponytail: no per-chapter age column — shows the work's rating (5C « Public »). */}
                <div style={{ ...fieldBox, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {audienceLabel(ws.audienceRating ?? 'Tous publics')}
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>hérité de l’œuvre</span>
                </div>
              </Field>
              <Field label="Étiquettes du chapitre" gap={8}>
                <TagEditor
                  tags={tags}
                  label="Ajouter une étiquette au chapitre"
                  readOnly={readOnly}
                  onChange={(next) => {
                    setTags(next);
                    schedule({ tags: next });
                  }}
                />
              </Field>
            </div>
          </div>

          <div className="ep-infos-section">
            <label htmlFor="chap-mot-de-fin" className="ep-label" style={{ marginBottom: 0 }}>
              Mot de fin{' '}
              <span style={{ color: 'var(--muted2)', fontWeight: 400, letterSpacing: 0, textTransform: 'none' }}>optionnel, affiché après la dernière planche</span>
            </label>
            <textarea
              id="chap-mot-de-fin"
              value={endNote}
              maxLength={CHAPTER_END_NOTE_MAX}
              readOnly={readOnly}
              rows={2}
              onChange={(e) => {
                setEndNote(e.target.value);
                schedule({ endNote: e.target.value.trim() ? e.target.value : null });
              }}
              className="ep-input"
              style={{ ...fieldBox, padding: 12, lineHeight: 1.6, resize: 'vertical' }}
            />
          </div>
        </div>

        <aside className="ep-infos-aside" aria-label="Publication du chapitre" style={{ '--infos-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1100} />
          <div style={{ ...asideCard, gap: 11 }}>
            <div style={asideHead}>Hérité de l’œuvre</div>
            <KeyValues
              rows={[
                ['Genre', ws.genre ?? ''],
                ['Public', ws.audienceRating ?? ''],
                ['Langue', ws.language ?? ''],
                ['Rythme', ws.rhythm ? (RHYTHM_SHORT[ws.rhythm] ?? ws.rhythm) : 'Non annoncé'],
              ]}
            />
            <Link href={infosHref(slug, 'oeuvre', chapter.number)} className="ep-btn-secondary ep-infos-tap" style={{ textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
              Modifier l’œuvre
            </Link>
          </div>

          <div style={darkCard}>
            <div style={{ ...asideHead, color: 'var(--red-text)' }}>Bloque la publication</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, lineHeight: 1.45 }}>
              {blockers.length === 0 ? (
                <span style={{ color: darkMuted }}>Rien ne bloque la publication.</span>
              ) : (
                blockers.map(([what, why]) => (
                  <div key={what}>
                    <b>{what}</b>
                    <br />
                    <span style={{ color: darkMuted }}>{why}</span>
                  </div>
                ))
              )}
            </div>
            {/* ponytail: 5F « Publier » is not built yet — the table de montage is the publish path for now. */}
            <Link href={`/projet/${slug}/arrangement?ch=${chapter.number}`} className="ep-btn-primary ep-infos-tap" style={{ textAlign: 'center', fontSize: 12, padding: 9, textDecoration: 'none' }}>
              Aller à la publication
            </Link>
          </div>

          <div style={{ ...asideCard, gap: 11 }}>
            <div style={asideHead}>Chapitres</div>
            <ul style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, lineHeight: 1.45, listStyle: 'none', margin: 0, padding: 0 }}>
              {chapters.map((c) => {
                const current = c.id === chapter.id;
                const online = c.status === 'published';
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="ep-infos-row"
                      aria-current={current ? 'true' : undefined}
                      onClick={() => !current && setChapterId(c.id)}
                      style={{ justifyContent: 'space-between', color: current ? 'var(--red-text)' : online ? 'var(--ink)' : 'var(--muted2)', fontWeight: current ? 700 : 400 }}
                    >
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <Parts items={[chapterChipLabel(c), c.title]} />
                      </span>
                      <span style={{ flex: 'none', color: current ? 'var(--red-text)' : 'var(--muted2)' }}>{statusWord(c)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
