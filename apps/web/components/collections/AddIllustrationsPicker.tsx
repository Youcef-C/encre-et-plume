'use client';

// DR-12 iter2 (FE-11, D18) — multi-select "＋ Ajouter des illustrations" picker. Replaces round-1's
// one-at-a-time inline add rows. On-brand focus-trapped dialog (reuses the NewCollectionForm pattern:
// role=dialog, aria-modal, Esc/overlay close, focus returns to the trigger). Rows are the artist's
// own illustrations NOT already members (passed in already filtered). Confirm POSTs one membership
// per selected id (the round-1 endpoint) and commits the LAST returned CollectionDetail.
// Redesign P20 « Gérer les illustrations »: "Ajouter des illustrations" panel — a "Chercher dans mes
// illustrations" filter (client-side, over the rows already loaded), a 4-column grid of square tiles
// (each an on-brand checkbox; selected = red outline), "N sélectionnées · …" and Annuler / Ajouter.
// Titles stay under the tiles (placeholders all look alike without them).
import { useEffect, useRef, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import { useRouter } from 'next/navigation';
import type { ApiError, CollectionDetail, GalleryIllustrationCard } from '@encre-et-plume/shared';
import { addCollectionIllustration } from '../../lib/api';
import { coverStyle } from '../../lib/cover';
import { SearchIcon, XIcon } from '../icons';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import './collections.css';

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

const footerBtn: React.CSSProperties = { fontSize: 12, padding: '9px 14px' };

export default function AddIllustrationsPicker({
  collectionId,
  illustrations,
  onClose,
  onCommitted,
}: {
  collectionId: string;
  illustrations: GalleryIllustrationCard[];
  onClose: () => void;
  onCommitted: (detail: CollectionDetail) => void;
}) {
  const router = useRouter();
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleId = 'add-illustrations-title';

  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? illustrations.filter((m) => m.title.toLowerCase().includes(q)) : illustrations;
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Remember the trigger so focus returns to it on close.
    triggerRef.current = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
  }, []);

  function close() {
    onClose();
    triggerRef.current?.focus?.();
  }

  function toggle(id: string) {
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  // Add an illustration that isn't on the platform yet: open the "Nouveau projet" wizard on the
  // Illustration branch with THIS collection preselected, so the newly published illustration lands
  // as a member (CS-1: the publish flow now lives inside /creer).
  function publishNew() {
    router.push(`/creer?type=illustration&collection=${encodeURIComponent(collectionId)}`);
  }

  async function confirm() {
    if (posting || selected.length === 0) return;
    setPosting(true);
    setError(null);
    try {
      let last: CollectionDetail | null = null;
      // Sequential POSTs (each returns the fresh detail — commit the last, no extra re-fetch).
      for (const id of selected) {
        last = await addCollectionIllustration(collectionId, id);
      }
      if (last) onCommitted(last);
      close();
    } catch (err) {
      setError((err as ApiError).message ?? 'Impossible d’ajouter les illustrations. Réessayez.');
      setPosting(false);
    }
  }

  return (
    <div
      onClick={close}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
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
            close();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={{ width: 360, maxWidth: '100%', maxHeight: 'calc(100dvh - 48px)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', border: '1px solid var(--ink)', borderRadius: 4, overflow: 'hidden' }}
      >
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 11, padding: '12px 15px', borderBottom: '2px solid var(--ink)' }}>
          <h2 id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 400, textTransform: 'uppercase', margin: 0, lineHeight: 1 }}>
            Ajouter des illustrations
          </h2>
          <button type="button" onClick={close} aria-label="Fermer" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 4, display: 'inline-flex' }}>
            <XIcon size={14} />
          </button>
        </div>

        {/* flex:1 + minHeight:0 make this the scroll container (else a long list overflows the dialog,
            pushing the footer off-screen and leaving lower rows unreachable — QA-found bug). */}
        <div style={{ flex: 1, minHeight: 0, padding: 15, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, border: '1px solid var(--line)', background: 'var(--surface2)', borderRadius: 4, padding: '0 11px', color: 'var(--muted2)' }}>
            <SearchIcon size={12} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Chercher dans mes illustrations"
              aria-label="Chercher dans mes illustrations"
              style={{ flex: 1, minWidth: 0, border: 'none', background: 'none', outline: 'none', padding: '9px 0', font: 'inherit', fontSize: 12, color: 'var(--ink)' }}
            />
          </label>

          {/* Create-and-add: publish a brand-new illustration straight into this collection. */}
          <button type="button" onClick={publishNew} className="ep-btn-secondary ep-tap44" style={{ ...footerBtn, width: '100%', borderStyle: 'dashed' }}>
            ＋ Publier une nouvelle illustration
          </button>

          {illustrations.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--muted2)', margin: 0 }}>Aucune autre illustration à ajouter.</p>
          ) : shown.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--muted2)', margin: 0 }}>Aucun résultat</p>
          ) : (
            <ul className="ep-pick-grid" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {shown.map((m) => {
                const on = selected.includes(m.id);
                return (
                  <li key={m.id} style={{ minWidth: 0 }}>
                    {/* The tile IS the checkbox's label: clicking anywhere toggles it; the box sits
                        top-right like the redesign's check badge. */}
                    <label className="ep-pick-tile" style={{ display: 'block', cursor: 'pointer' }}>
                      <span
                        className="ep-pick-thumb"
                        style={{ position: 'relative', display: 'block', aspectRatio: '1', border: `1px solid ${on ? 'var(--red)' : 'var(--line)'}`, borderRadius: 4, ...coverStyle(m.id, m.thumbnail) }}
                      >
                        <span style={{ position: 'absolute', top: 4, right: 4, display: 'flex' }}>
                          <OnBrandCheckbox checked={on} onChange={() => toggle(m.id)} size={16} />
                        </span>
                      </span>
                      <b style={{ display: 'block', paddingTop: 4, fontSize: 11, lineHeight: 1.25, overflowWrap: 'anywhere' }}>{m.title}</b>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {selected.length > 0 && (
            <p style={{ fontSize: 11, color: 'var(--muted2)', margin: 0 }}>
              {selected.length === 1
                ? '1 sélectionnée : elle sera ajoutée à la fin de la collection.'
                : `${selected.length} sélectionnées : elles seront ajoutées à la fin de la collection.`}
            </p>
          )}
          {error && <p role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: 0 }}>{error}</p>}
        </div>

        <div style={{ flex: 'none', display: 'flex', justifyContent: 'flex-end', gap: 9, padding: '12px 15px', borderTop: '2px solid var(--ink)', background: 'var(--surface2)' }}>
          <button type="button" onClick={close} disabled={posting} className="ep-btn-secondary ep-tap44" style={footerBtn}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={selected.length === 0 || posting}
            className="ep-btn-primary ep-tap44"
            style={footerBtn}
          >
            {posting ? 'Ajout…' : 'Ajouter'}
          </button>
        </div>
      </div>
    </div>
  );
}
