'use client';

// DR-4 FE-6 — right « Réactions » aside. Replica of the redesign P3: header with « Réduire »,
// reaction chips, « Commentaires · planche N », then the composer pinned at the bottom. The
// redesign's emoji chips (❤ 😮 😭 🔥) become the two real reactions the API has — ♥ chapter like
// and ★ work save (DR-9 useReaction toggles, no emojis per the UI rule). The comments are the chapter's
// PUB-2 thread.
import type { AccountSummary } from '@encre-et-plume/shared';
import { useReaction } from '../../lib/useReaction';
import { formatLikeCount } from '../../lib/home';
import { HeartIcon, StarIcon, CollapseLeftIcon } from '../icons';
import { asideHead, asideTitle } from './ChapterAside';
import Parts from '../Parts';
import CommentThread from '../comments/CommentThread';

type Props = {
  workSlug: string;
  chapterId: string;
  likeCount: number;
  favoriteCount: number;
  liked: boolean;
  saved: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  account: AccountSummary | null;
  /** « chapitre 3 » — what the comments are about. */
  chapterLabel?: string;
};

const chip = (active: boolean): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  fontWeight: 700,
  borderRadius: 4,
  padding: '6px 10px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  border: active ? '1px solid var(--red)' : '1px solid var(--bar-line)',
  background: active ? 'var(--red)' : 'transparent',
  color: active ? '#fff' : 'var(--rd-text)',
});

export default function ReactionsAside({ workSlug, chapterId, likeCount, favoriteCount, liked, saved, collapsed, onToggleCollapsed, account, chapterLabel }: Props) {
  const like = useReaction({ targetType: 'chapter', targetId: chapterId, kind: 'like', account, initialActive: liked, initialCount: likeCount });
  const save = useReaction({ targetType: 'work', targetId: workSlug, kind: 'save', account, initialActive: saved, initialCount: favoriteCount });

  if (collapsed) {
    return (
      <aside className="ep-reader-aside ep-rd-aside ep-rd-aside--right" style={{ width: 48, flex: 'none', padding: '14px 0' }}>
        <button
          type="button"
          className="ep-aside-rail-btn ep-rd-tap"
          onClick={onToggleCollapsed}
          aria-label="Développer"
          title="Développer"
          style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, width: '100%', background: 'none', border: 'none', color: 'var(--bar-text)', fontFamily: 'inherit' }}
        >
          <CollapseLeftIcon size={16} />
          <span className="ep-aside-rail-label" style={{ ...asideTitle, writingMode: 'vertical-rl', fontSize: 14, letterSpacing: '.08em' }}>
            Réactions
          </span>
        </button>
      </aside>
    );
  }

  return (
    <aside data-side="right" className="ep-reader-aside ep-rd-aside ep-rd-aside--right" style={{ width: 242, flex: 'none' }}>
      <div style={asideHead}>
        <span style={asideTitle}>Réactions</span>
        <button type="button" onClick={onToggleCollapsed} className="ep-rd-reduce ep-rd-tap">
          Réduire
        </button>
      </div>

      <div style={{ padding: '0 16px 12px', display: 'flex', gap: 7, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={like.toggle}
          aria-pressed={like.active}
          aria-label={like.active ? "Retirer le j'aime" : "J'aime"}
          className="ep-rd-tap"
          style={chip(like.active)}
        >
          <HeartIcon size={12} /> {formatLikeCount(like.count)}
        </button>
        <button
          type="button"
          onClick={save.toggle}
          aria-pressed={save.active}
          aria-label={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
          className="ep-rd-tap"
          style={chip(save.active)}
        >
          <StarIcon size={12} /> {formatLikeCount(save.count)}
        </button>
      </div>

      {(like.error || save.error) && (
        <p role="alert" style={{ fontSize: 11, color: 'var(--red-text)', fontWeight: 700, margin: '0 16px 10px' }}>
          Une erreur est survenue, réessayez.
        </p>
      )}

      <div style={{ padding: '11px 16px', borderTop: '1px solid var(--rd-line)', fontSize: 11, fontWeight: 700, color: 'var(--bar-muted)' }}>
        <Parts lead items={['Commentaires', chapterLabel]} />
      </div>
      {chapterId && (
        <div style={{ padding: '0 16px 16px' }}>
          <CommentThread targetType="chapter" targetId={chapterId} account={account} tone="reader" composerPlaceholder="Commenter ce chapitre…" />
        </div>
      )}
    </aside>
  );
}
