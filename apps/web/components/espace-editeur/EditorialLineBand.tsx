'use client';

// Task 33 — « Votre ligne éditoriale », the genres and tags the radar's « ligne éditoriale » score reads. The redesign
// does not draw it: a compact hairline row of the radar card, with the shared GenreChip + GenreSuggestInput (F-20).
// While the publisher has not set a line the radar reads their profile tags, so the band shows those, with a note.
// `editing` is owned by the radar so a row's « À définir » can open the editor too.
import { useState } from 'react';
import { EDITORIAL_LINE_MAX, type EditorialLineDto } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import GenreChip from '../GenreChip';
import GenreSuggestInput from '../GenreSuggestInput';
import { useReadOnly } from '../../lib/viewAs';

const NOTE = 'Repris de vos étiquettes de profil, à ajuster.';
const chipList = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, listStyle: 'none', margin: 0, padding: 0, flex: '1 1 240px', minWidth: 0 } as const;
const line100 = { flexBasis: '100%', margin: 0, fontSize: 12 } as const;
const noop = () => {};

function Editor({ initial, fromProfile, onCancel, onSaved }: { initial: string[]; fromProfile: boolean; onCancel: () => void; onSaved: (l: EditorialLineDto) => void }) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { lock } = useReadOnly();
  const save = async () => {
    setSaving(true);
    setFailed(false);
    try {
      onSaved(await api.setEditorialLine(draft));
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <>
      <ul aria-label="Genres et étiquettes" style={chipList}>
        {draft.map((t) => (
          <li key={t}>
            <GenreChip label={t} onRemove={() => setDraft((d) => d.filter((x) => x !== t))} />
          </li>
        ))}
        {draft.length < EDITORIAL_LINE_MAX && (
          <li>
            {/* Blur and Escape only clear the field here: the editor closes on « Annuler » or « Enregistrer ». */}
            <GenreSuggestInput
              ariaLabel="Ajouter un genre ou une étiquette"
              placeholder="Genre, étiquette…"
              onAdd={(t) => setDraft((d) => (d.includes(t) ? d : [...d, t]))}
              onCancel={noop}
              onRemoveLast={() => setDraft((d) => d.slice(0, -1))}
            />
          </li>
        )}
      </ul>
      {fromProfile && <p style={{ ...line100, color: 'var(--muted)' }}>{NOTE}</p>}
      {failed && <p role="alert" style={{ ...line100, color: 'var(--red-text)', fontWeight: 700 }}>Impossible d&apos;enregistrer votre ligne éditoriale.</p>}
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="ep-btn-secondary ed-tap" onClick={onCancel} disabled={saving}>Annuler</button>
        <button type="button" className="ep-btn-primary ed-tap" onClick={() => void save()} disabled={saving} {...lock} aria-busy={saving}>Enregistrer</button>
      </span>
    </>
  );
}

export default function EditorialLineBand({ editing, onEditingChange, onSaved }: { editing: boolean; onEditingChange: (on: boolean) => void; onSaved: () => void }) {
  const feed = useFetchState(api.getEditorialLine, []);
  const [line, setLine] = useOverride(feed.data);
  const { lock } = useReadOnly(); // « Voir en tant que »
  // A line that could not be read still opens on « À définir » (T33 #1): an empty editor under an error line.
  const unread = !line && feed.state === 'error' && editing;
  // ponytail: nothing until loaded, and nothing on a terminal error until the editor is asked for.
  if (!line && !unread) return null;
  const fromProfile = !!line && !line.tags.length && line.profileTags.length > 0;
  const shown = !line ? [] : fromProfile ? line.profileTags : line.tags;
  return (
    <section aria-labelledby="el-title" style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 12px' }}>
      <h3 id="el-title" style={{ margin: 0, fontSize: 11, fontWeight: 700, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted)' }}>
        Votre ligne éditoriale
      </h3>
      {unread && <p role="alert" style={{ ...line100, color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger votre ligne éditoriale.</p>}
      {editing ? (
        <Editor
          initial={shown}
          fromProfile={fromProfile}
          onCancel={() => onEditingChange(false)}
          onSaved={(l) => {
            setLine(l);
            onEditingChange(false);
            onSaved();
          }}
        />
      ) : (
        <>
          {shown.length ? (
            <ul aria-label="Genres et étiquettes" style={chipList}>
              {shown.map((t) => <li key={t}><GenreChip label={t} /></li>)}
            </ul>
          ) : (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', flex: '1 1 240px' }}>Définissez votre ligne éditoriale pour voir la compatibilité des talents.</p>
          )}
          <button type="button" className="ep-btn-secondary ed-tap" onClick={() => onEditingChange(true)} {...lock} style={{ padding: '6px 12px', fontSize: 12 }}>
            Modifier
          </button>
          {fromProfile && <p style={{ ...line100, color: 'var(--muted)' }}>{NOTE}</p>}
        </>
      )}
    </section>
  );
}
