'use client';

// MC-9 — floating chat widget. Replica of the redesign P7 « MESSAGES »: a 352px panel floating over
// the current page (ink-bar header « Messages » + count, red « Nouveau », ✕), the search field and the
// Conversations / Demandes / Contacts tabs, conversation rows (halftone avatar — ringed for a group —,
// « GROUPE » chip, unread dot, preview, time), and the thread drawn under it (surface2 header with
// presence, day pills, bubbles with the ♥ chip + time / « Lu », « … écrit… », the composer with
// attachment chips, and the « Accepter cette demande pour répondre. » bar for an incoming request).
// Deviation: the launcher (not drawn) stays the round red button bottom-right, and the open panel sits
// above it rather than over it, so the launcher keeps toggling. State + realtime in lib/messaging.tsx.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type {
  ContactItem,
  ConversationItem,
  ConversationParticipantDto,
  MessageReplyRef,
} from '@encre-et-plume/shared';
import {
  UPLOAD_ALLOWED_CONTENT_TYPES,
  DOCUMENT_ALLOWED_CONTENT_TYPES,
  MAX_UPLOAD_BYTES,
  MESSAGE_EXCERPT_MAX,
  MESSAGE_MAX_ATTACHMENTS,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { useMessaging, type ThreadMessage } from '../../lib/messaging';
import {
  getMediaSignedUrl,
  getPresence,
  requestUpload,
  finalizeMedia,
  getMedia,
  getMyBlocks,
  deleteBlock,
  getContacts,
  editMessage,
  deleteMessage,
} from '../../lib/api';
import { isPlainBubbleTarget, jumpToMessage, useLikeToggle } from '../../lib/messageActions';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { isCreatePath, isStudioPath } from '../../lib/studio';
import { MailIcon, XIcon, ChevronLeftIcon, PlusIcon, GearIcon } from '../icons';
import { dotAvatar } from '../oeuvre/Sidebar';
import NewConversationModal from './NewConversationModal';
import GroupMembersPanel from './GroupMembersPanel';
import MessageActions from './MessageActions';
import MessageEditor from './MessageEditor';
import MessageLikeToggle from './MessageLikeToggle';
import MessageQuote from './MessageQuote';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import ConfirmDialog from '../projet/ConfirmDialog';
import BlockConfirmModal from '../blocks/BlockConfirmModal';
import './messaging.css';
import Parts from '../Parts';

// Attachments accept the F-10 `attachment` allowlist (raster images ∪ PDF/TXT); the server re-validates.
const ATTACHMENT_ACCEPT = [...UPLOAD_ALLOWED_CONTENT_TYPES, ...DOCUMENT_ALLOWED_CONTENT_TYPES].join(',');
const ATTACHMENT_TYPES = new Set<string>([...UPLOAD_ALLOWED_CONTENT_TYPES, ...DOCUMENT_ALLOWED_CONTENT_TYPES]);
const UPLOAD_POLL_MAX = 60; // ~60s ceiling; images run the sharp pipeline after finalize

// F-10 private-upload flow (same presign → PUT → finalize → poll sequence as UploadControl), reduced
// to just resolving a ready mediaId — the composer shows a chip, not a progress bar.
async function uploadAttachment(file: File): Promise<string> {
  const { mediaId, uploadUrl } = await requestUpload({
    kind: 'attachment',
    visibility: 'private',
    contentType: file.type,
    size: file.size,
  });
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
  if (!put.ok) throw new Error(`upload failed (${put.status})`);
  await finalizeMedia(mediaId);
  for (let attempt = 0; attempt < UPLOAD_POLL_MAX; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1000));
    const m = await getMedia(mediaId);
    if (m.status === 'ready') return mediaId;
    if (m.status === 'failed') throw new Error('processing failed');
  }
  throw new Error('upload timeout');
}

// ─── shared bits ────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Row / bubble stamp: « 09:14 » today, « hier », « lun. » this week, else « 28 août ». */
function when(iso: string): string {
  const d = new Date(iso);
  const today = startOfDay(new Date());
  const t = d.getTime();
  if (t >= today) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (t >= today - DAY) return 'hier';
  if (t >= today - 6 * DAY) return d.toLocaleDateString('fr-FR', { weekday: 'short' });
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/** Day pill above the first message of each day. */
function dayLabel(iso: string): string {
  const t = startOfDay(new Date(iso));
  const today = startOfDay(new Date());
  if (t === today) return 'Aujourd’hui';
  if (t === today - DAY) return 'Hier';
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
}

/** Halftone disc (or the real avatar); a group gets the 2px ink ring the redesign draws. */
function avatar(size: number, url: string | null, group = false): React.CSSProperties {
  return { ...dotAvatar(size, url), display: 'block', ...(group ? { border: '2px solid var(--ink)', boxSizing: 'border-box' } : null) };
}

const presenceText = (online: boolean): React.CSSProperties => ({
  fontSize: 11,
  color: online ? 'var(--green)' : 'var(--muted2)',
  fontWeight: online ? 700 : 400,
});

// A quiet header control (‹, ⚙, ⋯): muted glyph, no fill.
const quietBtn: React.CSSProperties = {
  cursor: 'pointer',
  border: 'none',
  background: 'none',
  color: 'var(--muted2)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  minWidth: 28,
  minHeight: 32,
  flex: 'none',
};

function otherParticipants(conv: ConversationItem, myId: string | null): ConversationParticipantDto[] {
  return conv.participants.filter((p) => p.userId !== myId);
}

// ─── conversation list row ──────────────────────────────────────────────────────

function ConversationRow({
  conv,
  isTyping,
  onOpen,
  myId,
  myName,
}: {
  conv: ConversationItem;
  isTyping: boolean;
  onOpen: () => void;
  myId: string | null;
  myName: string | null;
}) {
  const others = otherParticipants(conv, myId);
  const isGroup = conv.type === 'group';
  const avatarUrl = isGroup ? null : others[0]?.avatarUrl ?? null;
  const last = conv.lastMessage;
  const preview = last
    ? isGroup
      ? `${last.senderName} : ${last.body}`
      : last.senderName === myName
        ? `Vous : ${last.body}`
        : last.body
    : 'Démarrez la conversation';
  const unread = conv.unreadCount > 0;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="msg-row"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        textAlign: 'left',
        padding: '10px 13px',
        border: 'none',
        borderBottom: '1px solid var(--line)',
        background: unread ? 'var(--surface2)' : 'var(--surface)',
        color: 'var(--ink)',
        cursor: 'pointer',
        fontFamily: 'inherit',
        minHeight: 44,
      }}
    >
      <span aria-hidden="true" style={avatar(30, avatarUrl, isGroup)} />
      <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <b style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{conv.name}</b>
          {isGroup && (
            <span style={{ fontSize: 9, fontWeight: 700, background: 'var(--chip)', borderRadius: 4, padding: '1px 5px', flex: 'none' }}>
              GROUPE
            </span>
          )}
          {unread && (
            <span
              aria-label={`${conv.unreadCount} non lu`}
              style={{ marginLeft: 'auto', width: 8, height: 8, borderRadius: '50%', background: 'var(--red)', flex: 'none' }}
            />
          )}
        </span>
        {isTyping ? (
          <span style={{ fontSize: 11, color: 'var(--red-text)', fontWeight: 700 }}>en train d&apos;écrire…</span>
        ) : (
          <span style={{ fontSize: 11, color: 'var(--muted2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {preview}
          </span>
        )}
      </span>
      <span style={{ fontSize: 10, color: 'var(--muted2)', flex: 'none' }}>{when(conv.lastMessageAt)}</span>
    </button>
  );
}

// ─── attachment tile (private → signed URL) ─────────────────────────────────────

function AttachmentTile({ mediaId, name, kind }: { mediaId: string; name: string; kind: 'image' | 'document' }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getMediaSignedUrl(mediaId)
      .then((r) => !cancelled && setUrl(r.url))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  if (kind === 'image') {
    return (
      <span style={{ display: 'block' }}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={name} style={{ width: 140, height: 92, objectFit: 'cover', border: '1px solid var(--line)', borderRadius: 4, display: 'block' }} />
        ) : (
          <span className="ep-hatch" style={{ display: 'block', width: 140, height: 92, border: '1px solid var(--line)', borderRadius: 4, backgroundImage: 'var(--hatch-fill)' }} />
        )}
        <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)', fontWeight: 700, marginTop: 3 }}>{name}</span>
      </span>
    );
  }
  return (
    <a
      href={url ?? undefined}
      target="_blank"
      rel="noreferrer"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, padding: '5px 9px', textDecoration: 'none', background: 'var(--surface)' }}
    >
      {name}
    </a>
  );
}

// ─── chat thread ────────────────────────────────────────────────────────────────

function ChatThread({
  conv,
  blockedIds,
  onBlocked,
  onUnblocked,
}: {
  conv: ConversationItem;
  blockedIds: Set<string>;
  onBlocked: (userId: string) => void;
  onUnblocked: (userId: string) => void;
}) {
  const { account } = useSession();
  const myId = account?.id ?? null;
  const {
    activeMessages,
    messagesState,
    typing,
    hasMoreMessages,
    loadOlderMessages,
    closeThread,
    reloadConversations,
    respondToRequest,
    sendMessage,
    patchMessage,
    removeMessage,
    retryMessage,
    emitTyping,
  } = useMessaging();

  // MC-15: what I am quoting / editing / about to delete, plus the "original not loaded" notice.
  const [replyTo, setReplyTo] = useState<MessageReplyRef | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [jumpMiss, setJumpMiss] = useState(false);
  const toggleLike = useLikeToggle(patchMessage);
  // PUB-6 « Signaler ce message » is not built yet: the app-wide personal-action stub.
  const report = usePersonalAction(account);

  // MC-9 delta: DM request lifecycle. A `requested` DM shows the sender its "Demande envoyée" pill
  // (composer stays open — opening messages allowed) and the recipient an Accepter/Refuser bar
  // instead of the composer.
  const isRequest = conv.status === 'requested';
  const amRequester = conv.requestedBy === myId;
  const showRequestBar = isRequest && !amRequester;

  const others = otherParticipants(conv, myId);
  const [presenceOnline, setPresenceOnline] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  // MC-12: the "Gérer le groupe" members sub-view (standalone groups only).
  const [showMembers, setShowMembers] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dmOther = conv.type === 'dm' ? others[0] ?? null : null;
  // MC-12: management (add/kick/leave) applies to STANDALONE groups only (projectId === null);
  // project-linked groups are managed via their project surface (out of scope).
  const isStandaloneGroup = conv.type === 'group' && conv.projectId === null;

  // Reset the sub-view when switching conversations (ChatThread is reused, not remounted).
  useEffect(() => {
    setShowMembers(false);
    // MC-15: a reply / edit belongs to the thread it was started in, never to the next one.
    setReplyTo(null);
    setEditingId(null);
    setJumpMiss(false);
  }, [conv.id]);

  // MC-15 — edit is NOT optimistic: the server owns "may I edit this", and its French refusal must
  // reach the in-place editor (which restores the body) rather than be swallowed.
  async function saveEdit(messageId: string, text: string) {
    const updated = await editMessage(messageId, { text });
    patchMessage(messageId, { body: updated.body, editedAt: updated.editedAt });
    setEditingId(null);
  }

  async function confirmDelete() {
    const id = confirmDeleteId;
    setConfirmDeleteId(null);
    if (!id) return;
    try {
      await deleteMessage(id);
      removeMessage(id); // the WS echo does the same for everyone else
    } catch {
      // ponytail: the server refused (not mine / salon) — the bubble simply stays, action retryable.
    }
  }
  // MC-10 round 2 (F10) — reflect an existing block in the header (kind='block').
  const isBlocked = dmOther ? blockedIds.has(dmOther.userId) : false;

  async function handleUnblock() {
    if (!dmOther) return;
    try {
      await deleteBlock(dmOther.userId, 'block');
      onUnblocked(dmOther.userId);
      reloadConversations();
    } catch {
      // ponytail: swallow; the header stays on "Débloquer" and the action is retryable.
    }
  }

  // Presence for a DM's other party (MC-8 read path).
  useEffect(() => {
    if (conv.type !== 'dm' || !others[0]) return;
    let cancelled = false;
    getPresence([others[0].userId])
      .then((r) => !cancelled && setPresenceOnline(Boolean(r.items[0]?.online)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv.id]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeMessages.length]);

  const otherIds = others.map((o) => o.userId);
  const myLastMessage = [...activeMessages].reverse().find((m) => m.senderId === myId && !m.pending && !m.failed);
  const allRead =
    myLastMessage != null && otherIds.length > 0 && otherIds.every((id) => myLastMessage.readBy.includes(id));

  const subtitle =
    conv.type === 'group'
      ? <Parts items={[<Parts key="names" peers items={conv.participants.map((p) => p.name.split(' ')[0])} />, `${conv.participants.length} membres`]} />
      : presenceOnline
        ? 'en ligne'
        : 'hors ligne';

  // MC-12: the members sub-view swaps the thread body inside the same frame (list→thread pattern).
  if (showMembers && isStandaloneGroup) {
    return <GroupMembersPanel conv={conv} myId={myId} onBack={() => setShowMembers(false)} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'min(460px, 60dvh)' }}>
      {/* Thread header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '10px 13px', borderBottom: '1px solid var(--line)', background: 'var(--surface2)' }}>
        <button type="button" onClick={closeThread} aria-label="Retour aux conversations" className="msg-tap" style={quietBtn}>
          <ChevronLeftIcon size={16} />
        </button>
        {/* MC-12: a DM header links avatar + name to the other party's public profile. */}
        {dmOther ? (
          <Link
            href={`/${dmOther.slug}`}
            aria-label={`Voir le profil de ${conv.name}`}
            style={{ display: 'flex', alignItems: 'center', gap: 9, flex: 1, minWidth: 0, textDecoration: 'none', color: 'inherit' }}
          >
            <span aria-hidden="true" style={avatar(32, dmOther.avatarUrl)} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <b style={{ display: 'block', fontSize: 13, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv.name}</b>
              <span style={presenceText(presenceOnline)}>{subtitle}</span>
            </span>
          </Link>
        ) : (
          <>
            <span aria-hidden="true" style={avatar(32, others[0]?.avatarUrl ?? null, conv.type === 'group')} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <b style={{ display: 'block', fontSize: 13, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv.name}</b>
              <div style={{ fontSize: 11, color: 'var(--muted2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subtitle}</div>
            </div>
          </>
        )}
        {/* MC-12: standalone-group management (project-linked groups excluded). */}
        {isStandaloneGroup && (
          <button type="button" onClick={() => setShowMembers(true)} aria-label="Gérer le groupe" title="Gérer le groupe" className="msg-tap" style={quietBtn}>
            <GearIcon size={16} />
          </button>
        )}
        {/* MC-10 — block / unblock the other party (DM only). */}
        {dmOther && (
          <OverflowMenu
            label={`Plus d'actions sur la conversation avec ${conv.name}`}
            triggerStyle={{ ...quietBtn, fontSize: 13 }}
          >
            {(close) =>
              isBlocked ? (
                <MenuItem
                  ariaLabel={`Débloquer ${conv.name}`}
                  onClick={() => {
                    close();
                    void handleUnblock();
                  }}
                >
                  Débloquer
                </MenuItem>
              ) : (
                <MenuItem
                  onClick={() => {
                    close();
                    setBlockOpen(true);
                  }}
                >
                  Bloquer
                </MenuItem>
              )
            }
          </OverflowMenu>
        )}
      </div>

      {blockOpen && dmOther && (
        <BlockConfirmModal
          user={{ userId: dmOther.userId, name: conv.name }}
          onClose={() => setBlockOpen(false)}
          onBlocked={() => {
            setBlockOpen(false);
            onBlocked(dmOther.userId);
            closeThread();
            reloadConversations();
          }}
        />
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        role="log"
        aria-live="polite"
        aria-label="Messages"
        style={{ flex: 1, overflow: 'auto', padding: 14, background: 'var(--surface)', display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        {messagesState === 'loading' &&
          [0, 1, 2].map((i) => (
            <span
              key={i}
              aria-hidden="true"
              className="ep-skeleton-delayed"
              style={{ alignSelf: i % 2 ? 'flex-end' : 'flex-start', width: '60%', height: 34, borderRadius: 11, background: 'var(--chip)', opacity: 0.6 }}
            />
          ))}

        {messagesState === 'error' && (
          <p role="alert" style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, textAlign: 'center' }}>
            Impossible de charger la conversation.
          </p>
        )}

        {messagesState === 'ready' && activeMessages.length === 0 && (
          <p style={{ margin: 'auto', fontSize: 13, fontWeight: 700, color: 'var(--muted2)' }}>Démarrez la conversation</p>
        )}

        {messagesState === 'ready' && activeMessages.length > 0 && (
          <>
            {hasMoreMessages && (
              <button
                type="button"
                onClick={loadOlderMessages}
                style={{ alignSelf: 'center', fontSize: 11, fontWeight: 700, color: 'var(--red-text)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', minHeight: 28 }}
              >
                Charger les messages précédents
              </button>
            )}
            {activeMessages.map((m, i) => {
              const day = dayLabel(m.createdAt);
              const newDay = i === 0 || dayLabel(activeMessages[i - 1].createdAt) !== day;
              const mine = m.senderId === myId;
              return (
                <MessageBubbleGroup key={m.id} day={newDay ? day : null}>
                  <MessageBubble
                    message={m}
                    mine={mine}
                    conv={conv}
                    editing={editingId === m.id}
                    read={allRead && m.id === myLastMessage?.id}
                    onRetry={() => retryMessage(m)}
                    onReply={(authorName) =>
                      setReplyTo({
                        id: m.id,
                        senderId: m.senderId,
                        senderName: authorName,
                        excerpt: (m.body || m.attachments[0]?.name || '').slice(0, MESSAGE_EXCERPT_MAX),
                        deleted: false,
                      })
                    }
                    onEdit={() => setEditingId(m.id)}
                    onEditCancel={() => setEditingId(null)}
                    onEditSave={(text) => saveEdit(m.id, text)}
                    onDelete={() => setConfirmDeleteId(m.id)}
                    onLike={(next) => void toggleLike(m, next)}
                    onJump={() => m.replyTo && setJumpMiss(!jumpToMessage(scrollRef.current, m.replyTo.id))}
                    onReport={mine ? undefined : report.trigger}
                    onBlock={dmOther && !mine && !isBlocked ? () => setBlockOpen(true) : undefined}
                  />
                </MessageBubbleGroup>
              );
            })}
            {typing[conv.id] && (
              <div style={{ alignSelf: 'flex-start', fontSize: 11, color: 'var(--red-text)', fontWeight: 700 }}>
                {conv.type === 'dm' ? `${conv.name} écrit…` : 'Quelqu’un écrit…'}
              </div>
            )}
          </>
        )}
      </div>

      {showRequestBar ? (
        <RequestActionBar onRespond={(action) => respondToRequest(conv.id, action)} onDeclined={closeThread} />
      ) : (
        <>
          {isRequest && amRequester && (
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', background: 'var(--surface2)', borderTop: '1px solid var(--line)', padding: '8px 13px', textAlign: 'center' }}>
              Demande envoyée
            </div>
          )}
          <Composer
            conversationId={conv.id}
            onSend={sendMessage}
            onTyping={emitTyping}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
          />
        </>
      )}

      {(jumpMiss || report.notice) && (
        <p role="status" style={{ margin: 0, padding: '6px 13px', fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
          {report.notice ? 'Bientôt disponible' : 'Le message d’origine n’est pas chargé.'}
        </p>
      )}

      {/* A destroy is never one click: the confirmation is the step between the menu and the loss. */}
      {confirmDeleteId && (
        <ConfirmDialog
          title="Supprimer le message"
          message="Ce message sera définitivement retiré de la conversation, pour tout le monde."
          confirmLabel="Supprimer"
          onConfirm={() => void confirmDelete()}
          onCancel={() => setConfirmDeleteId(null)}
        />
      )}
    </div>
  );
}

/** A message, preceded by its day pill when it opens a new day. */
function MessageBubbleGroup({ day, children }: { day: string | null; children: React.ReactNode }) {
  return (
    <>
      {day && (
        <div style={{ alignSelf: 'center', fontSize: 10, fontWeight: 700, color: 'var(--muted2)', border: '1px solid var(--line)', borderRadius: 999, padding: '2px 10px' }}>
          {day}
        </div>
      )}
      {children}
    </>
  );
}

// ─── DM request action bar (recipient) ───────────────────────────────────────────

function RequestActionBar({
  onRespond,
  onDeclined,
}: {
  onRespond: (action: 'accept' | 'decline') => Promise<void>;
  onDeclined: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function respond(action: 'accept' | 'decline') {
    setBusy(true);
    setError(false);
    try {
      await onRespond(action);
      // accept → this thread's conv flips to 'open' and the composer replaces the bar (the
      // parent re-renders from the moved conversation). decline → back to the list.
      if (action === 'decline') onDeclined();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  const btn: React.CSSProperties = { flex: 1, fontSize: 12, padding: 9 };
  return (
    <div style={{ borderTop: '1px solid var(--line)', padding: '10px 13px', background: 'var(--surface2)', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>Accepter cette demande pour répondre.</div>
      {error && (
        <p role="alert" style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)', margin: 0 }}>
          Action impossible. Réessayez.
        </p>
      )}
      <div style={{ display: 'flex', gap: 7 }}>
        <button type="button" onClick={() => void respond('accept')} disabled={busy} className="ep-btn-primary msg-tap" style={btn}>
          Accepter
        </button>
        <button type="button" onClick={() => void respond('decline')} disabled={busy} className="ep-btn-secondary msg-tap" style={btn}>
          Refuser
        </button>
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  mine,
  conv,
  editing,
  read,
  onRetry,
  onReply,
  onEdit,
  onEditCancel,
  onEditSave,
  onDelete,
  onLike,
  onJump,
  onReport,
  onBlock,
}: {
  message: ThreadMessage;
  mine: boolean;
  conv: ConversationItem;
  editing: boolean;
  /** My last message, read by everyone else → « Lu » takes the time's place. */
  read: boolean;
  onRetry: () => void;
  onReply: (senderName: string) => void;
  onEdit: () => void;
  onEditCancel: () => void;
  onEditSave: (text: string) => Promise<void>;
  onDelete: () => void;
  onLike: (next?: boolean) => void;
  onJump: () => void;
  onReport?: () => void;
  onBlock?: () => void;
}) {
  const [likersOpen, setLikersOpen] = useState(false);
  const participantName =
    conv.participants.find((p) => p.userId === message.senderId)?.name ?? conv.name;
  const senderName = conv.type === 'group' && !mine ? participantName : '';
  // MC-15: the actions name their bubble's author — « moi » for my own, so the label is never blank.
  const authorName = mine ? 'moi' : participantName;
  const settled = !message.pending && !message.failed;

  return (
    <div
      className="ep-msg-row"
      data-message-id={message.id}
      // F5: a double-click likes the bubble — unless it lands on a control or a link inside it.
      onDoubleClick={(e) => {
        if (settled && isPlainBubbleTarget(e.target)) onLike();
      }}
      style={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '88%',
        opacity: message.pending ? 0.6 : 1,
        display: 'flex',
        // Mirrored so the « ⋯ » always sits on the side facing the middle of the thread.
        flexDirection: mine ? 'row' : 'row-reverse',
        alignItems: 'flex-start',
        gap: 2,
      }}
    >
      {settled && (
        <MessageActions
          authorName={authorName}
          canEdit={mine}
          canDelete={mine}
          onReply={() => onReply(authorName)}
          onEdit={onEdit}
          onDelete={onDelete}
          copyText={message.body}
          likeCount={message.likeCount}
          onShowLikes={() => setLikersOpen(true)}
          onReport={onReport}
          onBlock={onBlock && (() => onBlock())}
          blockName={participantName}
          placement={mine ? 'left' : 'right'}
        />
      )}
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3, alignItems: mine ? 'flex-end' : 'flex-start' }}>
        {senderName && <div style={{ fontSize: 10, color: 'var(--muted2)', fontWeight: 700 }}>{senderName}</div>}
        {message.replyTo && <MessageQuote reply={message.replyTo} onJump={onJump} />}
        {message.attachments.map((a) => (
          <div key={a.mediaId}>
            <AttachmentTile mediaId={a.mediaId} name={a.name} kind={a.kind} />
          </div>
        ))}
        {message.share && (
          <a
            href={message.share.url}
            style={{ display: 'flex', alignItems: 'center', gap: 9, maxWidth: 260, padding: 6, background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, textDecoration: 'none' }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 44,
                height: 56,
                flex: 'none',
                borderRadius: 4,
                border: '1px solid var(--line)',
                background: message.share.imageUrl
                  ? `center/cover url(${message.share.imageUrl})`
                  : 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)',
              }}
            />
            <span style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{message.share.title}</span>
          </a>
        )}
        {editing ? (
          <MessageEditor
            initialValue={message.body}
            hasAttachment={message.attachments.length > 0}
            onSave={onEditSave}
            onCancel={onEditCancel}
          />
        ) : (
          message.body && (
            <div
              style={{
                fontSize: 13,
                lineHeight: 1.45,
                padding: '9px 11px',
                overflowWrap: 'anywhere',
                ...(mine
                  ? { background: 'var(--ink)', color: 'var(--paper)', borderRadius: '11px 11px 3px 11px' }
                  : { background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: '11px 11px 11px 3px' }),
              }}
            >
              {message.body}
            </div>
          )
        )}
        {/* MC-15: « modifié » is text, read out — never a colour or a tooltip. */}
        {message.editedAt && <div style={{ fontSize: 10, color: 'var(--muted2)' }}>modifié</div>}
        {settled && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageLikeToggle
              messageId={message.id}
              liked={message.likedByMe}
              count={message.likeCount}
              authorName={authorName}
              onToggle={(next) => onLike(next)}
              likersOpen={likersOpen}
              onLikersOpenChange={setLikersOpen}
            />
            <span style={{ fontSize: 10, color: 'var(--muted2)' }}>{read ? 'Lu' : when(message.createdAt)}</span>
          </span>
        )}
        {message.failed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span role="alert" style={{ fontSize: 11, color: 'var(--red-text)', fontWeight: 700 }}>{message.error ?? "Échec de l'envoi"}</span>
            <button type="button" onClick={onRetry} className="ep-btn-compact ep-btn-compact--secondary" style={{ fontSize: 11, padding: '2px 8px', minHeight: 24 }}>
              Réessayer
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── composer ───────────────────────────────────────────────────────────────────

// A composer attachment being uploaded / ready to send / failed.
type PendingAttachment = { id: string; name: string; status: 'uploading' | 'ready' | 'error'; mediaId?: string };

function Composer({
  conversationId,
  onSend,
  onTyping,
  replyTo,
  onCancelReply,
}: {
  conversationId: string;
  onSend: (
    id: string,
    body: string,
    attachmentIds?: string[],
    replyTo?: MessageReplyRef | null,
  ) => Promise<void>;
  onTyping: (id: string, isTyping: boolean) => void;
  replyTo: MessageReplyRef | null;
  onCancelReply: () => void;
}) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const typingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploading = pending.some((p) => p.status === 'uploading');
  const hasError = pending.some((p) => p.status === 'error');

  function stopTyping() {
    if (typingRef.current) {
      typingRef.current = false;
      onTyping(conversationId, false);
    }
  }

  function addFile(file: File) {
    const id = `att-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // Client-side gate for UX; the server re-validates the allowlist + size.
    if (!ATTACHMENT_TYPES.has(file.type) || file.size > MAX_UPLOAD_BYTES) {
      setPending((p) => [...p, { id, name: file.name, status: 'error' }]);
      return;
    }
    setPending((p) => [...p, { id, name: file.name, status: 'uploading' }]);
    uploadAttachment(file)
      .then((mediaId) => setPending((p) => p.map((x) => (x.id === id ? { ...x, status: 'ready', mediaId } : x))))
      .catch(() => setPending((p) => p.map((x) => (x.id === id ? { ...x, status: 'error' } : x))));
  }

  function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ''; // allow re-picking the same file
    const slots = MESSAGE_MAX_ATTACHMENTS - pending.length;
    files.slice(0, Math.max(0, slots)).forEach(addFile);
  }

  function removeChip(id: string) {
    setPending((p) => p.filter((x) => x.id !== id));
  }

  function submit() {
    if (uploading) return;
    const body = value.trim();
    const ids = pending.filter((p) => p.status === 'ready' && p.mediaId).map((p) => p.mediaId as string);
    if (!body && ids.length === 0) return;
    stopTyping();
    setValue('');
    setPending([]);
    void onSend(conversationId, body, ids.length ? ids : undefined, replyTo);
    onCancelReply(); // the banner clears as soon as the reply is on its way
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 12px', borderTop: '1px solid var(--line)' }}
    >
      {/* MC-15: the quoted message, above the input, with a way out of the reply. */}
      {replyTo && <MessageQuote reply={replyTo} variant="composer" onCancel={onCancelReply} />}

      {/* Attachment chips, inline before the field as drawn. */}
      {pending.map((a) => (
        <span
          key={a.id}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            maxWidth: '100%',
            fontSize: 11,
            fontWeight: 700,
            color: a.status === 'error' ? 'var(--red-text)' : 'var(--ink)',
            border: `1px solid ${a.status === 'error' ? 'var(--red)' : 'var(--line)'}`,
            borderRadius: 4,
            padding: '5px 9px',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 130 }}>{a.name}</span>
          {a.status === 'uploading' && <span aria-hidden="true" style={{ color: 'var(--muted2)' }}>…</span>}
          <button
            type="button"
            onClick={() => removeChip(a.id)}
            aria-label={`Retirer ${a.name}`}
            style={{ border: 'none', background: 'none', color: 'var(--muted2)', cursor: 'pointer', display: 'inline-flex', padding: 0, minWidth: 16, minHeight: 16, alignItems: 'center', justifyContent: 'center' }}
          >
            <XIcon size={11} />
          </button>
        </span>
      ))}
      {uploading && (
        <span role="status" style={{ width: '100%', fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
          Téléversement…
        </span>
      )}
      {hasError && (
        <span role="alert" style={{ width: '100%', fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>
          Échec de l&apos;envoi de la pièce jointe
        </span>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept={ATTACHMENT_ACCEPT}
        multiple
        onChange={handleFiles}
        style={{ display: 'none' }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <button type="button" aria-label="Joindre un fichier" onClick={() => fileInputRef.current?.click()} className="msg-tap" style={quietBtn}>
        <PlusIcon size={16} />
      </button>
      <input
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          if (!typingRef.current) {
            typingRef.current = true;
            onTyping(conversationId, true);
          }
        }}
        onBlur={stopTyping}
        aria-label="Écrire un message"
        placeholder="Répondre…"
        className="ep-input"
        style={{ flex: 1, width: 'auto', minWidth: 20, padding: '7px 11px', fontSize: 12 }}
      />
      <button
        type="submit"
        disabled={uploading}
        className="ep-btn-compact ep-btn-compact--secondary msg-tap"
        style={{ borderColor: 'var(--ink)', fontSize: 12, padding: '7px 13px', whiteSpace: 'nowrap', flex: 'none' }}
      >
        Envoyer
      </button>
    </form>
  );
}

// ─── Contacts tab (2026-07-26 MC-9 amendment, round 2 item 6) ────────────────────

/**
 * The viewer's contacts, LISTED — the tab opens on the list, not on a search box. Each row carries
 * the same "Message" affordance the /contacts page rows use, so the two surfaces stay one idiom.
 * Filtering is the panel's own search field (passed down as `filter`), which keeps the search
 * secondary to the listing; reaching someone who is NOT a contact is the header's « Nouveau »
 * button. Starting the DM goes through openDm() → POST /conversations { participantId }, so dmPolicy
 * (F-19) and the block rules (MC-10) are applied server-side and a refusal comes back as the
 * server's French message shown here.
 */
function ContactsTab({
  filter,
  error,
  onPick,
}: {
  filter: string;
  error: string | null;
  onPick: (userId: string) => void | Promise<void>;
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    getContacts()
      .then((r) => {
        if (cancelled) return;
        setContacts(r.items);
        setState('ready');
      })
      .catch(() => !cancelled && setState('error'));
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const q = filter.trim().toLowerCase();
  const shown = q ? contacts.filter((c) => c.name.toLowerCase().includes(q)) : contacts;

  if (state === 'loading') return <SkeletonRows />;

  if (state === 'error') {
    return (
      <div role="alert" style={{ padding: 16, textAlign: 'center' }}>
        <p style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger vos contacts.</p>
        <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="ep-btn-primary msg-tap">
          Réessayer
        </button>
      </div>
    );
  }

  return (
    <>
      {error && (
        <p role="alert" style={{ margin: 0, padding: '10px 13px', fontSize: 12, fontWeight: 700, color: 'var(--red-text)', lineHeight: 1.5, borderBottom: '1px solid var(--line)' }}>
          {error}
        </p>
      )}
      {shown.length === 0 ? (
        <p style={{ padding: 20, margin: 0, textAlign: 'center', fontSize: 12, color: 'var(--muted2)', lineHeight: 1.5 }}>
          {q ? 'Aucun contact trouvé.' : 'Aucun contact pour l’instant. Utilisez « Nouveau » pour écrire à quelqu’un.'}
        </p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {shown.map((c) => {
            const online = c.presence.online;
            return (
              <li key={c.userId} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 13px', borderBottom: '1px solid var(--line)' }}>
                <Link
                  href={`/${c.slug}`}
                  aria-label={`Voir le profil de ${c.name}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, textDecoration: 'none', color: 'var(--ink)' }}
                >
                  <span aria-hidden="true" style={{ position: 'relative', flex: 'none' }}>
                    <span style={avatar(30, c.avatarUrl)} />
                    <span style={{ position: 'absolute', right: -1, bottom: -1, width: 10, height: 10, borderRadius: '50%', border: '2px solid var(--surface)', background: online ? 'var(--green)' : 'var(--muted2)' }} />
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <b style={{ display: 'block', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</b>
                    {/* Status as words, never colour alone. */}
                    <span style={presenceText(online)}>{online ? 'en ligne' : 'hors ligne'}</span>
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => void onPick(c.userId)}
                  aria-label={`Message à ${c.name}`}
                  className="ep-btn-compact ep-btn-compact--secondary"
                  style={{ fontSize: 11, padding: '7px 11px', minHeight: 44, whiteSpace: 'nowrap', flex: 'none' }}
                >
                  Message
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function SkeletonRows() {
  return (
    <div>
      {[0, 1, 2].map((i) => (
        <div key={i} aria-hidden="true" className="ep-skeleton-delayed" style={{ display: 'flex', alignItems: 'center', gap: 10, height: 51, padding: '0 13px', borderBottom: '1px solid var(--line)' }}>
          <span style={{ ...avatar(30, null), opacity: 0.5 }} />
          <span style={{ flex: 1, maxWidth: 160, height: 10, borderRadius: 4, background: 'var(--chip)' }} />
        </div>
      ))}
    </div>
  );
}

// ─── the widget (launcher + panel) ───────────────────────────────────────────────

const TAB_LABEL = { conversations: 'Conversations', requests: 'Demandes', contacts: 'Contacts' } as const;

// Launcher bottom offset: inside the Studio every screen ends in a dark bar / panel footer reaching
// the bottom-right corner, so the launcher (and the panel anchored above it) lifts clear of it.
const LAUNCHER_BOTTOM = 24;
const LAUNCHER_BOTTOM_STUDIO = 76;
const LAUNCHER_SIZE = 58;

export default function MessagingWidget() {
  const { account } = useSession();
  const myId = account?.id ?? null;
  // Inside the Studio every screen has controls in the bottom-right corner (« À toi », « ＋ Version »,
  // « Passer la main »), so there is no floating launcher there: the Studio bar's « Messages » control
  // toggles the widget, and the panel hangs under the bar instead of above the launcher.
  const pathname = usePathname();
  const inStudio = isStudioPath(pathname) || isCreatePath(pathname);
  const launcherBottom = inStudio ? LAUNCHER_BOTTOM_STUDIO : LAUNCHER_BOTTOM;
  const {
    totalUnread,
    conversations,
    conversationsState,
    connectionState,
    requests,
    requestsCount,
    panelState,
    activeConversationId,
    messagesState,
    typing,
    openWidget,
    closeWidget,
    openConversation,
    openDm,
    reloadConversations,
    addConversation,
    sendMessage,
  } = useMessaging();

  const [query, setQuery] = useState('');
  // MC-9 delta + 2026-07-26 amendment: three-tab filter — "Conversations" (open threads + own
  // outgoing requests), "Demandes" (incoming pending DM requests, with its own count badge) and
  // "Contacts" (the user's contacts, to start a 1:1 from here).
  const [tab, setTab] = useState<'conversations' | 'requests' | 'contacts'>('conversations');
  const [dmError, setDmError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // « Premier message » typed in « Nouvelle conversation »: sent once the new thread has loaded, so
  // the thread's first fetch can never overwrite the optimistic bubble.
  const [firstMessage, setFirstMessage] = useState<string | null>(null);
  // MC-10 round 2 (F10) — the viewer's block set (kind='block'), for DM-header reflection.
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  const fabRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const open = panelState === 'open';

  // ponytail: one GET per panel open (list capped at 200); move to a shared session store if a
  // third consumer of the block list appears.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getMyBlocks()
      .then((r) => {
        if (!cancelled) setBlockedIds(new Set(r.items.filter((i) => i.kind === 'block').map((i) => i.userId)));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Focus into the panel on open AND whenever the view switches (list↔thread, thread↔thread):
  // opening a conversation unmounts the focused list-row button, so without re-homing focus it
  // falls to <body> — outside the dialog — and the dialog's Escape handler stops firing.
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open, activeConversationId]);

  // ponytail: sends to the thread that opens next — the open follows the modal's submit at once.
  useEffect(() => {
    if (firstMessage && activeConversationId && messagesState === 'ready') {
      void sendMessage(activeConversationId, firstMessage);
      setFirstMessage(null);
    }
  }, [firstMessage, activeConversationId, messagesState, sendMessage]);

  // A request opened from the Demandes tab lives in `requests`, not `conversations`, until accepted.
  const activeConv = useMemo(
    () =>
      conversations.find((c) => c.id === activeConversationId) ??
      requests.find((c) => c.id === activeConversationId) ??
      null,
    [conversations, requests, activeConversationId],
  );

  const filtered = useMemo(() => {
    const source = tab === 'requests' ? requests : conversations;
    const q = query.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.participants.some((p) => p.name.toLowerCase().includes(q)),
    );
  }, [conversations, requests, tab, query]);

  // Widget is session-gated (renders on every page for authenticated users only).
  if (!account) return null;

  const badgeLabel = totalUnread > 0 ? `Messages, ${totalUnread} non lus` : 'Messages';

  return (
    <>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Messages"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            // A layer inside the panel (a message menu, « Aimé par », a confirm modal) takes its own
            // Escape first — closing the whole widget under it would lose the thread.
            const panel = panelRef.current;
            const inLayer = (e.target as HTMLElement).closest('[role="menu"], [role="dialog"]') !== panel;
            if (inLayer || panel?.querySelector('[role="menu"], [role="dialog"]')) return;
            closeWidget();
            fabRef.current?.focus();
          }}
          style={{
            position: 'fixed',
            right: inStudio ? 16 : 24,
            ...(inStudio ? { top: 60 } : { bottom: launcherBottom + LAUNCHER_SIZE + 14 }),
            zIndex: 40,
            width: 352,
            maxWidth: 'calc(100vw - 20px)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            border: '1px solid var(--ink)',
            borderRadius: 4,
            boxShadow: '0 14px 40px rgba(20,20,20,.3)',
            overflow: 'hidden',
            outline: 'none',
          }}
          className="ep-chat-panel"
        >
          {/* Ink bar header — near-black in both themes. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', background: 'var(--bar)', color: 'var(--bar-text)' }}>
            <span style={{ fontFamily: 'var(--font-display)', fontSize: 17, textTransform: 'uppercase', letterSpacing: '.03em' }}>Messages</span>
            {totalUnread > 0 && (
              <span style={{ fontSize: 11, fontWeight: 700, background: 'var(--red)', color: '#fff', borderRadius: 4, padding: '1px 7px' }}>{totalUnread}</span>
            )}
            <div style={{ flex: 1 }} />
            {/* ONE start-a-conversation trigger: the modal decides DM vs group from how many people
               are picked. */}
            <button
              type="button"
              onClick={() => setNewOpen(true)}
              className="ep-btn-compact ep-btn-compact--primary"
              style={{ fontSize: 12, padding: '5px 10px', minHeight: 28, whiteSpace: 'nowrap' }}
            >
              Nouveau
            </button>
            <button
              type="button"
              onClick={() => {
                closeWidget();
                fabRef.current?.focus();
              }}
              aria-label="Fermer"
              className="msg-tap"
              style={{ ...quietBtn, color: 'var(--bar-muted)', minWidth: 24, minHeight: 28 }}
            >
              <XIcon size={13} />
            </button>
          </div>

          {connectionState === 'reconnecting' && (
            <div role="status" style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', background: 'var(--surface2)', borderBottom: '1px solid var(--line)', padding: '6px 13px', textAlign: 'center' }}>
              Reconnexion…
            </div>
          )}

          {activeConv ? (
            <ChatThread
              conv={activeConv}
              blockedIds={blockedIds}
              onBlocked={(id) => setBlockedIds((s) => new Set(s).add(id))}
              onUnblocked={(id) =>
                setBlockedIds((s) => {
                  const next = new Set(s);
                  next.delete(id);
                  return next;
                })
              }
            />
          ) : (
            <>
              {/* The panel's one search field filters the active tab; then the three tabs. */}
              <div style={{ padding: '10px 13px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 9 }}>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label={tab === 'contacts' ? 'Rechercher un contact' : 'Rechercher une conversation'}
                  placeholder="Rechercher…"
                  className="ep-input"
                  style={{ padding: '8px 11px', fontSize: 12 }}
                />
                <div role="tablist" aria-label="Filtrer les messages" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['conversations', 'requests', 'contacts'] as const).map((t) => {
                    const active = tab === t;
                    const isReq = t === 'requests';
                    return (
                      <button
                        key={t}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={isReq && requestsCount > 0 ? `Demandes, ${requestsCount} en attente` : undefined}
                        onClick={() => {
                          setTab(t);
                          setDmError(null);
                          setQuery(''); // the one search field filters the ACTIVE tab — don't carry a query over
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          minHeight: 36,
                          padding: '0 11px',
                          fontSize: 12,
                          fontWeight: 700,
                          fontFamily: 'inherit',
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                          borderRadius: 4,
                          border: `1px solid ${active ? 'var(--ink)' : 'var(--line)'}`,
                          background: active ? 'var(--ink)' : 'var(--surface)',
                          color: active ? 'var(--paper)' : 'var(--ink)',
                        }}
                      >
                        {TAB_LABEL[t]}
                        {isReq && requestsCount > 0 && (
                          <span aria-hidden="true" style={{ background: 'var(--red)', color: '#fff', fontSize: 9, padding: '1px 5px', borderRadius: 4 }}>
                            {requestsCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* One branch for the whole body (review N4): the Contacts tab owns its own states. */}
              <div style={{ maxHeight: 'min(420px, 55dvh)', overflow: 'auto' }}>
                {tab === 'contacts' ? (
                  <ContactsTab
                    filter={query}
                    error={dmError}
                    onPick={async (userId) => {
                      setDmError(null);
                      // Same server path as every other DM entry point: dmPolicy (F-19) + blocks
                      // (MC-10) decide open thread / request / refusal — never the client.
                      const message = await openDm(userId);
                      if (message) setDmError(message);
                      else setTab('conversations');
                    }}
                  />
                ) : (
                  <>
                    {conversationsState === 'loading' && <SkeletonRows />}

                    {conversationsState === 'error' && (
                      <div role="alert" style={{ padding: 16, textAlign: 'center' }}>
                        <p style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger vos messages.</p>
                        <button type="button" onClick={reloadConversations} className="ep-btn-primary msg-tap">
                          Réessayer
                        </button>
                      </div>
                    )}

                    {conversationsState === 'ready' && filtered.length === 0 && (
                      <p style={{ padding: 20, margin: 0, textAlign: 'center', fontSize: 12, color: 'var(--muted2)' }}>
                        {tab === 'requests'
                          ? 'Aucune demande'
                          : query.trim()
                            ? 'Aucune conversation trouvée.'
                            : 'Aucune conversation pour l’instant.'}
                      </p>
                    )}

                    {conversationsState === 'ready' && filtered.length > 0 && (
                      <>
                        {filtered.map((c) => (
                          <ConversationRow
                            key={c.id}
                            conv={c}
                            myId={myId}
                            myName={account.displayName}
                            isTyping={Boolean(typing[c.id])}
                            onOpen={() => openConversation(c.id)}
                          />
                        ))}
                        <div style={{ padding: '11px 13px', fontSize: 11, fontWeight: 700, color: 'var(--muted2)', textAlign: 'center' }}>
                          {tab === 'requests' ? 'Aucune autre demande' : 'Aucune autre conversation'}
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Launcher (not drawn by the redesign): the round red button, bottom-right on every page but the
          Studio (its bar carries a « Messages » control instead). */}
      {!inStudio && (
      <button
        ref={fabRef}
        type="button"
        onClick={open ? closeWidget : openWidget}
        aria-label={badgeLabel}
        aria-expanded={open}
        className="ep-btn-primary"
        style={{
          position: 'fixed',
          right: 24,
          bottom: launcherBottom,
          zIndex: 40,
          width: LAUNCHER_SIZE,
          height: LAUNCHER_SIZE,
          padding: 0,
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <MailIcon size={24} />
        {totalUnread > 0 && (
          <span
            aria-hidden="true"
            style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 4, background: 'var(--ink)', color: 'var(--paper)', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px' }}
          >
            {totalUnread}
          </span>
        )}
      </button>
      )}

      {newOpen && (
        <NewConversationModal
          onClose={() => setNewOpen(false)}
          onFirstMessage={setFirstMessage}
          onCreated={(conv) => {
            setNewOpen(false);
            addConversation(conv);
            openConversation(conv.id);
          }}
        />
      )}
    </>
  );
}
