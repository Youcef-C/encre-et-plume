'use client';

// DR-12 FE-2 — inline "Nouvelle collection" create form. On-brand focus-trapped dialog
// (PostCallModal pattern: role=dialog, Esc/overlay close, focus return to the trigger). Reused by
// the publish form (FE-1), the illustration-detail edit panel (FE-5), and the manage view (FE-4).
// A collection is a Work — cover uses the CS-2/F-10 mechanism (UploadControl kind='cover'). Contest
// and Soutien are thin stored config (D4/D5). Euro inputs are cents on the wire.
import { useEffect, useRef, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import { createPortal } from 'react-dom';
import {
  resolveGenreId,
  type ActiveContest,
  type ApiError,
  type CollectionSummary,
  type CreateCollectionRequest,
  type MediaResponse,
  type MediaVariants,
} from '@encre-et-plume/shared';
import { createCollection, getActiveContest } from '../../lib/api';
import { XIcon } from '../icons';
import GenreChip from '../GenreChip';
import GenreSuggestInput from '../GenreSuggestInput';
import OnBrandSelect from '../form/OnBrandSelect';
import HashtagChipsInput from '../form/HashtagChipsInput';
import UploadControl from '../UploadControl';
import { COVER_FRAME_HEIGHT } from '../../lib/cover';
import SoutienFields, { EMPTY_SOUTIEN, soutienToRequest, type SoutienValue } from '../creer/SoutienFields';
import './collections.css';
import Parts from '../Parts';

function focusTrap(e: React.KeyboardEvent, dialogRef: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !dialogRef.current) return;
  const focusable = Array.from(
    dialogRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// Redesign form idiom (P18/P20): 10px tracked uppercase labels, --surface2 inputs, 12px buttons.
const label: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  display: 'block',
  marginBottom: 6,
};
const inputStyle: React.CSSProperties = {
  width: '100%',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '10px 12px',
  fontSize: 13,
  fontFamily: 'inherit',
  background: 'var(--surface2)',
  color: 'var(--ink)',
  boxSizing: 'border-box',
};
// OnBrandSelect triggers read as the same --surface2 field as the inputs (P18 « Catégorie »).
const selectStyle: React.CSSProperties = { background: 'var(--surface2)', padding: '10px 12px', fontSize: 13, fontWeight: 400 };
const footerBtn: React.CSSProperties = { fontSize: 12, padding: '9px 14px' };
const field = { marginBottom: 14 };
const errText: React.CSSProperties = { fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: '8px 0 0' };

export default function NewCollectionForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (summary: CollectionSummary) => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'new-collection-title';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [genres, setGenres] = useState<string[]>([]); // canonical FR labels
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [coverMediaId, setCoverMediaId] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [contest, setContest] = useState<ActiveContest | null>(null);
  const [contestId, setContestId] = useState('');
  const [soutien, setSoutien] = useState<SoutienValue>(EMPTY_SOUTIEN);

  const [errors, setErrors] = useState<{ title?: string }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    getActiveContest()
      .then((c) => !cancelled && setContest(c))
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

  async function handleSubmit() {
    if (pending) return;
    if (!title.trim()) {
      setErrors({ title: 'Un titre est requis' });
      return;
    }
    setErrors({});
    setServerError(null);

    const genreIds = genres.map((g) => resolveGenreId(g)).filter((id): id is string => !!id);

    const body: CreateCollectionRequest = {
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(genreIds.length ? { genres: genreIds } : {}),
      ...(hashtags.length ? { hashtags } : {}),
      ...(coverMediaId ? { cover: { mediaId: coverMediaId } } : {}),
      ...(contestId ? { contestId } : {}),
      ...soutienToRequest(soutien),
    };

    setPending(true);
    try {
      const created = await createCollection(body);
      onCreated(created);
      onClose();
    } catch (err) {
      setServerError((err as ApiError).message ?? 'Une erreur est survenue. Réessayez.');
    } finally {
      setPending(false);
    }
  }

  // Portal to <body> so the overlay escapes any transformed/positioned ancestor stacking context
  // (the illustration detail page, and — when nested — ManageCollectionsModal) and sits above the
  // z-index:50 navbar. z-index 100 keeps a clear margin over it.
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        background: 'rgba(22,19,15,.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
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
        style={{
          width: 520,
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - 48px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: 'var(--surface)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
        }}
      >
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 11, padding: '12px 15px', borderBottom: '2px solid var(--ink)' }}>
          <h2 id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 400, textTransform: 'uppercase', margin: 0, lineHeight: 1 }}>
            ＋ Nouvelle collection
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 4, display: 'inline-flex' }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: 15 }}>
          {/* Titre */}
          <div style={field}>
            <label htmlFor="new-collection-title-input" style={label}>
              Titre
            </label>
            <input
              id="new-collection-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="« Carnet d’Encre »"
              style={inputStyle}
              aria-invalid={!!errors.title}
              aria-label="Titre"
            />
            {errors.title && (
              <p role="alert" style={errText}>
                {errors.title}
              </p>
            )}
          </div>

          {/* Description */}
          <div style={field}>
            <label htmlFor="new-collection-desc" style={label}>
              Description
            </label>
            <textarea
              id="new-collection-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Décrivez cette collection…"
              style={{ ...inputStyle, resize: 'vertical' }}
            />
          </div>

          {/* Genres */}
          <div style={field}>
            <span style={label} id="new-collection-genres-label">
              Genres
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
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
          </div>

          {/* Hashtags (F-22) */}
          <div style={field}>
            <span style={label}>Hashtags</span>
            <HashtagChipsInput value={hashtags} onChange={setHashtags} ariaLabel="Hashtags" />
          </div>

          {/* Couverture (CS-2 / F-10) — the drop box matches the œuvre-cover frame height (FE-10). */}
          <div style={field}>
            <UploadControl
              kind="cover"
              label="Déposez la couverture"
              frameHeight={COVER_FRAME_HEIGHT}
              onBusyChange={setCoverBusy}
              onUploaded={(m: MediaResponse) => setCoverMediaId(m.id)}
            />
          </div>

          {/* Lié à un concours */}
          <div style={field}>
            <label htmlFor="new-collection-contest" style={label}>
              Lié à un concours
            </label>
            <OnBrandSelect
              id="new-collection-contest"
              style={selectStyle}
              value={contestId}
              onChange={(e) => setContestId(e.target.value)}
              aria-label="Lié à un concours"
            >
              <option value="">Aucun concours</option>
              {contest && (
                <option value={contest.id}>
                  {contest.category} : {contest.title}
                </option>
              )}
            </OnBrandSelect>
            {!contest && (
              <p style={{ fontSize: 12, color: 'var(--muted2)', margin: '6px 0 0' }}>Aucun concours ouvert</p>
            )}
          </div>

          {/* Soutien · optionnel — shared SoutienFields (same style as the illustration soutien block). */}
          <fieldset style={{ border: 'none', borderTop: '1px solid var(--line)', padding: '14px 0 0', margin: '0 0 14px' }}>
            <legend style={{ fontSize: 13, fontWeight: 700, padding: '0 8px 0 0' }}>
              <Parts items={['Soutien', <span key="opt" style={{ color: 'var(--red-text)' }}>optionnel</span>]} />
            </legend>
            <SoutienFields value={soutien} onChange={setSoutien} />
          </fieldset>

          {serverError && (
            <p role="alert" style={{ ...errText, marginTop: 0 }}>
              {serverError}
            </p>
          )}
        </div>

        <div style={{ flex: 'none', display: 'flex', justifyContent: 'flex-end', gap: 9, padding: '12px 15px', borderTop: '2px solid var(--ink)', background: 'var(--surface2)' }}>
          <button type="button" onClick={onClose} className="ep-btn-secondary ep-tap44" style={footerBtn}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={pending || coverBusy}
            className="ep-btn-primary ep-tap44"
            style={footerBtn}
          >
            {pending ? 'Création…' : 'Créer la collection'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
