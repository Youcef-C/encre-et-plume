'use client';

// P22 « Modifier la vitrine », the edit the redesign's menu opens (« Remplacer un emplacement », « Retirer de la
// vitrine »). Not drawn as a dialog: the redesign's dialog shell (modalShell) with the menu's three slots. A slot is
// replaced from a catalogue search (series formats); « Enregistrer » sends the complete set (PUT /editeur/vitrine).
// Task 23: each result is one ~52px row (thumbnail, bold title, genre and chapters, 18+ / Complet badges, « Ajouter » or
// « Ajouté »), in a list that scrolls inside the dialog; one live region reads the search state (searching, the count,
// « Aucun résultat », or the failure).
import { useEffect, useId, useRef, useState } from 'react';
import { EDITOR_VITRINE_SLOTS, type CatalogWorkCard, type EditorVitrineResponse, type EditorVitrineSlot } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { EMPTY_FILTERS, filtersToQuery } from '../../lib/catalog';
import { coverStyle } from '../../lib/cover';
import { useScrollLock } from '../../lib/useScrollLock';
import { CheckIcon } from '../icons';
import Parts from '../Parts';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';
import { useReadOnly } from '../../lib/viewAs';

const ORDINALS = ['1ᵉʳ', '2ᵉ', '3ᵉ'];
const RESULTS = 8;
const badge = { fontSize: 10, fontWeight: 700, lineHeight: 1.4, padding: '0 5px', border: '1px solid currentColor', borderRadius: 4 } as const;
const hint = { margin: 0, fontSize: 12, color: 'var(--muted)' } as const;

export default function VitrineModal({ initial, onClose, onSaved }: { initial: EditorVitrineSlot[]; onClose: () => void; onSaved: (r: EditorVitrineResponse) => void }) {
  useScrollLock();
  const { lock } = useReadOnly(); // Task 25
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<(EditorVitrineSlot | null)[]>(Array.from({ length: EDITOR_VITRINE_SLOTS }, (_, i) => initial[i] ?? null));
  const [picking, setPicking] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CatalogWorkCard[] | null>(null); // null: nothing searched yet
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  // Debounced search: series formats only, like the hub's « À repérer » list.
  useEffect(() => {
    setResults(null);
    setSearchFailed(false);
    setSearching(picking !== null && !!q.trim());
    if (picking === null || !q.trim()) return;
    let live = true;
    const t = setTimeout(() => {
      api
        .getCatalog(filtersToQuery({ ...EMPTY_FILTERS, q: q.trim(), format: ['Manga', 'One-shot', 'Roman'] }))
        .then((r) => live && setResults(r.items))
        .catch(() => live && setSearchFailed(true))
        .finally(() => live && setSearching(false));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, picking]);

  const shown = results?.slice(0, RESULTS) ?? [];
  // One live region, mounted empty with the search field, whose text changes (never remounted, so each state is read).
  const status = searching
    ? 'Recherche…'
    : searchFailed
      ? 'Impossible de charger les résultats.'
      : results === null
        ? ''
        : shown.length === 0
          ? 'Aucun résultat'
          : `${shown.length} résultat${shown.length > 1 ? 's' : ''}`;
  const placed = new Set(slots.filter((s): s is EditorVitrineSlot => !!s).map((s) => s.workId));
  const place = (w: CatalogWorkCard) => {
    setSlots((cur) => cur.map((s, i) => (i === picking ? { workId: w.id, slug: w.slug, title: w.title, cover: w.cover } : s)));
    setPicking(null);
    setQ('');
  };

  async function save() {
    setPending(true);
    setError(null);
    try {
      onSaved(await api.setMyVitrine(slots.filter((s): s is EditorVitrineSlot => !!s).map((s) => s.workId)));
    } catch (e) {
      setError(apiErrorMessage(e, 'La vitrine n’a pas été enregistrée. Réessayez.'));
      setPending(false);
    }
  }

  return (
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={panelStyle(420)}
      >
        <ModalHeader id={`${id}-t`} title="Modifier la vitrine" onClose={onClose} />
        <div style={bodyStyle}>
          <span style={sectionLabel}>Trois emplacements</span>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0 }}>
            {slots.map((s, i) => (
              <li key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
                <span style={{ fontSize: 11, color: 'var(--muted2)', minWidth: 24 }}>{ORDINALS[i]}</span>
                <span style={{ fontSize: 13, flex: '1 1 140px', minWidth: 0, overflowWrap: 'anywhere', color: s ? 'var(--ink)' : 'var(--muted2)', fontWeight: s ? 700 : 400 }}>
                  {s ? s.title : 'Emplacement libre'}
                </span>
                <button type="button" className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }} aria-label={`Remplacer le ${ORDINALS[i]} emplacement`} aria-expanded={picking === i} onClick={() => { setPicking(picking === i ? null : i); setQ(''); }}>
                  Remplacer
                </button>
                {s && (
                  <button type="button" className="ep-btn-danger-outline" style={{ fontSize: 12, padding: '6px 10px', minHeight: 36 }} aria-label={`Retirer ${s.title} de la vitrine`} onClick={() => setSlots((cur) => cur.map((x, j) => (j === i ? null : x)))}>
                    Retirer
                  </button>
                )}
                {picking === i && (
                  <div style={{ flex: '1 1 100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label htmlFor={`${id}-q`} style={sectionLabel}>Chercher une série</label>
                    <input id={`${id}-q`} className="ep-input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: '8px 10px' }} />
                    <p role="status" style={{ ...hint, color: searchFailed ? 'var(--red-text)' : hint.color, fontWeight: searchFailed ? 700 : undefined }}>
                      {status}
                    </p>
                    {!searching && shown.length > 0 && (
                      <ul aria-label="Résultats de la recherche" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 286, overflowY: 'auto', overscrollBehavior: 'contain', border: '1px solid var(--line)', borderRadius: 4 }}>
                        {shown.map((w, k) => (
                          <li key={w.id} className="ep-row-hover" style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 52, padding: '4px 10px', borderTop: k ? '1px solid var(--line)' : undefined }}>
                            {/* ponytail: an 18+ cover stays the placeholder here (no age check in the dialog); the badge says why. */}
                            <span aria-hidden="true" style={{ width: 30, height: 40, flex: 'none', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(w.id, w.is18plus ? null : w.cover) }} />
                            <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <b style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{w.title}</b>
                              <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11, color: 'var(--muted2)' }}>
                                <Parts peers items={[w.genre, <><b>{w.chapterCount}</b> chapitre{w.chapterCount > 1 ? 's' : ''}</>]} />
                                {w.is18plus && <span style={{ ...badge, color: 'var(--red-text)' }}>18+</span>}
                                {w.complete && <span style={{ ...badge, color: 'var(--ink)' }}>Complet</span>}
                              </span>
                            </span>
                            {placed.has(w.id) ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700, flex: 'none' }}>
                                <CheckIcon size={13} />
                                Ajouté
                              </span>
                            ) : (
                              <button type="button" className="ep-btn-compact ep-btn-compact--dark" style={{ minHeight: 44, flex: 'none' }} aria-label={`Ajouter ${w.title}`} onClick={() => place(w)}>
                                Ajouter
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
          <p style={{ margin: 0, fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>La vitrine apparaît dans le rail du catalogue.</p>
        </div>
        <div style={footerStyle}>
          {error && <p role="alert" style={{ ...errText, margin: 0, flex: '1 1 100%' }}>{error}</p>}
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>Annuler</button>
          <button type="button" onClick={() => void save()} disabled={pending} {...lock} aria-busy={pending} className="ep-btn-primary" style={footerBtn}>
            {pending ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </div>
    </div>
  );
}
