'use client';

// PUB-5: « Partager » modal. Copy-link field, native Web Share when the browser has it, and
// « Envoyer en message » which reuses the MC-9 contracts (POST /conversations then
// POST /conversations/:id/messages), one DM per recipient. The message carries the note + public link as
// text fallback and a { targetType, targetId } reference the widget renders as a preview card.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountSummary, ReachableUser, ShareMeta, ShareTargetType } from '@encre-et-plume/shared';
import { createConversation, getShare, sendMessage } from '../lib/api';
import { useScrollLock } from '../lib/useScrollLock';
import ReachableUserSearch from './messaging/ReachableUserSearch';
import GenreChip from './GenreChip';
import { XIcon } from './icons';

function focusTrap(e: React.KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return;
  const f = Array.from(root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled])'));
  if (!f.length) return;
  const first = f[0]!;
  const last = f[f.length - 1]!;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--ink2)', marginBottom: 6, display: 'block' };
const field: React.CSSProperties = { width: '100%', border: '1px solid var(--line)', borderRadius: 4, background: 'var(--surface)', color: 'var(--ink)', fontFamily: 'inherit', fontSize: 14, padding: '9px 11px', minHeight: 44 };

export default function ShareModal({
  targetType,
  targetId,
  account,
  onClose,
}: {
  targetType: ShareTargetType;
  targetId: string;
  account: AccountSummary | null;
  onClose: () => void;
}) {
  const [meta, setMeta] = useState<ShareMeta | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [picked, setPicked] = useState<ReachableUser[]>([]);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  // Recipients by id: successes accumulate across retries, failures stay picked so « Envoyer » retries only them.
  const [sentTo, setSentTo] = useState<ReachableUser[]>([]);
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  useScrollLock();

  // Focus into the dialog; give it back to the trigger on close.
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => trigger?.focus?.();
  }, []);

  useEffect(() => {
    let cancelled = false;
    getShare(targetType, targetId)
      .then((m) => !cancelled && setMeta(m))
      .catch(() => !cancelled && setLoadError(true));
    return () => {
      cancelled = true;
    };
  }, [targetType, targetId]);

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  const copy = useCallback(async () => {
    if (!meta) return;
    try {
      await navigator.clipboard.writeText(meta.url);
      setCopyFailed(false);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback: select the field so the person can copy by hand.
      setCopyFailed(true);
      linkRef.current?.select();
    }
  }, [meta]);

  async function send() {
    if (!meta || sending || picked.length === 0) return;
    setSending(true);
    // Text fallback (note + link) plus the normalized reference the widget renders as a preview card.
    const body = [note.trim(), meta.url].filter(Boolean).join('\n');
    const ok: ReachableUser[] = [];
    const ko: string[] = [];
    for (const p of picked) {
      try {
        const conv = await createConversation({ participantId: p.id });
        await sendMessage(conv.id, { body, share: { targetType, targetId } });
        ok.push(p);
      } catch {
        ko.push(p.id);
      }
    }
    setSentTo((cur) => [...cur, ...ok]);
    setFailedIds(ko);
    setPicked((cur) => cur.filter((p) => ko.includes(p.id)));
    setSending(false);
  }

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef.current))}
        style={{ width: 460, maxWidth: '100%', maxHeight: 'calc(100dvh - 48px)', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 4 }}
      >
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 18px', borderBottom: '1px solid var(--line)' }}>
          <div id="share-modal-title" style={{ fontFamily: 'var(--font-display)', fontSize: 19, textTransform: 'uppercase', lineHeight: 1 }}>
            Partager
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="ep-btn-secondary" style={{ minWidth: 44, minHeight: 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {loadError && (
            <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--red-text)' }}>
              Impossible de générer le lien, réessayez.
            </p>
          )}
          {!meta && !loadError && <p style={{ margin: 0, fontSize: 13, color: 'var(--ink2)' }}>Chargement…</p>}

          {meta && (
            <>
              <div>
                <label htmlFor="share-link" style={label}>
                  Lien public
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="share-link" ref={linkRef} readOnly value={meta.url} onFocus={(e) => e.currentTarget.select()} style={{ ...field, flex: 1, minWidth: 0 }} />
                  <button type="button" onClick={copy} className="ep-btn-primary" style={{ minHeight: 44, padding: '0 16px', fontWeight: 700 }}>
                    Copier
                  </button>
                </div>
                <p role="status" style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted)', minHeight: 16 }}>
                  {copied ? 'Lien copié' : copyFailed ? 'Copie impossible, copiez le lien sélectionné.' : ''}
                </p>
                {canNativeShare && (
                  <button
                    type="button"
                    onClick={() => void navigator.share({ title: meta.title, text: meta.description, url: meta.url }).catch(() => {})}
                    className="ep-btn-secondary"
                    style={{ minHeight: 44, padding: '0 16px', fontWeight: 700, marginTop: 4 }}
                  >
                    Partager via une application
                  </button>
                )}
              </div>

              <div>
                <span style={label}>Envoyer en message</span>
                {!account ? (
                  <Link href="/connexion" className="ep-btn-dark" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 16px', fontWeight: 700 }}>
                    Se connecter pour envoyer en message
                  </Link>
                ) : (
                  <>
                    <ReachableUserSearch
                      label="Destinataires"
                      placeholder="Rechercher un contact ou un nom…"
                      excludeIds={picked.map((p) => p.id)}
                      onPick={(u) => setPicked((cur) => (cur.some((p) => p.id === u.id) ? cur : [...cur, u]))}
                    />
                    {picked.length > 0 && (
                      <ul aria-label="Personnes sélectionnées" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, listStyle: 'none', margin: '10px 0 0', padding: 0 }}>
                        {picked.map((p) => (
                          <li key={p.id}>
                            <GenreChip label={p.name} onRemove={() => setPicked((cur) => cur.filter((s) => s.id !== p.id))} />
                          </li>
                        ))}
                      </ul>
                    )}
                    <label htmlFor="share-note" style={{ ...label, marginTop: 12 }}>
                      Note (facultatif)
                    </label>
                    <textarea id="share-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} style={{ ...field, resize: 'vertical' }} />
                    <div style={{ marginTop: 10 }}>
                      <button type="button" onClick={send} disabled={sending || picked.length === 0} className="ep-btn-primary" style={{ minHeight: 44, padding: '0 18px', fontWeight: 700 }}>
                        {sending ? 'Envoi…' : 'Envoyer'}
                      </button>
                    </div>
                    <div role="status" style={{ marginTop: 8, fontSize: 13 }}>
                      {sentTo.length > 0 && <p style={{ margin: 0 }}>Envoyé à {sentTo.map((u) => u.name).join(', ')}</p>}
                      {failedIds.length > 0 && (
                        <p style={{ margin: 0, color: 'var(--red-text)' }}>
                          Échec de l&apos;envoi à {picked.filter((p) => failedIds.includes(p.id)).map((p) => p.name).join(', ')}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
