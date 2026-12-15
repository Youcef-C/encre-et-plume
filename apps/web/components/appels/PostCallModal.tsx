'use client';

// MC-4 — "Poster un appel" modal, replica of the redesign P5 dialog: Postes recherchés (one − n ＋
// stepper row per role, §8), Lier à un projet (facultatif), Titre, Description, Genres (GenreChip +
// GenreSuggestInput — never free text), Format chips + the scope input, Clôture (native date input —
// the OnBrand rule bans native checkboxes/selects, not date inputs). Plus the MC-4X visuals/documents
// adder the drawn dialog omits. Client-validates then POST /calls; on 201 prepends the card. The same
// form, pre-filled, is the owner's edit (PATCH /calls/:id).
import { useEffect, useRef, useState } from 'react';
import {
  CALL_FORMATS,
  CALL_FORMAT_LABELS,
  CALL_MAX_SAMPLES,
  CALL_MAX_DOCUMENTS,
  CALL_MAX_SEATS_PER_ROLE,
  CREATOR_ROLES,
  GENRES,
  resolveGenreId,
  type CreatorRole,
  type SeatCounts,
  type CallFormat,
  type CallCard,
  type CallDetail,
  type CreateCallRequest,
  type UpdateCallRequest,
  type ApiError,
  type MediaResponse,
  type MediaVariants,
  type ProjectSummary,
} from '@encre-et-plume/shared';
import { createCall, updateCall, getMyProjects } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { isDocumentType, ROLE_LABEL } from '../../lib/calls';
import { FileTextIcon, XIcon } from '../icons';
import GenreChip from '../GenreChip';
import GenreSuggestInput from '../GenreSuggestInput';
import OnBrandSelect from '../form/OnBrandSelect';
import UploadControl from '../UploadControl';
import { POST_LABEL } from './CallBoardCard';
import {
  ModalHeader,
  bodyStyle,
  errText,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
  sectionLabel,
  toggleChip,
} from './modalShell';
import Parts from '../Parts';

// Field = label + control (+ error), stacked with the dialog body's 12px rhythm.
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12 };

/**
 * Owner 2026-12-14 — the appel card shows its FIRST visual; with two or more, the author picks which.
 * Posting: the pick moves that visual to the front of the upload list. Editing: it is sent as
 * `coverMediaId` (the visuals themselves stay create-only).
 */
function CoverPicker({ items, coverId, onPick }: { items: { id: string; thumb: string }[]; coverId: string; onPick: (id: string) => void }) {
  return (
    <div style={{ ...field, gap: 8 }}>
      <span style={sectionLabel} id="post-call-cover-label">
        Couverture de la carte
      </span>
      <div className="ap-cover-picker" role="group" aria-labelledby="post-call-cover-label">
        {items.map((s, i) => {
          const on = s.id === coverId;
          return (
            <button
              key={s.id}
              type="button"
              className="ap-cover-option"
              aria-pressed={on}
              aria-label={on ? `Visuel ${i + 1}, couverture actuelle` : `Utiliser le visuel ${i + 1} en couverture`}
              onClick={() => onPick(s.id)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.thumb} alt="" />
              {on && <span className="ap-cover-badge">Couverture</span>}
            </button>
          );
        })}
      </div>
      <p style={{ fontSize: 11, color: 'var(--muted2)', margin: 0 }}>Ce visuel s’affiche en tête de la carte de l’appel.</p>
    </div>
  );
}

// The redesign's small − / ＋ stepper square (≥44px on touch widths via .ap-stepper in appels.css).
const stepBtn: React.CSSProperties = {
  border: '1px solid var(--line)',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--ink)',
  padding: '2px 8px',
  minWidth: 28,
  fontSize: 12,
  lineHeight: 1.2,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

// Tomorrow (YYYY-MM-DD) for the date input min and the future-date rule.
function tomorrowISO(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ISO → local YYYY-MM-DD for the date input (round-trips the create-mode local-midnight submit).
function isoToDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Genre ids → canonical FR labels for the edit-mode chip pre-fill.
function genreIdsToLabels(ids: string[]): string[] {
  return ids.map((id) => GENRES.find((g) => g.id === id)?.fr).filter((fr): fr is string => !!fr);
}

export default function PostCallModal({
  onClose,
  onCreated,
  edit,
  onUpdated,
}: {
  onClose: () => void;
  onCreated: (card: CallCard) => void;
  // Round 3 (F3-2): pre-filled EDIT mode over the same form. When absent, create mode is unchanged.
  edit?: { callId: string; initial: CallDetail };
  onUpdated?: (card: CallCard) => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'post-call-title';
  const isEdit = !!edit;
  const initial = edit?.initial;

  // §8: per-role seat counts (0 = not sought). The author position is derived server-side from the
  // profile, so there is no "Je suis :" picker. An optional linked project stays (req6).
  const [seats, setSeats] = useState<Record<CreatorRole, number>>({
    scenariste: initial?.seats.scenariste ?? 0,
    dessinateur: initial?.seats.dessinateur ?? 0,
  });
  const [projectId, setProjectId] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [genres, setGenres] = useState<string[]>(initial ? genreIdsToLabels(initial.genres) : []); // canonical FR labels
  const [format, setFormat] = useState<CallFormat | null>(initial?.format ?? null);
  const [scope, setScope] = useState(initial?.scope ?? '');
  // MC-4X: several sample images (max CALL_MAX_SAMPLES) + PDF documents (max CALL_MAX_DOCUMENTS).
  const [samples, setSamples] = useState<{ id: string; thumb: string }[]>([]);
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>([]);
  const [deadline, setDeadline] = useState(isoToDateInput(initial?.deadline ?? null));
  // Edit mode: the existing visuals (ids aligned with their URLs) and the chosen cover.
  const editVisuals = (initial?.sampleMediaIds ?? []).map((id, i) => ({ id, thumb: initial!.samples[i]! }));
  const [coverId, setCoverId] = useState(editVisuals[0]?.id ?? '');

  // Edit-mode seat floor: cannot drop a role below its accepted-application count (mirror of the B3-2 server rule).
  const seatFloor = (r: CreatorRole): number => (isEdit ? (initial?.acceptedByRole[r] ?? 0) : 0);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Load the author's own projects for the optional "lier à un projet" picker (best-effort).
  useEffect(() => {
    let cancelled = false;
    getMyProjects()
      .then((res) => !cancelled && setProjects(res.items))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  function addGenre(fr: string) {
    setGenres((cur) => (cur.includes(fr) ? cur : [...cur, fr]));
  }
  function removeGenre(fr: string) {
    setGenres((cur) => cur.filter((g) => g !== fr));
  }
  function setSeat(r: CreatorRole, delta: number) {
    setSeats((cur) => ({ ...cur, [r]: Math.max(seatFloor(r), Math.min(CALL_MAX_SEATS_PER_ROLE, cur[r] + delta)) }));
  }

  function validate(): Record<string, string> {
    const next: Record<string, string> = {};
    if (!CREATOR_ROLES.some((r) => seats[r] > 0)) next.seats = 'Choisissez au moins un poste recherché.';
    if (!title.trim()) next.title = 'Le titre est requis.';
    if (!description.trim()) next.description = 'La description est requise.';
    if (genres.length === 0) next.genres = 'Ajoutez au moins un genre.';
    if (!deadline) next.deadline = 'La date de clôture est requise.';
    else if (deadline < tomorrowISO()) next.deadline = 'La date de clôture doit être dans le futur.';
    return next;
  }

  async function handleSubmit() {
    if (pending) return;
    const next = validate();
    setErrors(next);
    setServerError(null);
    if (Object.keys(next).length > 0) return;

    const genreIds = genres.map((g) => resolveGenreId(g)).filter((id): id is string => !!id);
    const seatsBody: SeatCounts = {};
    for (const r of CREATOR_ROLES) if (seats[r] > 0) seatsBody[r] = seats[r];
    // ISO datetime so the server's future check is unambiguous.
    const deadlineISO = new Date(`${deadline}T00:00:00`).toISOString();

    setPending(true);
    try {
      if (isEdit && edit) {
        // Round 3: field edit only — never touch samples/documents/project (D13).
        const body: UpdateCallRequest = {
          seats: seatsBody,
          title: title.trim(),
          description: description.trim(),
          genres: genreIds,
          ...(format ? { format } : {}),
          ...(scope.trim() ? { scope: scope.trim() } : {}),
          deadline: deadlineISO,
          ...(coverId && coverId !== editVisuals[0]?.id ? { coverMediaId: coverId } : {}),
        };
        const card = await updateCall(edit.callId, body);
        onUpdated?.(card);
      } else {
        const body: CreateCallRequest = {
          seats: seatsBody,
          title: title.trim(),
          description: description.trim(),
          genres: genreIds,
          ...(format ? { format } : {}),
          ...(scope.trim() ? { scope: scope.trim() } : {}),
          ...(projectId ? { projectId } : {}),
          ...(samples.length ? { sampleMediaIds: samples.map((s) => s.id) } : {}),
          ...(documents.length ? { documentMediaIds: documents.map((d) => d.id) } : {}),
          deadline: deadlineISO,
        };
        const card = await createCall(body);
        onCreated(card);
      }
      onClose();
    } catch (err) {
      const apiErr = err as ApiError;
      setServerError(apiErr.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(420)}
      >
        <ModalHeader id={titleId} title={isEdit ? "Modifier l'appel" : 'Poster un appel'} onClose={onClose} />

        <div style={bodyStyle}>
          {/* Postes recherchés — per-role seat count (0..5, 0 = not sought; ≥1 total to submit). */}
          <div style={field}>
            <span style={sectionLabel} id="post-call-seats-label">
              Postes recherchés
            </span>
            <div role="group" aria-labelledby="post-call-seats-label" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {(['dessinateur', 'scenariste'] as const).map((r) => (
                <div
                  key={r}
                  className="ap-stepper"
                  style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--line)', borderRadius: 4, padding: '6px 10px', fontSize: 12 }}
                >
                  <b style={{ textTransform: 'capitalize' }}>{POST_LABEL[r]}</b>
                  <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <button
                      type="button"
                      onClick={() => setSeat(r, -1)}
                      disabled={seats[r] <= seatFloor(r)}
                      aria-label={`Retirer un poste ${ROLE_LABEL[r]}`}
                      style={{ ...stepBtn, opacity: seats[r] <= seatFloor(r) ? 0.4 : 1, cursor: seats[r] <= seatFloor(r) ? 'not-allowed' : 'pointer' }}
                    >
                      −
                    </button>
                    <b aria-live="polite" style={{ minWidth: 14, textAlign: 'center' }}>
                      {seats[r]}
                    </b>
                    <button
                      type="button"
                      onClick={() => setSeat(r, 1)}
                      disabled={seats[r] >= CALL_MAX_SEATS_PER_ROLE}
                      aria-label={`Ajouter un poste ${ROLE_LABEL[r]}`}
                      style={{
                        ...stepBtn,
                        opacity: seats[r] >= CALL_MAX_SEATS_PER_ROLE ? 0.4 : 1,
                        cursor: seats[r] >= CALL_MAX_SEATS_PER_ROLE ? 'not-allowed' : 'pointer',
                      }}
                    >
                      ＋
                    </button>
                  </span>
                </div>
              ))}
            </div>
            {errors.seats && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {errors.seats}
              </p>
            )}
          </div>

          {/* Optional link to one of the author's own projects. Hidden in edit mode (D13). */}
          {!isEdit && projects.length > 0 && (
            <div style={field}>
              <label htmlFor="post-call-project" style={sectionLabel}>
                Lier à un projet{' '}
                <span style={{ fontWeight: 400, letterSpacing: 0, textTransform: 'none' }}>(facultatif)</span>
              </label>
              <OnBrandSelect
                id="post-call-project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                aria-label="Lier à un projet"
                style={{ background: 'var(--surface2)', fontWeight: 400 }}
              >
                <option value="">Aucun projet lié</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </OnBrandSelect>
            </div>
          )}

          <div style={field}>
            <label htmlFor="post-call-title-input" style={sectionLabel}>
              Titre
            </label>
            <input
              id="post-call-title-input"
              className="ep-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="« Lames de Brume » récit long"
              style={{ fontSize: 12 }}
              aria-invalid={!!errors.title}
            />
            {errors.title && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {errors.title}
              </p>
            )}
          </div>

          <div style={field}>
            <label htmlFor="post-call-desc" style={sectionLabel}>
              Description
            </label>
            <textarea
              id="post-call-desc"
              className="ep-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Décrivez le projet et la personne que vous cherchez…"
              style={{ fontSize: 12, lineHeight: 1.45, minHeight: 60, padding: 10, resize: 'vertical' }}
              aria-invalid={!!errors.description}
            />
            {errors.description && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {errors.description}
              </p>
            )}
          </div>

          <div style={field}>
            <span style={sectionLabel} id="post-call-genres-label">
              Genres
            </span>
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
              {genres.map((g) => (
                <GenreChip key={g} label={g} onRemove={() => removeGenre(g)} />
              ))}
              <GenreSuggestInput
                key={genres.length}
                ariaLabel="Ajouter un genre"
                placeholder="Ajouter…"
                onAdd={addGenre}
                onCancel={() => {}}
                onRemoveLast={() => setGenres((cur) => cur.slice(0, -1))}
              />
            </div>
            {errors.genres && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {errors.genres}
              </p>
            )}
          </div>

          {/* Format chips + the scope input under them (the redesign draws no label for it). */}
          <div style={field}>
            <span style={sectionLabel} id="post-call-format-label">
              Format
            </span>
            <div role="group" aria-labelledby="post-call-format-label" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              {CALL_FORMATS.map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={format === f}
                  onClick={() => setFormat((cur) => (cur === f ? null : f))}
                  className="ap-tap"
                  style={toggleChip(format === f)}
                >
                  {CALL_FORMAT_LABELS[f]}
                </button>
              ))}
            </div>
            <input
              id="post-call-scope"
              className="ep-input"
              aria-label="Ampleur"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              maxLength={60}
              placeholder="~120 planches"
              style={{ fontSize: 12 }}
            />
          </div>

          {/* Edit mode (D13): media + linked project are not editable — the contract carries no media ids. */}
          {isEdit && editVisuals.length > 1 && <CoverPicker items={editVisuals} coverId={coverId} onPick={setCoverId} />}
          {isEdit && (
            <p style={{ fontSize: 11, color: 'var(--muted2)', margin: 0 }}>
              Les visuels, les documents et le projet lié ne sont pas modifiables.
            </p>
          )}

          {/* Visuels et documents — ONE combined box; images and PDF/text route by content-type,
              per-family caps (5 visuels, 3 documents) enforced via extraValidate. Create-only (D13). */}
          {!isEdit && (
            <div style={field}>
              <span style={sectionLabel}>
                Visuels et documents{' '}
                <span style={{ fontWeight: 400, letterSpacing: 0, textTransform: 'none' }}>
                  <Parts
                    peers
                    items={[
                      <>
                        <b>
                          {samples.length}/{CALL_MAX_SAMPLES}
                        </b>{' '}
                        visuels
                      </>,
                      <>
                        <b>
                          {documents.length}/{CALL_MAX_DOCUMENTS}
                        </b>{' '}
                        documents
                      </>,
                    ]}
                  />
                </span>
              </span>

              {(samples.length > 0 || documents.length > 0) && (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {samples.map((s, i) => (
                    <li key={s.id} style={{ position: 'relative', width: 40, height: 52, flex: 'none' }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={s.thumb}
                        alt={`Visuel d'exemple ${i + 1}`}
                        width={40}
                        height={52}
                        style={{ width: 40, height: 52, objectFit: 'cover', border: '1px solid var(--line)', borderRadius: 4, display: 'block' }}
                      />
                      <button
                        type="button"
                        onClick={() => setSamples((cur) => cur.filter((x) => x.id !== s.id))}
                        aria-label={`Retirer le visuel ${i + 1}`}
                        style={{
                          position: 'absolute',
                          top: -6,
                          right: -6,
                          width: 18,
                          height: 18,
                          borderRadius: 4,
                          background: 'var(--ink)',
                          color: 'var(--paper)',
                          border: 'none',
                          padding: 0,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <XIcon size={10} />
                      </button>
                    </li>
                  ))}
                  {documents.map((d, i) => (
                    <li
                      key={d.id}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid var(--line)', borderRadius: 4, padding: '7px 9px', fontSize: 11, fontWeight: 700, maxWidth: 220 }}
                    >
                      <FileTextIcon size={13} style={{ color: 'var(--muted2)', flex: 'none' }} />
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
                      <button
                        type="button"
                        onClick={() => setDocuments((cur) => cur.filter((x) => x.id !== d.id))}
                        aria-label={`Retirer le document ${i + 1}`}
                        style={{ background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 2, display: 'inline-flex', flex: 'none' }}
                      >
                        <XIcon size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {samples.length >= CALL_MAX_SAMPLES && documents.length >= CALL_MAX_DOCUMENTS ? (
                <p style={{ fontSize: 11, color: 'var(--muted2)', margin: 0 }}>
                  Maximum {CALL_MAX_SAMPLES} visuels et {CALL_MAX_DOCUMENTS} documents.
                </p>
              ) : (
                <UploadControl
                  key={`${samples.length}-${documents.length}`}
                  kind="call_sample"
                  documentKind="call_document"
                  label="Ajouter un fichier"
                  hideLabel
                  onUploaded={(m: MediaResponse, filename?: string) => {
                    if (m.kind === 'call_document') {
                      setDocuments((cur) => [...cur, { id: m.id, name: filename ?? 'Document' }]);
                    } else {
                      setSamples((cur) => [...cur, { id: m.id, thumb: (m.variants as MediaVariants).thumb }]);
                    }
                  }}
                  extraValidate={(file) =>
                    isDocumentType(file.type)
                      ? documents.length >= CALL_MAX_DOCUMENTS
                        ? `Maximum ${CALL_MAX_DOCUMENTS} documents.`
                        : null
                      : samples.length >= CALL_MAX_SAMPLES
                        ? `Maximum ${CALL_MAX_SAMPLES} visuels.`
                        : null
                  }
                />
              )}
            </div>
          )}
          {!isEdit && samples.length > 1 && (
            <CoverPicker
              items={samples}
              coverId={samples[0]!.id}
              onPick={(id) => setSamples((cur) => [cur.find((x) => x.id === id)!, ...cur.filter((x) => x.id !== id)])}
            />
          )}

          <div style={field}>
            <label htmlFor="post-call-deadline" style={sectionLabel}>
              Clôture
            </label>
            <input
              id="post-call-deadline"
              type="date"
              className="ep-input"
              value={deadline}
              min={tomorrowISO()}
              onChange={(e) => setDeadline(e.target.value)}
              style={{ fontSize: 12 }}
              aria-invalid={!!errors.deadline}
            />
            {errors.deadline && (
              <p role="alert" style={{ ...errText, margin: 0 }}>
                {errors.deadline}
              </p>
            )}
          </div>

          {serverError && (
            <p role="alert" style={{ ...errText, margin: 0 }}>
              {serverError}
            </p>
          )}
        </div>

        <div style={footerStyle}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button type="button" onClick={() => void handleSubmit()} disabled={pending} className="ep-btn-primary" style={footerBtn}>
            {isEdit ? (pending ? 'Enregistrement…' : 'Enregistrer') : pending ? 'Publication…' : "Publier l'appel"}
          </button>
        </div>
      </div>
    </div>
  );
}
