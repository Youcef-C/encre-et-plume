'use client';

// MC-15 — the like heart, in the bubble's meta line (redesign P7/P9: a bare « ♡ » at rest, a red
// outlined « ♥ 3 » chip once liked). Double-clicking the bubble likes it too, but D-2 says
// double-click is never the ONLY way: this heart is a real, focusable toggle, always painted.
//
// R2-B: the count beside it is a SECOND, separate control that opens « qui a aimé » — the heart only
// ever toggles, the count only ever opens the list (R2-B3). D-8 supersedes D-5 for that reason: the
// count is now the affordance, so it shows from the first like instead of only above one.
import { HeartIcon } from '../icons';
import MessageLikers from './MessageLikers';

export default function MessageLikeToggle({
  messageId,
  liked,
  count,
  authorName,
  onToggle,
  likersOpen,
  onLikersOpenChange,
}: {
  /** Needed by the likers list, which fetches on demand rather than reading the message DTO. */
  messageId: string;
  liked: boolean;
  count: number;
  authorName: string;
  onToggle: (next: boolean) => void;
  /** Optional control of the likers list, so the « ⋯ » menu can open it too. */
  likersOpen?: boolean;
  onLikersOpenChange?: (open: boolean) => void;
}) {
  const state = liked ? 'Je n’aime plus le message' : 'J’aime le message';
  const label =
    count > 0
      ? `${state} de ${authorName}, ${count} j’aime`
      : `${state} de ${authorName}`;
  const chip = count > 0;

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        flex: 'none',
        fontSize: 11,
        fontWeight: 700,
        color: chip ? 'var(--red-text)' : 'var(--muted2)',
        ...(chip ? { border: '1px solid var(--red)', borderRadius: 4, padding: '2px 7px' } : null),
      }}
    >
      <button
        type="button"
        // A switch-style toggle: the state is announced, never inferred from the fill colour.
        aria-pressed={liked}
        aria-label={label}
        onClick={() => onToggle(!liked)}
        className="msg-hit"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 14,
          padding: 0,
          border: 'none',
          background: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontFamily: 'inherit',
        }}
      >
        {/* Filled = I like it; the chip alone says somebody does. */}
        <HeartIcon size={12} filled={liked} />
      </button>
      {/* Only ever rendered once somebody liked. */}
      {count > 0 && (
        <MessageLikers
          messageId={messageId}
          count={count}
          authorName={authorName}
          open={likersOpen}
          onOpenChange={onLikersOpenChange}
        />
      )}
    </span>
  );
}
