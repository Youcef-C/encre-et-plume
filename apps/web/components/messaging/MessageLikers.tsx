'use client';

// MC-15 R2-B — « voir qui a aimé ». The count beside the heart is a SECOND control that opens a small
// anchored list of the likers.
//
// The interaction trap this solves: the heart is already a toggle (D-2), and a control that both
// toggles AND opens a list on the same gesture is a trap. So the two are separate buttons —
// heart = toggle, count = list — and neither ever does the other's job (R2-B3).
//
// Positioning is `useAnchoredPopover`, the same seam OverflowMenu uses: a floating layer must escape
// the message log's scroll and the dock's `overflow:hidden`, so no fourth popover is hand-rolled here.
import { useCallback, useEffect, useState } from 'react';
import type { MessageLikerDto } from '@encre-et-plume/shared';
import { getMessageLikes } from '../../lib/api';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { dotAvatar } from '../oeuvre/Sidebar';

// Redesign P7 « Aimé par »: eyebrow, then a row per liker (24px halftone disc + bold name).
const WIDTH = 236;
type State = 'loading' | 'ready' | 'error';

export default function MessageLikers({
  messageId,
  count,
  authorName,
  open: openProp,
  onOpenChange,
}: {
  messageId: string;
  /** Shown as the button's label. D-8: visible from the FIRST like — it is the affordance. */
  count: number;
  authorName: string;
  /** Controlled mode (the « ⋯ » menu's « Voir les mentions j'aime » opens the same list). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setInnerOpen(next));
  const [state, setState] = useState<State>('loading');
  const [items, setItems] = useState<MessageLikerDto[]>([]);

  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width: WIDTH, placement: 'below' },
  );

  // Fetched ON DEMAND — the message DTO carries only likeCount/likedByMe, never the people.
  const load = useCallback(() => {
    setState('loading');
    getMessageLikes(messageId)
      .then((page) => {
        setItems(page.items);
        setState('ready');
      })
      .catch(() => setState('error'));
  }, [messageId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  // The panel takes focus so a keyboard user lands ON the list; Escape hands focus back (above).
  useEffect(() => {
    if (open && state !== 'loading') panelRef.current?.focus();
  }, [open, state, panelRef]);

  return (
    <span ref={rootRef as React.RefObject<HTMLSpanElement>} style={{ position: 'relative', flex: 'none' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Voir qui aime le message de ${authorName}, ${count} j’aime`}
        onClick={() => setOpen(!open)}
        className="msg-hit"
        style={{
          minWidth: 10,
          padding: 0,
          border: 'none',
          background: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontFamily: 'inherit',
          fontSize: 11,
          fontWeight: 700,
        }}
      >
        {count}
      </button>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Aimé par"
          tabIndex={-1}
          style={{ ...anchoredPanelStyle(pos, WIDTH), maxHeight: 220, overflowY: 'auto' }}
        >
          <p
            style={{
              margin: 0,
              padding: '10px 13px',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '.14em',
              textTransform: 'uppercase',
              color: 'var(--muted2)',
              borderBottom: '1px solid var(--line)',
            }}
          >
            Aimé par
          </p>

          {state === 'loading' && (
            <p style={{ margin: 0, padding: '10px 13px', fontSize: 12, color: 'var(--muted2)' }}>Chargement…</p>
          )}

          {state === 'error' && (
            <div style={{ padding: '10px 13px' }}>
              <p role="alert" style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
                Impossible de charger la liste.
              </p>
              <button
                type="button"
                onClick={load}
                className="ep-btn-compact ep-btn-compact--secondary msg-tap"
              >
                Réessayer
              </button>
            </div>
          )}

          {state === 'ready' &&
            (items.length === 0 ? (
              <p style={{ margin: 0, padding: '10px 13px', fontSize: 12, color: 'var(--muted2)' }}>
                Personne pour le moment.
              </p>
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {items.map((u) => (
                  <li
                    key={u.accountId}
                    style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '8px 13px' }}
                  >
                    <span aria-hidden="true" style={dotAvatar(24, u.avatar)} />
                    <span
                      style={{
                        minWidth: 0,
                        fontSize: 12,
                        fontWeight: 700,
                        color: 'var(--ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {u.displayName}
                    </span>
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </span>
  );
}
