import type { NewsCategory } from '@encre-et-plume/shared';
import { NEWS_CATEGORY_LABEL } from '../../lib/news';

/** Category badge: always carries its text (the category is never colour-only). */
export default function NewsBadge({ category }: { category: NewsCategory }) {
  return (
    <span
      style={{
        display: 'inline-block',
        background: 'var(--bar)',
        color: 'var(--bar-text)',
        borderRadius: 4,
        padding: '3px 10px',
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
      }}
    >
      {NEWS_CATEGORY_LABEL[category]}
    </span>
  );
}
