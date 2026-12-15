'use client';

// MC-15 — the ONE discreet entry point a message bubble carries. Built once here and consumed by the
// MC-9 widget and the MC-11 salon dock; a per-surface copy is exactly the drift this story exists to
// remove. Redesign P7 « Menu ⋯ d'un message »: Répondre en citant · Copier le texte · Voir les
// mentions j'aime | Modifier · Supprimer pour tout le monde | Signaler ce message · Bloquer X.
//
// It renders only the items it is GIVEN: the salon simply passes canEdit={false} canDelete={false}
// (its server refuses both, 403), so no surface rule is special-cased inside this component.
// The redesign's « 2 min restantes » beside Modifier is not shown: the API has no edit window.
import OverflowMenu, { MenuItem } from '../OverflowMenu';

const separator = <div role="separator" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />;
const hint: React.CSSProperties = { marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' };

export default function MessageActions({
  authorName,
  canEdit,
  canDelete,
  onReply,
  onEdit,
  onDelete,
  copyText,
  likeCount = 0,
  onShowLikes,
  onReport,
  onBlock,
  blockName,
  placement = 'below',
}: {
  /** Names the bubble the menu acts on, so the trigger is not one of a dozen anonymous "…". */
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  onReply: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  /** The body to copy; « Copier le texte » only exists when there is text. */
  copyText?: string;
  /** « Voir les mentions j'aime » only exists once somebody liked. */
  likeCount?: number;
  onShowLikes?: () => void;
  onReport?: () => void;
  onBlock?: () => void;
  /** Who « Bloquer … » names (the author's real name, never « moi »). */
  blockName?: string;
  /** Toward the middle of the thread: an outgoing bubble opens left, an incoming one right (CS-8 N-6). */
  placement?: 'below' | 'left' | 'right';
}) {
  const showLikes = likeCount > 0 && onShowLikes;
  const manage = (canEdit && onEdit) || (canDelete && onDelete);
  const moderate = onReport || onBlock;

  return (
    // D-1: always in the DOM. CSS fades it in on hover AND on focus-within, and paints it outright
    // where hover does not exist (touch) — hover-only would lock out the keyboard and every phone.
    <span className="ep-bubble-actions" style={{ flex: 'none' }}>
      <OverflowMenu
        label={`Actions du message de ${authorName}`}
        placement={placement}
        width={254}
        triggerStyle={{
          border: 'none',
          background: 'none',
          color: 'var(--muted2)',
          minWidth: 28,
          minHeight: 32,
          padding: 0,
          fontSize: 13,
        }}
      >
        {(close) => {
          const pick = (fn: () => void) => () => {
            close();
            fn();
          };
          return (
            <>
              <MenuItem onClick={pick(onReply)}>Répondre en citant</MenuItem>
              {copyText && (
                <MenuItem onClick={pick(() => void navigator.clipboard?.writeText(copyText).catch(() => {}))}>
                  Copier le texte
                </MenuItem>
              )}
              {showLikes && (
                <MenuItem onClick={pick(onShowLikes)}>
                  <span style={{ display: 'flex', gap: 9 }}>
                    Voir les mentions j’aime<span style={hint}>{likeCount}</span>
                  </span>
                </MenuItem>
              )}
              {manage && separator}
              {canEdit && onEdit && <MenuItem onClick={pick(onEdit)}>Modifier</MenuItem>}
              {canDelete && onDelete && <MenuItem onClick={pick(onDelete)}>Supprimer pour tout le monde</MenuItem>}
              {moderate && separator}
              {onReport && <MenuItem onClick={pick(onReport)}>Signaler ce message</MenuItem>}
              {onBlock && <MenuItem onClick={pick(onBlock)}>Bloquer {blockName ?? authorName}</MenuItem>}
            </>
          );
        }}
      </OverflowMenu>
    </span>
  );
}
