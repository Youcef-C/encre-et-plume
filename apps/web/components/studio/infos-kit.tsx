'use client';

// Studio · Infos — the pieces 5C « La fiche publique » and 5E « La fiche du chapitre » share: the
// debounced autosave (with the unmount flush), the field box, the tag editor, the cover column and the
// aside cards. Redesign « Studio - Directions » sections 5c / 5e.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { HASHTAGS_MAX_COUNT, MAX_UPLOAD_BYTES, UPLOAD_ALLOWED_CONTENT_TYPES } from '@encre-et-plume/shared';
import Link from 'next/link';
import GenreSuggestInput from '../GenreSuggestInput';
import { CheckIcon, XIcon } from '../icons';
import { coverStyle } from '../../lib/cover';
import { uploadMediaFile } from '../../lib/attachmentUpload';
import './infos.css';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function errorText(e: unknown): string {
  const m = (e as { message?: unknown })?.message;
  if (typeof m === 'string' && m) return m;
  if (Array.isArray(m) && typeof m[0] === 'string') return m[0];
  return "L'enregistrement a échoué. Réessayez.";
}

/**
 * Field-level autosave: deltas accumulate, one PATCH per settled 600 ms burst; « Enregistrer » flushes
 * now. Leaving the tab (or switching chapter) unmounts the sheet — the cleanup runs the SAME flush so an
 * edit typed inside the debounce window is never lost (the CardModal R7-2 data-loss class), and an
 * empty delta is a no-op so a debounce that already fired cannot double-save.
 */
export function useAutosave<T extends object>(send: (delta: T) => Promise<unknown>) {
  const [state, setState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Partial<T>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  const flush = useCallback(async () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const delta = pending.current;
    pending.current = {};
    if (Object.keys(delta).length === 0) return;
    setState('saving');
    try {
      await sendRef.current(delta as T);
      setError(null);
      setState('saved');
    } catch (e) {
      setError(errorText(e));
      setState('error');
    }
  }, []);

  const schedule = useCallback(
    (delta: Partial<T>) => {
      pending.current = { ...pending.current, ...delta };
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 600);
    },
    [flush],
  );

  const saveNow = useCallback(
    (delta: Partial<T>) => {
      pending.current = { ...pending.current, ...delta };
      return flush();
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) void flush();
    },
    [flush],
  );

  return { state, error, schedule, flush, saveNow };
}

/** The transient readout beside « Enregistrer » (the redesign draws no indicator; kept from CS-2). */
export function SaveStatus({ state, error }: { state: SaveState; error: string | null }) {
  if (state === 'error') {
    return (
      <span role="alert" style={{ fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
        {error}
      </span>
    );
  }
  return (
    <span aria-live="polite" style={{ fontSize: 12, color: 'var(--muted2)' }}>
      {state === 'saving' && 'Enregistrement…'}
      {state === 'saved' && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          Enregistré
          <CheckIcon size={12} />
        </span>
      )}
    </span>
  );
}

// ── Field ──────────────────────────────────────────────────────────────────

/** The redesign's input box: 1px line, surface2, 4px, 10px 12px, 13px. */
export const fieldBox: CSSProperties = {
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

/** Select trigger restyled as the field box (« Seinen ▾ »). */
export const selectStyle: CSSProperties = { ...fieldBox, fontWeight: 400, justifyContent: 'flex-start' };

/** Studio 5E: a chapter résumé shorter than this blocks publishing (« 120 minimum »). */
export const CHAPTER_RESUME_MIN = 120;

export const hintText: CSSProperties = { fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 };

export function Field({ label, htmlFor, hint, children, gap = 6 }: { label: ReactNode; htmlFor?: string; hint?: ReactNode; children: ReactNode; gap?: number }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap, minWidth: 0 }}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="ep-label" style={{ marginBottom: 0 }}>
          {label}
        </label>
      ) : (
        <div className="ep-label" style={{ marginBottom: 0 }}>
          {label}
        </div>
      )}
      {children}
      {hint && <div style={hintText}>{hint}</div>}
    </div>
  );
}

// ── Tags (vocabulary-backed, F-20) ──────────────────────────────────────────

const chip: CSSProperties = { fontSize: 12, fontWeight: 700, background: 'var(--chip)', padding: '6px 11px', display: 'inline-flex', alignItems: 'center', gap: 6 };

/** « Étiquettes » — grey chips + « ＋ ajouter ». Entry goes through the F-20 vocabulary (never free text). */
export function TagEditor({ tags, onChange, readOnly, label }: { tags: string[]; onChange: (next: string[]) => void; readOnly: boolean; label: string }) {
  const [adding, setAdding] = useState(false);
  const add = (fr: string) => {
    const tag = fr.toLowerCase();
    if (!tags.includes(tag) && tags.length < HASHTAGS_MAX_COUNT) onChange([...tags, tag]);
  };
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
      {tags.map((t) => (
        <span key={t} style={chip}>
          {t}
          {!readOnly && (
            <button type="button" className="ep-infos-chip-x" aria-label={`Retirer ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
              <XIcon size={11} />
            </button>
          )}
        </span>
      ))}
      {!readOnly &&
        (adding ? (
          <GenreSuggestInput ariaLabel={label} placeholder="Genre, thème…" onAdd={add} onCancel={() => setAdding(false)} />
        ) : (
          tags.length < HASHTAGS_MAX_COUNT && (
            <button type="button" className="ep-infos-add" onClick={() => setAdding(true)}>
              ＋ ajouter
            </button>
          )
        ))}
    </div>
  );
}

// ── Cover column ────────────────────────────────────────────────────────────

const COVER_TYPES = new Set<string>(UPLOAD_ALLOWED_CONTENT_TYPES);

/** The hatched 3:4 frame + one button that uploads a `cover` media (F-10, direct-to-storage). */
export function CoverColumn({
  url,
  width,
  alt,
  buttonLabel,
  hint,
  missingFlag,
  readOnly,
  onUploaded,
}: {
  url: string | null;
  width: number;
  alt: string;
  buttonLabel: string;
  hint: ReactNode;
  missingFlag?: boolean;
  readOnly: boolean;
  onUploaded: (mediaId: string) => Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File) {
    if (!COVER_TYPES.has(file.type)) return setError('Format non pris en charge (JPEG, PNG, WebP, AVIF)');
    if (file.size > MAX_UPLOAD_BYTES) return setError(`Fichier trop volumineux (max ${Math.round(MAX_UPLOAD_BYTES / 1_048_576)} Mo)`);
    setError(null);
    setBusy(true);
    try {
      await onUploaded(await uploadMediaFile(file, { kind: 'cover' }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ep-infos-cover" style={{ width, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ aspectRatio: '3 / 4', border: '1px solid var(--line)', position: 'relative', overflow: 'hidden', ...coverStyle('', null) }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- plain <img> + CDN (F-10), no next/image */}
        {url && <img src={url} alt={alt} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
        {missingFlag && !url && (
          <span style={{ position: 'absolute', top: 0, left: 0, background: 'var(--red)', color: '#fff', fontSize: 9, fontWeight: 700, padding: '3px 7px' }}>
            MANQUANTE
          </span>
        )}
      </div>
      {!readOnly && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept={UPLOAD_ALLOWED_CONTENT_TYPES.join(',')}
            aria-label={`Fichier : ${alt}`}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void pick(f);
            }}
          />
          <button type="button" className="ep-btn-secondary ep-infos-tap" disabled={busy} onClick={() => inputRef.current?.click()} style={{ fontSize: 11, padding: 7 }}>
            {busy ? 'Import…' : buttonLabel}
          </button>
        </>
      )}
      {error ? (
        <span role="alert" style={{ fontSize: 11, color: 'var(--red-text)', fontWeight: 700, textAlign: 'center' }}>
          {error}
        </span>
      ) : (
        <span style={{ ...hintText, lineHeight: 1.4, textAlign: 'center' }}>{hint}</span>
      )}
    </div>
  );
}

// ── Aside cards ─────────────────────────────────────────────────────────────

export const asideCard: CSSProperties = { background: 'var(--surface)', borderRadius: 4, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 };
/** The dark card (Visibilité / Bloque la publication) = the Studio bar's colours in both themes. */
export const darkCard: CSSProperties = { background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 16, display: 'flex', flexDirection: 'column', gap: 11 };
export const darkMuted = 'color-mix(in srgb, var(--bar-text) 70%, transparent)';
export const asideHead: CSSProperties = { fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 };

export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)', margin: 0 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <dt>{k}</dt>
          <dd style={{ margin: 0, fontWeight: 700, color: 'var(--ink)', textAlign: 'right', overflowWrap: 'anywhere' }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Vocabulary labels ───────────────────────────────────────────────────────

/** Work.audienceRating → the long label the selects show (« 16 ans et plus »). */
export function audienceLabel(rating: string): string {
  const n = /^(\d+)\+$/.exec(rating)?.[1];
  return n ? `${n} ans et plus` : rating;
}

/** PROJECT_RHYTHMS label → the one-word form the « Hérité de l'œuvre » card shows. */
export const RHYTHM_SHORT: Record<string, string> = {
  'Un chapitre par semaine': 'Hebdomadaire',
  'Un chapitre toutes les deux semaines': 'Bimensuel',
  'Un chapitre par mois': 'Mensuel',
  Irrégulier: 'Irrégulier',
};

/** « ‹ Retour aux planches » at the top of both fiches (owner 2026-12-13): back to the strip, same chapter. */
export function BackToPlanches({ slug, chapterNumber, novel }: { slug: string; chapterNumber: number | null; novel: boolean }) {
  return (
    <Link href={chapterNumber === null ? `/projet/${slug}` : `/projet/${slug}?ch=${chapterNumber}`} className="ep-infos-back">
      ‹ Retour aux {novel ? 'chapitres' : 'planches'}
    </Link>
  );
}

/** The Infos tab link for 5C (`view` omitted) or 5E (`view=chapitre`), keeping the chapter in the URL. */
export function infosHref(slug: string, view: 'oeuvre' | 'chapitre', chapterNumber: number | null): string {
  const qs = new URLSearchParams({ tab: 'infos' });
  if (view === 'chapitre') qs.set('view', 'chapitre');
  if (chapterNumber !== null) qs.set('ch', String(chapterNumber));
  return `/projet/${slug}?${qs.toString()}`;
}
