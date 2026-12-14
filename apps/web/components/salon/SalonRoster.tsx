'use client';

// MC-13 — the Comptoir presence roster. Presence = salon MEMBERSHIP (people who clicked "＋ Rejoindre
// le salon" until "Quitter"), persisting through widget-collapse and disconnect — NOT WS-room presence,
// NOT app-online.
//
// Redesign P9 « Bouton Présents »: the red « Présents » button in the open dock's bar toggles a list
// anchored to it (« N au comptoir », a row per member, the adhesion note). It is the shared anchored
// popover (fixed + top layer), but it stays open while you chat — only the button or Escape closes it —
// so the live joins/leaves stay in view. Open/closed state is remembered per session (sessionStorage).
// Deviations: no « Voir les N présents » row (the list already holds everyone, scrollable) and no role
// beside each name (the roster DTO carries none).
//
// Data from GET /salon/presence, kept live off the shared MC-9 socket (salon:member:joined / :left). The
// count comes straight from the response (server already excludes self + blocked) and is nudged by the
// live deltas — no self re-filtering that would double-exclude it. Per-row actions via the shared
// OverflowMenu (Voir le profil / Envoyer un message / Bloquer).
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  WS_EVENTS,
  SALON_NAME,
  type SalonRosterItem,
  type WsSalonMemberJoined,
  type WsSalonMemberLeft,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useMessaging } from '../../lib/messaging';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import BlockConfirmModal from '../blocks/BlockConfirmModal';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';

const STORAGE_KEY = 'ep-salon-roster-open';
const WIDTH = 246;
type RosterState = 'loading' | 'ready' | 'error';

const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 9, padding: '4px 8px 4px 13px', minHeight: 36, fontSize: 13 };

const NO_MEMBERS: SalonRosterItem[] = [];

export default function SalonRoster({
  blockedIds,
  onBlocked,
  membershipVersion = 0,
}: {
  blockedIds: Set<string>;
  onBlocked: (userId: string) => void;
  // Bumped by SalonDock on the user's OWN Rejoindre/Quitter → re-fetch the authoritative presence
  // (count + list incl. the "· vous" self row). WS handles OTHER users; self is refetch-driven.
  membershipVersion?: number;
}) {
  const { account } = useSession();
  const { socket, openDm } = useMessaging();
  const router = useRouter();
  const myId = account?.id ?? null;

  const [open, setOpen] = useState(false);
  const [blocking, setBlocking] = useState<SalonRosterItem | null>(null);

  // DR-14: the shared hook owns the load (a transient failure keeps the skeleton and retries); the
  // live join/leave socket edits layer on top and are dropped by a refetch.
  // `membershipVersion` bumps re-fetch so the self "· vous" row + count stay authoritative.
  const feed = useFetchState(api.getSalonPresence, [membershipVersion]);
  const state: RosterState = feed.state;
  const [items, setItems] = useOverride<SalonRosterItem[]>(feed.data?.items ?? NO_MEMBERS);
  // Server value — count === items.length (self INCLUDED, blocked excluded).
  const [count, setCount] = useOverride<number>(feed.data?.count ?? 0);

  // Read inside stable socket handlers without re-subscribing.
  const myIdRef = useRef(myId);
  myIdRef.current = myId;
  const blockedRef = useRef(blockedIds);
  blockedRef.current = blockedIds;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Restore the remembered open/collapsed state (collapsed by default).
  useEffect(() => {
    if (typeof window !== 'undefined' && sessionStorage.getItem(STORAGE_KEY) === '1') setOpen(true);
  }, []);


  // Live roster: append joins / drop leaves symmetrically, keeping count === visible rows. No reload,
  // no polling. Skip the echo of my OWN id (I already count myself) and any blocked user; only mutate
  // count when a row actually changed, so a stray leave (e.g. a blocked user) can't drift the count.
  useEffect(() => {
    if (!socket) return;
    const onJoin = (payload: WsSalonMemberJoined) => {
      const u = payload.user;
      if (u.id === myIdRef.current || blockedRef.current.has(u.id)) return;
      if (itemsRef.current.some((x) => x.id === u.id)) return; // already present → no double count
      setItems((list) => [...list, { ...u, self: false }]);
      setCount((n) => n + 1);
    };
    const onLeave = (payload: WsSalonMemberLeft) => {
      if (payload.userId === myIdRef.current) return; // own leave is refetch-driven (symmetric with join)
      if (!itemsRef.current.some((x) => x.id === payload.userId)) return; // not shown → don't touch count
      setItems((list) => list.filter((x) => x.id !== payload.userId));
      setCount((n) => Math.max(0, n - 1));
    };
    socket.on(WS_EVENTS.salonMemberJoined, onJoin);
    socket.on(WS_EVENTS.salonMemberLeft, onLeave);
    return () => {
      socket.off(WS_EVENTS.salonMemberJoined, onJoin);
      socket.off(WS_EVENTS.salonMemberLeft, onLeave);
    };
  }, [socket, setItems, setCount]);

  const toggle = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') sessionStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    if (typeof window !== 'undefined') sessionStorage.setItem(STORAGE_KEY, '0');
  }, []);

  // The shared anchored layer (fixed, top layer, re-placed on scroll/resize). An outside click does NOT
  // dismiss it — the list stays up while you chat; Escape closes it and hands focus back.
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      if (!restoreFocus) return;
      close();
      triggerRef.current?.focus();
    },
    { width: WIDTH },
  );

  const handleBlocked = useCallback(
    (userId: string) => {
      setItems((list) => list.filter((x) => x.id !== userId));
      setCount((n) => Math.max(0, n - 1));
      onBlocked(userId);
      setBlocking(null);
    },
    [onBlocked, setItems, setCount],
  );

  // Defensive client-side filter: a user blocked while the roster is open never renders (a live join
  // could race a block). The caller's own row (self:true) is kept and shown as "· vous".
  const visible = items.filter((u) => !blockedIds.has(u.id));
  const others = visible.filter((u) => !u.self);
  // aria-label deliberately omits "Le Comptoir" so it can't collide with the dock header button
  // (mc11 `getByRole('button', {name:/Le Comptoir/})`).
  const triggerLabel = `Voir les membres présents${state === 'ready' ? `, ${count} en ligne` : ''}`;

  return (
    <div ref={rootRef} style={{ flex: 'none', display: 'flex' }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={triggerLabel}
        className="ep-btn-compact ep-btn-compact--primary msg-tap"
        style={{ fontSize: 11, padding: '5px 9px', minHeight: 26, whiteSpace: 'nowrap' }}
      >
        Présents
      </button>

      {open && (
        <div
          ref={panelRef}
          role="region"
          aria-label={`Membres présents dans ${SALON_NAME}`}
          style={{ ...anchoredPanelStyle(pos, WIDTH), maxWidth: 'calc(100vw - 16px)', color: 'var(--ink)', display: 'flex', flexDirection: 'column', maxHeight: 'min(420px, 70dvh)' }}
        >
          <b style={{ display: 'block', padding: '8px 13px 4px', fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)' }}>
            {count} au comptoir
          </b>

          <div style={{ overflow: 'auto', flex: 1 }}>
            {state === 'loading' &&
              [0, 1, 2].map((i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className="ep-skeleton-delayed"
                  style={{ display: 'block', margin: '9px 13px', height: 16, maxWidth: 150, borderRadius: 4, background: 'var(--chip)' }}
                />
              ))}

            {state === 'error' && (
              <div style={{ padding: '10px 13px' }}>
                <p role="alert" style={{ fontSize: 12, fontWeight: 700, color: 'var(--red-text)', margin: '0 0 8px' }}>
                  Impossible de charger la liste.
                </p>
                <button type="button" onClick={feed.retry} className="ep-btn-compact ep-btn-compact--secondary msg-tap">
                  Réessayer
                </button>
              </div>
            )}

            {state === 'ready' && visible.length > 0 && (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {visible.map((u) => (
                  <li key={u.id} style={row}>
                    {u.self ? (
                      // Your own row: shown + flagged, but no actions (can't DM/block yourself).
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {u.name} <span style={{ fontSize: 11, color: 'var(--muted2)' }}>vous</span>
                      </span>
                    ) : (
                      <>
                        <Link
                          href={`/${u.slug}`}
                          aria-label={`Voir le profil de ${u.name}`}
                          style={{ flex: 1, minWidth: 0, color: 'var(--ink)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        >
                          {u.name}
                        </Link>
                        <OverflowMenu
                          label={`Actions sur ${u.name}`}
                          triggerStyle={{ border: 'none', background: 'none', color: 'var(--muted2)', fontSize: 13, minWidth: 28, minHeight: 28, padding: 0 }}
                        >
                          {(dismiss) => (
                            <>
                              <MenuItem
                                onClick={() => {
                                  dismiss();
                                  router.push(`/${u.slug}`);
                                }}
                              >
                                Voir le profil
                              </MenuItem>
                              <MenuItem
                                onClick={() => {
                                  dismiss();
                                  void openDm(u.id);
                                }}
                              >
                                Envoyer un message
                              </MenuItem>
                              <MenuItem
                                ariaLabel={`Bloquer ${u.name}`}
                                onClick={() => {
                                  dismiss();
                                  setBlocking(u);
                                }}
                              >
                                Bloquer
                              </MenuItem>
                            </>
                          )}
                        </OverflowMenu>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {state === 'ready' && others.length === 0 && (
              <p style={{ fontSize: 12, color: 'var(--muted2)', padding: '8px 13px', margin: 0 }}>
                Personne d&apos;autre pour le moment
              </p>
            )}
          </div>

          <div style={{ padding: '10px 13px', background: 'var(--surface2)', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
            La liste suit l’adhésion au salon, pas la simple connexion au site.
          </div>
        </div>
      )}

      {blocking && (
        <BlockConfirmModal
          user={{ userId: blocking.id, name: blocking.name }}
          onClose={() => setBlocking(null)}
          onBlocked={() => handleBlocked(blocking.id)}
        />
      )}
    </div>
  );
}
