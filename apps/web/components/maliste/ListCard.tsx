'use client';

// DR-8 F4 — "Ma liste" card. Redesign P9b (Plateforme - Ecrans #p9b): hatched 3:4 cover with the ink ✕
// corner tag, bold 12px title, 10px « Ch. N sur M » / « Non commencé » line. The remove button is a
// sibling of the Link (not nested inside it) — a <button> inside an <a> is invalid HTML and breaks
// keyboard/AT behavior.
// DR-12: a saved Collection is a Work with format 'Illustration(s)' — it has no chapters, so it links to
// the Œuvre page (not the reader) and drops the chapter line.
import Link from 'next/link';
import type { ListItemDto } from '@encre-et-plume/shared';
import { WORK_FORMAT_ILLUSTRATIONS } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { XIcon } from '../icons';

/** The ink ✕ tag in the cover's top-right corner, shared by the three Ma liste cards. */
export function RemoveTag({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="ep-ml-remove">
      <span aria-hidden="true" className="ep-ml-remove-tag">
        <XIcon size={9} />
      </span>
    </button>
  );
}

export default function ListCard({
  item,
  onRemove,
}: {
  item: ListItemDto;
  onRemove: (slug: string) => void;
}) {
  const isCollection = item.format === WORK_FORMAT_ILLUSTRATIONS;
  const started = !isCollection && item.lastChapterNumber != null;
  const href = isCollection
    ? `/oeuvre/${item.slug}`
    : started
      ? `/lecteur/${item.slug}?chapitre=${item.lastChapterNumber}${item.page != null ? `&page=${item.page}` : ''}`
      : `/lecteur/${item.slug}`;

  return (
    <div className="ep-ml-card">
      <Link href={href} className="ep-ml-link">
        <div className="ep-ml-cover" role="img" aria-label={item.title} style={coverStyle(item.slug, item.cover)} />
        <b style={{ fontSize: 12 }}>{item.title}</b>
        {!isCollection && (
          <span style={{ fontSize: 10, color: 'var(--muted2)' }}>
            {started ? `Ch. ${item.lastChapterNumber} sur ${item.totalChapters}` : 'Non commencé'}
          </span>
        )}
      </Link>
      <RemoveTag label="Retirer de ma liste" onClick={() => onRemove(item.slug)} />
    </div>
  );
}
