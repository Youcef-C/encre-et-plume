'use client';

import { useState } from 'react';
import { updateMyProfile } from '../lib/api';
import GenreSuggestInput from './GenreSuggestInput';
import GenreChip from './GenreChip';

// F-3 — Selectable tag cloud (Genres & affinités).
// Visitor: read-only chips (P8 redesign: flat grey chips). Owner: add via vocabulary picker, remove via ✕.
// F-20 — ＋ Ajouter is vocabulary-restricted (GenreSuggestInput), no free text.
// F-20 round 1b — dropped toggle/deselect semantics per user UX refinement: removed via a small ✕
// (GenreChip), identical to the "Recherche active" seeking picker (ProfilePageClient).
// Persists on each add/remove; `onChange` lets the page mirror the list (header chips, completeness).
type Props = { tags: string[]; isOwner: boolean; onChange?: (tags: string[]) => void };

export default function ProfileTags({ tags: initialTags, isOwner, onChange }: Props) {
  const [tags, setTags] = useState<string[]>(initialTags);
  const [addingTag, setAddingTag] = useState(false);

  // Visitor: static chips
  if (!isOwner) {
    if (tags.length === 0) return null;
    return (
      <div className="pp-aside-chips">
        {tags.map((tag) => (
          <span key={tag} className="pp-aside-chip">
            {tag}
          </span>
        ))}
      </div>
    );
  }

  async function persist(next: string[]) {
    setTags(next);
    onChange?.(next);
    await updateMyProfile({ tags: next }).catch(() => {});
  }

  async function handleAddTag(fr: string) {
    setAddingTag(false);
    // Case-insensitive dedup
    const already = tags.some((t) => t.toLowerCase() === fr.toLowerCase());
    if (already) return;
    await persist([...tags, fr]);
  }

  async function handleRemoveTag(tag: string) {
    await persist(tags.filter((t) => t !== tag));
  }

  // Owner: removable chips + add control
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
      {tags.map((tag) => (
        <GenreChip key={tag} label={tag} onRemove={() => void handleRemoveTag(tag)} />
      ))}

      {addingTag ? (
        <GenreSuggestInput
          ariaLabel="Nouveau genre"
          placeholder="Genre…"
          onCancel={() => setAddingTag(false)}
          onAdd={(fr) => void handleAddTag(fr)}
          onRemoveLast={() => tags.length > 0 && void handleRemoveTag(tags[tags.length - 1])}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAddingTag(true)}
          className="ep-btn-compact ep-btn-compact--ghost"
          style={{ borderStyle: 'dashed' }}
        >
          &#xFF0B; Ajouter
        </button>
      )}
    </div>
  );
}
