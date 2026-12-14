'use client';

// PUB-2 — the comment thread of a chapter or an illustration: composer, comments with one level of
// replies, heart toggle (optimistic), « Signaler » in the overflow menu. The host picks the tone (light
// pages, dark reader) and renders its own heading through `heading(total)`.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  COMMENT_MAX,
  type AccountSummary,
  type ApiError,
  type CommentDto,
  type CommentTargetType,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { relativeTime } from '../../lib/notifications';
import { useReport } from '../../lib/useReport';
import { HeartIcon } from '../icons';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import { dotAvatar } from '../oeuvre/Sidebar';
import './comments.css';

type Tone = 'light' | 'reader';
const TONES: Record<Tone, React.CSSProperties> = {
  light: { '--cm-text': 'var(--ink)', '--cm-muted': 'var(--muted2)', '--cm-line': 'var(--line)', '--cm-input-bg': 'var(--surface)' } as React.CSSProperties,
  reader: { '--cm-text': 'var(--bar-text)', '--cm-muted': 'var(--bar-muted)', '--cm-line': 'var(--bar-line)', '--cm-input-bg': 'transparent' } as React.CSSProperties,
};

const messageOf = (e: unknown) => (e as Partial<ApiError>)?.message ?? 'Une erreur est survenue, réessayez.';

function Composer({
  label,
  placeholder,
  onSubmit,
  onCancel,
  submitClass,
}: {
  label: string;
  placeholder: string;
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
  submitClass: string;
}) {
  const id = useRef(`cm-${Math.random().toString(36).slice(2, 8)}`).current;
  const [body, setBody] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = body.trim().length === 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (empty || pending) return;
    setPending(true);
    setError(null);
    try {
      await onSubmit(body.trim());
      setBody('');
    } catch (err) {
      setError(messageOf(err)); // the typed text stays
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        className="ep-cm-input"
        rows={2}
        value={body}
        maxLength={COMMENT_MAX}
        onChange={(e) => setBody(e.target.value)}
        placeholder={placeholder}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, color: 'var(--cm-muted)', marginRight: 'auto' }} aria-live="off">
          {body.length}/{COMMENT_MAX}
        </span>
        {onCancel && (
          <button type="button" onClick={onCancel} className="ep-btn-secondary" style={{ padding: '10px 15px', minHeight: 44 }}>
            Annuler
          </button>
        )}
        <button type="submit" disabled={empty || pending} aria-busy={pending} className={submitClass} style={{ padding: '10px 15px', minHeight: 44, whiteSpace: 'nowrap' }}>
          {pending ? 'Publication…' : 'Publier'}
        </button>
      </div>
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
          {error}
        </p>
      )}
    </form>
  );
}

function CommentItem({
  c,
  account,
  canReply,
  onReply,
  onReport,
  submitClass,
}: {
  c: CommentDto;
  account: AccountSummary | null;
  canReply: boolean;
  onReply?: (parent: CommentDto, body: string) => Promise<void>;
  onReport: (id: string) => void;
  submitClass: string;
}) {
  const router = useRouter();
  const [hearts, setHearts] = useState(c.heartCount);
  const [hearted, setHearted] = useState(c.viewerHearted);
  const [heartError, setHeartError] = useState(false);
  const [replying, setReplying] = useState(false);
  const busy = useRef(false);

  async function toggleHeart() {
    if (!account) return router.push('/connexion');
    if (busy.current) return;
    busy.current = true;
    const next = !hearted;
    setHearted(next);
    setHearts((n) => n + (next ? 1 : -1));
    setHeartError(false);
    try {
      const res = await api.heartComment(c.id, next);
      setHearts(res.heartCount);
      setHearted(res.viewerHearted);
    } catch {
      setHearted(!next);
      setHearts((n) => n + (next ? -1 : 1));
      setHeartError(true);
    } finally {
      busy.current = false;
    }
  }

  return (
    <li style={{ listStyle: 'none', display: 'flex', gap: 10 }}>
      <span aria-hidden="true" style={{ ...dotAvatar(28, c.authorAvatar), marginTop: 2 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <Link href={`/${c.authorSlug}`} style={{ fontSize: 13, fontWeight: 700, color: 'var(--cm-text)', textDecoration: 'none' }}>
            {c.authorName}
          </Link>
          <time dateTime={c.createdAt} style={{ fontSize: 11, color: 'var(--cm-muted)' }}>
            {relativeTime(c.createdAt)}
          </time>
          {!c.hidden && account && account.id !== c.authorId && (
            <span style={{ marginLeft: 'auto' }}>
              <OverflowMenu label={`Actions sur le commentaire de ${c.authorName}`} width={180} triggerStyle={{ background: 'transparent', color: 'var(--cm-text)', borderColor: 'var(--cm-line)' }}>
                {(close) => (
                  <MenuItem
                    onClick={() => {
                      close();
                      onReport(c.id);
                    }}
                  >
                    Signaler
                  </MenuItem>
                )}
              </OverflowMenu>
            </span>
          )}
        </div>

        {c.hidden ? (
          <p style={{ margin: '4px 0 0', fontSize: 13, fontStyle: 'italic', color: 'var(--cm-muted)' }}>Commentaire masqué</p>
        ) : (
          <>
            <p style={{ margin: '4px 0 0', fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.body}</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ep-cm-act"
                onClick={toggleHeart}
                aria-pressed={hearted}
                aria-label={hearted ? `Retirer le j'aime du commentaire de ${c.authorName}` : `Aimer le commentaire de ${c.authorName}`}
              >
                <HeartIcon size={12} filled={hearted} /> {hearts}
              </button>
              {canReply && onReply && (
                <button type="button" className="ep-cm-act" onClick={() => setReplying((v) => !v)} aria-expanded={replying}>
                  Répondre
                </button>
              )}
            </div>
            {heartError && (
              <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
                Impossible de modifier le j&apos;aime, réessayez.
              </p>
            )}
          </>
        )}

        {replying && onReply && (
          <div style={{ marginTop: 6 }}>
            <Composer
              label={`Répondre à ${c.authorName}`}
              placeholder="Votre réponse…"
              submitClass={submitClass}
              onCancel={() => setReplying(false)}
              onSubmit={async (body) => {
                await onReply(c, body);
                setReplying(false);
              }}
            />
          </div>
        )}

        {c.replies.length > 0 && (
          <ul className="ep-cm-replies" style={{ margin: '10px 0 0', padding: '0 0 0 12px' }}>
            {c.replies.map((r) => (
              <CommentItem key={r.id} c={r} account={account} canReply={false} onReport={onReport} submitClass={submitClass} />
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

export default function CommentThread({
  targetType,
  targetId,
  account,
  tone = 'light',
  heading,
  composerPlaceholder = 'Ajouter un commentaire…',
}: {
  targetType: CommentTargetType;
  targetId: string;
  account: AccountSummary | null;
  tone?: Tone;
  /** The host's heading, given the live total. */
  heading?: (total: number) => React.ReactNode;
  composerPlaceholder?: string;
}) {
  const report = useReport(account);
  const [items, setItems] = useState<CommentDto[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [allowComments, setAllowComments] = useState(true);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const submitClass = tone === 'reader' ? 'ep-btn-primary' : 'ep-btn-dark';
  const accountId = account?.id;

  const load = useCallback(
    (after?: string) => {
      if (after) setMore(true);
      else setState('loading');
      return api
        .getComments(targetType, targetId, after)
        .then((res) => {
          setItems((prev) => (after ? [...prev, ...res.items] : res.items));
          setTotal(res.total);
          setCursor(res.nextCursor);
          setAllowComments(res.allowComments);
          setState('ready');
        })
        .catch(() => setState('error'))
        .finally(() => setMore(false));
    },
    [targetType, targetId],
  );

  // accountId: a sign-in changes which hearts are the viewer's, and the blocked authors.
  useEffect(() => {
    void load();
  }, [load, accountId]);

  async function publish(body: string, parent?: CommentDto) {
    const created = await api.postComment({ targetType, targetId, body, ...(parent ? { parentId: parent.id } : {}) });
    setTotal((n) => n + 1);
    setItems((prev) =>
      parent
        ? prev.map((c) => (c.id === parent.id ? { ...c, replies: [...c.replies, created] } : c))
        : [created, ...prev],
    );
  }

  return (
    <div className="ep-cm" style={TONES[tone]}>
      {heading?.(total)}

      {!account ? (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--cm-muted)' }}>
          <Link href="/connexion" style={{ color: 'var(--cm-text)', fontWeight: 700 }}>
            Connectez-vous
          </Link>{' '}
          pour commenter.
        </p>
      ) : allowComments ? (
        <Composer label="Ajouter un commentaire" placeholder={composerPlaceholder} submitClass={submitClass} onSubmit={(b) => publish(b)} />
      ) : (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--cm-muted)' }}>Les commentaires sont désactivés pour ce chapitre.</p>
      )}

      {state === 'loading' && (
        <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span className="sr-only">Chargement des commentaires</span>
          <div className="ep-cm-skel" aria-hidden="true" />
          <div className="ep-cm-skel" aria-hidden="true" />
        </div>
      )}
      {state === 'error' && (
        <div role="alert" style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
          <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>Impossible de charger les commentaires.</span>
          <button type="button" className="ep-btn-secondary" style={{ padding: '10px 15px', minHeight: 44 }} onClick={() => void load()}>
            Réessayer
          </button>
        </div>
      )}
      {state === 'ready' && items.length === 0 && (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--cm-muted)' }}>Aucun commentaire pour le moment. Lancez la discussion.</p>
      )}
      {items.length > 0 && (
        <ul style={{ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {items.map((c) => (
            <CommentItem
              key={c.id}
              c={c}
              account={account}
              canReply={!!account && allowComments}
              onReply={(parent, body) => publish(body, parent)}
              onReport={(id) => report.open({ type: 'comment', id })}
              submitClass={submitClass}
            />
          ))}
        </ul>
      )}
      {cursor && (
        <button type="button" className="ep-btn-secondary" disabled={more} onClick={() => void load(cursor)} style={{ alignSelf: 'flex-start', padding: '10px 15px', minHeight: 44 }}>
          {more ? 'Chargement…' : 'Voir plus de commentaires'}
        </button>
      )}
      {report.element}
    </div>
  );
}
