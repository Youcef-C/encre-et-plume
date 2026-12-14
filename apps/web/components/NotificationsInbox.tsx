'use client';

// F-5 / FU-2 — notifications inbox (/notifications). Redesign P9 (Plateforme - Ecrans #p9): title + unread
// count + « Tout marquer comme lu », the five type filters, then ONE surface card of rows (icon tile ·
// text with the source name in bold · time · unread dot) closed by « Aucune autre notification ».
// The row menu drawn under the frame (Ouvrir / Marquer comme lu / Ne plus recevoir ce type / Régler mes
// notifications) hangs off a ⋯ trigger at the row's end — the redesign draws the menu, not its trigger.
import { useState, useMemo, createElement } from 'react';
import { useRouter } from 'next/navigation';
import type { NotificationItem, NotifType, NotificationPrefType } from '@encre-et-plume/shared';
import { NOTIF_TYPE_TO_PREF, NOTIFICATION_TYPE_META } from '@encre-et-plume/shared';
import {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  updateNotificationPreferences,
} from '../lib/api';
import { useFetchState, useOverride } from '../lib/useFetchState';
import { useUnreadCounts } from '../lib/unread';
import { NOTIF_ICON, notificationHref, notificationLabel, relativeTime } from '../lib/notifications';
import { MailIcon } from './icons';
import OverflowMenu, { MenuItem } from './OverflowMenu';
import './notifications/notifications.css';

// ─── Type filter buckets (FU-2) ──────────────────────────────────────────────
type NotifBucket = 'all' | 'invitations' | 'messages' | 'reactions' | 'system';

// Map each NotifType into a filter bucket; unmapped types fall into "Système".
const BUCKET_BY_TYPE: Partial<Record<NotifType, NotifBucket>> = {
  invitation: 'invitations',
  connection_request: 'invitations',
  connection_accepted: 'invitations',
  message: 'messages',
  like: 'reactions',
  comment: 'reactions',
  support: 'reactions', // MR-1: a new supporter
  donation: 'reactions', // MR-3: a one-off donation
};
const bucketOf = (t: NotifType): NotifBucket => BUCKET_BY_TYPE[t] ?? 'system';

const BUCKET_FILTERS: { key: NotifBucket; label: string }[] = [
  { key: 'all', label: 'Toutes' },
  { key: 'invitations', label: 'Invitations' },
  { key: 'messages', label: 'Messages' },
  { key: 'reactions', label: 'Réactions' },
  { key: 'system', label: 'Système' },
];

// ─── Loading skeleton ────────────────────────────────────────────────────────
function Skeleton() {
  return (
    <div role="status" aria-label="Chargement des notifications" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
      {[1, 2, 3].map((i) => (
        <div
          key={i}
          aria-hidden="true"
          style={{ height: 58, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }}
        />
      ))}
    </div>
  );
}

// The source name is drawn in bold when the label starts with it (the per-type composer puts it first);
// a server-written message override is shown as is.
function LabelText({ item, label }: { item: NotificationItem; label: string }) {
  const name = item.message ? null : item.sourceUser?.displayName;
  if (!name || !label.startsWith(name)) return <>{label}</>;
  return (
    <>
      <b>{name}</b>
      {label.slice(name.length)}
    </>
  );
}

// ─── Single notification row ─────────────────────────────────────────────────
function NotifRow({
  item,
  onRead,
  onMute,
}: {
  item: NotificationItem;
  onRead: (id: string) => Promise<void>;
  onMute: (type: NotificationPrefType) => Promise<void>;
}) {
  const router = useRouter();
  const isUnread = item.readAt === null;
  const label = notificationLabel(item);
  const href = notificationHref(item.type, item.refId);
  const pref = NOTIF_TYPE_TO_PREF[item.type];
  const mutable = pref !== undefined && !NOTIFICATION_TYPE_META[pref].mandatory;

  async function open() {
    if (isUnread) await onRead(item.id);
    router.push(href);
  }

  return (
    <li className="ep-notif-row">
      <button type="button" className="ep-notif-open" aria-label={isUnread ? `${label} (non lue)` : label} onClick={open}>
        <span aria-hidden="true" className="ep-notif-icon">
          {createElement(NOTIF_ICON[item.type], { size: 15 })}
        </span>
        <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 13, lineHeight: 1.4 }}>
            <LabelText item={item} label={label} />
          </span>
          <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{relativeTime(item.createdAt)}</span>
        </span>
        {isUnread && (
          <span
            data-testid={`unread-dot-${item.id}`}
            aria-hidden="true"
            style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--red)', flex: '0 0 auto' }}
          />
        )}
      </button>
      <span className="ep-notif-menu">
        {/* A generic name on purpose: it must not repeat the row's label, or a by-name lookup of the row
            (« Votre correction a été marquée corrigée ») would also hit its trigger. */}
        <OverflowMenu
          label="Actions de la notification"
          width={234}
          triggerStyle={{ border: 'none', background: 'transparent', color: 'var(--muted2)' }}
        >
          {(close) => (
            <>
              <MenuItem onClick={() => { close(); void open(); }}>Ouvrir</MenuItem>
              {isUnread && <MenuItem onClick={() => { close(); void onRead(item.id); }}>Marquer comme lu</MenuItem>}
              <div role="separator" style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />
              {mutable && <MenuItem onClick={() => { close(); void onMute(pref); }}>Ne plus recevoir ce type</MenuItem>}
              <MenuItem onClick={() => { close(); router.push('/parametres#notifications'); }}>Régler mes notifications</MenuItem>
            </>
          )}
        </OverflowMenu>
      </span>
    </li>
  );
}

// ─── Main inbox component ────────────────────────────────────────────────────
export default function NotificationsInbox() {
  const { counts, refresh } = useUnreadCounts();
  // DR-14: the shared hook owns the load — a transient failure keeps the skeleton and retries; the
  // local mark-read edits layer on top.
  const feed = useFetchState(getNotifications, []);
  const [items, setItems] = useOverride<NotificationItem[] | null>(feed.data);
  const error = feed.state === 'error';
  const [markingAll, setMarkingAll] = useState(false);
  const [bucket, setBucket] = useState<NotifBucket>('all');
  const [notice, setNotice] = useState<string | null>(null);

  const visibleItems = useMemo(
    () => (bucket === 'all' ? items ?? [] : (items ?? []).filter((n) => bucketOf(n.type) === bucket)),
    [items, bucket],
  );

  const unreadCount = items?.filter((n) => n.readAt === null).length ?? 0;

  async function handleMarkRead(id: string) {
    await markNotificationRead(id);
    setItems((prev) =>
      prev?.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)) ?? null
    );
    refresh();
  }

  async function handleMarkAll() {
    setMarkingAll(true);
    try {
      await markAllNotificationsRead();
      setItems((prev) =>
        prev?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null
      );
      refresh();
    } finally {
      setMarkingAll(false);
    }
  }

  // « Ne plus recevoir ce type » turns the in-app channel of that preference category off (F-15).
  async function handleMute(type: NotificationPrefType) {
    try {
      await updateNotificationPreferences([{ type, channel: 'in_app', enabled: false }]);
      setNotice('Vous ne recevrez plus ce type de notification.');
    } catch {
      setNotice('Impossible de modifier vos préférences. Veuillez réessayer.');
    }
  }

  return (
    <div className="ep-notif" style={{ maxWidth: 1280, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h1
          style={{
            fontFamily: 'var(--font-display)',
            fontWeight: 400,
            fontSize: 34,
            lineHeight: 0.94,
            textTransform: 'uppercase',
            margin: 0,
          }}
        >
          Notifications
        </h1>

        {/* Unread count — driven by UnreadCountsContext.total */}
        {counts.total > 0 && (
          <span style={{ fontSize: 11, fontWeight: 700, background: 'var(--red)', color: '#fff', borderRadius: 4, padding: '3px 9px' }}>
            {counts.total}
            <span className="sr-only"> nouvelles</span>
          </span>
        )}

        <div style={{ flex: 1 }} />
        <button
          type="button"
          className="ep-notif-markall"
          onClick={handleMarkAll}
          disabled={unreadCount === 0 || markingAll}
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: unreadCount === 0 ? 'var(--muted2)' : 'var(--red-text)',
            background: 'none',
            border: 'none',
            cursor: unreadCount === 0 ? 'default' : 'pointer',
            fontFamily: 'var(--font-body)',
            padding: 0,
          }}
        >
          Tout marquer comme lu
        </button>
      </div>

      {/* Type filter chips (FU-2) — auto-apply on click, client-side over the fetched page */}
      <div role="group" aria-label="Filtrer par type" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
        {BUCKET_FILTERS.map(({ key, label }) => {
          const active = bucket === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setBucket(key)}
              className="ep-notif-chip"
              style={{
                fontSize: 12,
                fontWeight: 700,
                borderRadius: 4,
                padding: '7px 12px',
                border: active ? '1px solid var(--red)' : '1px solid var(--line)',
                background: active ? 'var(--red)' : 'var(--surface)',
                color: active ? '#fff' : 'var(--ink)',
                cursor: 'pointer',
                fontFamily: 'var(--font-body)',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {notice && (
        <p role="status" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
          {notice}
        </p>
      )}

      {/* Body */}
      {items === null && !error ? (
        <Skeleton />
      ) : error ? (
        <div
          role="alert"
          style={{
            padding: '20px 16px',
            border: '1px solid var(--red)',
            borderRadius: 4,
            background: 'var(--red-soft)',
            color: 'var(--ink)',
            fontWeight: 700,
          }}
        >
          Une erreur est survenue. Veuillez réessayer.
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="ep-card" style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--muted)' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8, color: 'var(--muted2)' }}>
            <MailIcon size={28} />
          </div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>Aucune notification</div>
          <div style={{ fontSize: 12, marginTop: 4 }}>
            {bucket === 'all'
              ? 'Vos invitations et activités apparaîtront ici.'
              : 'Aucune notification de ce type.'}
          </div>
        </div>
      ) : (
        <div className="ep-card" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {visibleItems.map((item) => (
              <NotifRow key={item.id} item={item} onRead={handleMarkRead} onMute={handleMute} />
            ))}
          </ul>
          <div style={{ padding: '12px 14px', fontSize: 12, fontWeight: 700, color: 'var(--muted2)', textAlign: 'center' }}>
            Aucune autre notification
          </div>
        </div>
      )}
    </div>
  );
}
