'use client';

// DR-5 Round 2 — debounced search bar. Redesign P6 "⌕ Titre, artiste, tag…": one box covers the
// three. Plain text auto-applies as `q` (title/artist) ~350ms after the last keystroke, no submit
// button; a trailing `#word` token is a hashtag (F-22): Enter / space / comma commits it through
// `onAddTag` (the AND-matched `tags` facet) and drops it from the box. Resyncs when the value
// changes externally (back/forward nav, reset).
import { useEffect, useRef, useState } from 'react';
import { normalizeHashtag } from '@encre-et-plume/shared';
import { SearchIcon } from '../icons';

const SEARCH_DEBOUNCE_MS = 350;
const LABEL = 'Titre, artiste, tag…';
const TAG_TOKEN = /(?:^|\s)#(\S*)$/;

/** Split the box into the free-text query and a trailing `#tag` token still being typed. */
function splitTag(text: string): { q: string; tag: string | null } {
  const m = text.match(TAG_TOKEN);
  return m ? { q: text.slice(0, m.index).trim(), tag: m[1] } : { q: text.trim(), tag: null };
}

export default function GallerySearchInput({
  value,
  onChange,
  onAddTag,
}: {
  value: string;
  onChange: (q: string | undefined) => void;
  onAddTag?: (tag: string) => void;
}) {
  const [text, setText] = useState(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setText(value);
  }, [value]);

  useEffect(() => {
    // A trailing `#…` token is a hashtag in progress — it never becomes part of the free-text `q`.
    const typed = onAddTag ? splitTag(text).q : text.trim();
    const id = setTimeout(() => {
      const q = typed || undefined;
      if (q !== (value || undefined)) onChangeRef.current(q);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!onAddTag || (e.key !== 'Enter' && e.key !== ' ' && e.key !== ',')) return;
    const { q, tag } = splitTag(text);
    if (tag === null) return;
    e.preventDefault();
    const normalized = normalizeHashtag(tag);
    if (normalized) onAddTag(normalized);
    setText(q);
  }

  return (
    <div
      className="ep-gal-search"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        fontSize: 12,
        color: 'var(--muted2)',
        background: 'var(--surface)',
        border: '1px solid var(--line)',
        borderRadius: 4,
        padding: '0 12px',
        boxSizing: 'border-box',
      }}
    >
      <SearchIcon size={12} />
      <input
        aria-label={LABEL}
        placeholder={LABEL}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        style={{ border: 'none', background: 'none', outline: 'none', width: '100%', padding: '8px 0', font: 'inherit', fontSize: 12, color: 'var(--ink)' }}
      />
    </div>
  );
}
