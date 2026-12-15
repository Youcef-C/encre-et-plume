'use client';

// Studio 2B — the editor's right panel « Commentaires · N »: a Corrections filter, the comment cards
// (correction tag + « Assignée à … », Résoudre / Répondre, « Résolu par … ») and the bottom composer
// (« Sélectionnez un passage à corriger… » + Commenter / Corriger). Behaviour is CS-4/CS-5/CS-15/CS-22:
// range-anchored comments, durable anchors, author-only delete, scenario corrections from a selection.
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { CORRECTION_STATUS_LABELS, type CaseCommentDto, type CorrectionStatus, type CreateCaseCommentRequest } from '@encre-et-plume/shared';
import { commentColor, encodeCommentAnchor, quoteChanged, resolveCommentRange } from '../editor/richtext/comment-highlight';
import ConfirmDialog from '../projet/ConfirmDialog';
import Parts from '../Parts';
import OnBrandSelect from '../form/OnBrandSelect';
import { TrashIcon } from '../icons';
import { Splitter, usePanelSize } from '../studio/Resizable';

export interface CommentsPeer {
  name: string;
  color: string;
}

type Filter = 'tout' | 'corrections' | 'commentaires';
const FILTER_LABELS: Record<Filter, string> = { tout: 'Tout', corrections: 'Corrections', commentaires: 'Commentaires' };

const DAY = 86_400_000;
/** « hier », « lun. », 09:14 today, else « 12 déc. » — the card's time stamp. */
function when(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const t = d.getTime();
  if (t >= today) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (t >= today - DAY) return 'hier';
  if (t >= today - 6 * DAY) return d.toLocaleDateString('fr-FR', { weekday: 'short' });
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

const isOpenCorrection = (c: CaseCommentDto) => !!c.correction && c.correction.status !== 'corrige';
const isResolved = (c: CaseCommentDto) => c.correction?.status === 'corrige';

/** Studio 6A — the novel manuscript's panel: « Commentaires · N | Versions · N » tabs, open first,
 *  « ＋ Commenter » opens the composer, a version footer. A plain comment has no resolved flag of its
 *  own, so it reads resolved once a NEWER version answers it — the server's « Validé » gate uses the
 *  same rule (comments filed against the current version stay open). */
export interface NovelPanel {
  headVersion: number | null;
  /** Who cut version N — « Résolu par Théo » names the author of the version after the comment. */
  versionAuthor: (version: number) => string | undefined;
  versionCount: number;
  /** The « Versions » tab body. */
  versions: React.ReactNode;
  /** « v12 ▾ · Théo · il y a 40 min » + « ＋ Version »; `showVersions` opens the Versions tab. */
  footer: (showVersions: () => void) => React.ReactNode;
  /** « Résoudre » = cut a version (it answers every open comment); absent without « Écriture ». */
  onResolve?: () => void;
}

/** « §2 » — the 1-based paragraph holding a position. */
function paragraphAt(editor: Editor | null, pos: number): number | null {
  if (!editor) return null;
  let n = 0;
  let found: number | null = null;
  editor.state.doc.descendants((node, at) => {
    if (found != null) return false;
    if (!node.isTextblock) return true;
    n += 1;
    if (pos >= at && pos <= at + node.nodeSize) found = n;
    return false;
  });
  return found;
}

export default function CommentsPanel({
  comments,
  typingPeer,
  canComment,
  editor,
  documentId,
  showCases,
  canCorrect,
  correctionHint,
  deepLink,
  commentInputRef,
  onAddComment,
  onCommentAdded,
  onCreateCorrection,
  meId,
  liveTexts,
  onDelete,
  onCorrectionStatus,
  onCorrectionAssign,
  members,
  notify,
  revealTop,
  novel,
  widthHandle,
}: {
  comments: CaseCommentDto[];
  typingPeer: CommentsPeer | null;
  /** False until the scenario has a document (a blank planche before its first save). */
  canComment: boolean;
  editor: Editor | null;
  /** CS-5 — the scenario document id (null before the first save materializes it). */
  documentId: string | null;
  /** Cases mode labels a card « Case N »; the chapter's prose has no cases. */
  showCases: boolean;
  /** « Corriger » files a planche correction — the chapter scenario has no planche to file it on. */
  canCorrect: boolean;
  correctionHint?: string;
  deepLink: { from: number; to: number } | null;
  commentInputRef: React.RefObject<HTMLTextAreaElement | null>;
  onAddComment: (caseNo: number, body: CreateCaseCommentRequest) => Promise<CaseCommentDto>;
  onCommentAdded: (c: CaseCommentDto) => void;
  onCreateCorrection: (body: { anchor: { documentId: string; from: number; to: number; quote: string; relFrom?: string; relTo?: string }; description: string; caseNo: number }) => Promise<unknown>;
  meId: string;
  liveTexts: Map<string, string>;
  onDelete: (c: CaseCommentDto) => Promise<void>;
  onCorrectionStatus: (c: CaseCommentDto, status: CorrectionStatus) => Promise<void>;
  onCorrectionAssign: (c: CaseCommentDto, assigneeId: string | null) => Promise<void>;
  members: { accountId: string; displayName: string }[];
  notify: (msg: string) => void;
  /** Viewport y below the sticky chrome where a revealed passage should land. */
  revealTop: number;
  novel?: NovelPanel;
  /** The panel's width splitter — the grid column it sizes belongs to the editor. */
  widthHandle?: React.ReactNode;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('tout');
  const [, forceRender] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<CaseCommentDto | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  // Item 5 / CS-22 — the selected range the next comment anchors to, with its DURABLE anchor encoded at
  // capture time (the one moment the absolute pair is provably correct).
  const [range, setRange] = useState<{ from: number; to: number; quote: string; relFrom?: string; relTo?: string } | null>(null);
  const [tab, setTab] = useState<'comments' | 'versions'>('comments');
  const [composing, setComposing] = useState(false);
  // ≥900 the writing area's height is draggable (the list above gives way); 56px = the textarea's 2 rows.
  const composerSize = usePanelSize(novel ? 'novel-composer' : 'editeur-composer', 56, 40, 320);

  useEffect(() => {
    if (!editor) return;
    const onSel = () => {
      forceRender((n) => n + 1);
      const { from, to, empty } = editor.state.selection;
      if (empty) {
        setRange(null);
      } else {
        const quote = editor.state.doc.textBetween(from, to, ' ').trim();
        const rel = encodeCommentAnchor(editor.state, from, to); // null until the Yjs binding is ready
        setRange(quote ? { from, to, quote, ...(rel ?? {}) } : null);
      }
    };
    editor.on('selectionUpdate', onSel);
    return () => {
      editor.off('selectionUpdate', onSel);
    };
  }, [editor]);

  const currentCaseNo = caseNoAtSelection(editor);

  const submit = async (e: React.FormEvent | React.KeyboardEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setError('Le commentaire ne peut pas être vide');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await onAddComment(
        currentCaseNo,
        range
          ? {
              text: trimmed,
              anchorFrom: range.from,
              anchorTo: range.to,
              quote: range.quote,
              ...(range.relFrom && range.relTo ? { anchorRelFrom: range.relFrom, anchorRelTo: range.relTo } : {}),
            }
          : { text: trimmed },
      );
      onCommentAdded(created);
      setText('');
      if (novel) setComposing(false);
    } catch (err) {
      setError((err as { message?: string })?.message ?? 'Impossible d’ajouter le commentaire');
    } finally {
      setBusy(false);
    }
  };

  // CS-5 — « Corriger »: a scenario Correction reusing the comment text-anchor (needs a selection + doc).
  const requestCorrection = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError('Décrivez la correction demandée');
      return;
    }
    if (!range || !documentId) {
      setError('Sélectionnez le passage à corriger');
      return;
    }
    setCorrectionBusy(true);
    setError(null);
    try {
      await onCreateCorrection({
        anchor: { documentId, from: range.from, to: range.to, quote: range.quote, ...(range.relFrom && range.relTo ? { relFrom: range.relFrom, relTo: range.relTo } : {}) },
        description: trimmed,
        caseNo: currentCaseNo,
      });
      setText('');
      notify('Demande de correction envoyée, suivez-la dans l’Atelier');
    } catch (err) {
      setError((err as { message?: string })?.message ?? 'Impossible d’envoyer la demande de correction');
    } finally {
      setCorrectionBusy(false);
    }
  };

  // « voir dans le texte » — through the DURABLE anchor when the editor resolves one, else the stored pair.
  const revealComment = (c: CaseCommentDto) => {
    if (!editor) return;
    const live = resolveCommentRange(editor.state, c.id);
    if (live) return revealRange(live.from, live.to);
    if (c.anchorFrom != null && c.anchorTo != null) revealRange(c.anchorFrom, c.anchorTo);
  };

  const revealRange = (from: number, to: number) => {
    if (!editor) return;
    const size = editor.state.doc.content.size;
    if (from < 0 || to > size || to <= from) return;
    editor.chain().focus().setTextSelection({ from, to }).run();
    if (typeof window === 'undefined') return;
    let top: number;
    try {
      top = editor.view.coordsAtPos(from).top;
    } catch {
      return;
    }
    const target = Math.max(revealTop + 24, window.innerHeight * 0.22); // clear of the sticky chrome
    window.scrollTo({ top: Math.max(0, window.scrollY + (top - target)), behavior: 'smooth' });
  };

  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (!editor || !deepLink || deepLinkDone.current) return;
    deepLinkDone.current = true;
    revealRange(deepLink.from, deepLink.to);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, deepLink]);

  const reply = (c: CaseCommentDto) => {
    setText((t) => (t.startsWith(`@${c.authorName}`) ? t : `@${c.authorName} ${t}`));
    commentInputRef.current?.focus();
  };

  const order = new Map(comments.map((c, i) => [c.id, i]));
  const names = new Map(members.map((m) => [m.accountId, m.displayName]));
  const superseded = (c: CaseCommentDto) => !!novel && novel.headVersion != null && c.version != null && c.version !== novel.headVersion;
  const resolvedOf = (c: CaseCommentDto) => isResolved(c) || superseded(c);
  const filtered = comments.filter((c) => (novel || filter === 'tout' ? true : filter === 'corrections' ? !!c.correction : !c.correction));
  // « Ouverts d'abord » (novel): a stable partition, open comments on top.
  const shown = novel ? [...filtered.filter((c) => !resolvedOf(c)), ...filtered.filter(resolvedOf)] : filtered;
  const unresolved = comments.filter((c) => !resolvedOf(c)).length;
  const now = Date.now();
  const showComposer = !novel || composing;

  return (
    <aside className="ep-ed-right" aria-label="Commentaires">
      {widthHandle}
      <div className="ep-ed-sidepanel">
        {novel && (
          <div className="ep-ed-tabs" role="tablist" aria-label="Panneau">
            <button type="button" role="tab" aria-selected={tab === 'comments'} onClick={() => setTab('comments')}>
              <Parts items={['Commentaires', comments.length]} />
            </button>
            <button type="button" role="tab" aria-selected={tab === 'versions'} onClick={() => setTab('versions')}>
              <Parts items={['Versions', novel.versionCount]} />
            </button>
          </div>
        )}
        {novel && tab === 'versions' ? (
          <div className="ep-comments-scroll">{novel.versions}</div>
        ) : (
          <>
        {novel ? (
          <div className="ep-ed-right-head ep-ed-right-head--novel">
            <span className="ep-ed-open-first">Ouverts d&apos;abord</span>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              className="ep-btn-primary ep-ed-commenter"
              disabled={!canComment}
              aria-expanded={composing}
              onClick={() => {
                setComposing(true);
                setTimeout(() => commentInputRef.current?.focus(), 0);
              }}
            >
              ＋ Commenter
            </button>
          </div>
        ) : (
        <div className="ep-ed-right-head">
          <span className="ep-ed-eyebrow">Commentaires</span>
          {unresolved > 0 && <span className="ep-ed-badge" aria-label={`${unresolved} à traiter`}>{unresolved}</span>}
          <div style={{ flex: 1 }} />
          <OnBrandSelect
            aria-label="Filtrer les commentaires"
            value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}
            style={{ border: 'none', background: 'transparent', padding: '4px 0', fontSize: 11, color: 'var(--muted)', width: 'auto' }}
          >
            {(Object.keys(FILTER_LABELS) as Filter[]).map((f) => (
              <option key={f} value={f}>
                {FILTER_LABELS[f]}
              </option>
            ))}
          </OnBrandSelect>
        </div>
        )}

        {typingPeer && (
          <div className="ep-ed-typing" style={{ color: typingPeer.color }} aria-live="polite">
            <span style={{ display: 'flex', gap: 3 }} aria-hidden="true">
              {[0, 0.2, 0.4].map((d) => (
                <span key={d} style={{ width: 5, height: 5, borderRadius: '50%', background: typingPeer.color, display: 'block', animation: `epType 1.2s infinite ${d}s` }} />
              ))}
            </span>
            {typingPeer.name} écrit…
          </div>
        )}

        <div className="ep-comments-scroll ep-ed-cards">
          {shown.length === 0 && <div className="ep-ed-empty">{comments.length === 0 ? 'Aucun commentaire' : 'Rien dans ce filtre'}</div>}
          {shown.map((c) => {
            const i = order.get(c.id) ?? 0;
            const resolved = resolvedOf(c);
            const open = novel ? !resolved : isOpenCorrection(c);
            const canStatus = c.correction != null && (c.authorId === meId || c.correction.assigneeId === meId);
            const current = liveTexts.get(c.id);
            const changed = c.quote != null && current !== undefined && quoteChanged(c.quote, current);
            const resolver = c.correction?.resolvedById
              ? names.get(c.correction.resolvedById)
              : superseded(c)
                ? novel!.versionAuthor(c.version! + 1)
                : undefined;
            const para = novel && c.anchorFrom != null ? paragraphAt(editor, c.anchorFrom) : null;
            const where = [showCases && `Case ${c.caseNo}`, novel && (para != null ? `§${para}` : 'Général')].filter(Boolean);
            return (
              <div key={c.id} className="ep-ed-card" data-open={open || undefined} data-resolved={resolved || undefined}>
                <div className="ep-ed-card-head">
                  <span aria-hidden="true" className="ep-ed-dot-avatar" />
                  <b>{c.authorName}</b>
                  <span className="ep-ed-card-meta">
                    {/* A lone time stamp stays regular; with a place before it, the place leads. */}
                    {where.length ? <Parts items={[...where, when(c.createdAt, now)]} /> : when(c.createdAt, now)}
                  </span>
                  {c.authorId === meId && (
                    <button
                      type="button"
                      aria-label="Supprimer le commentaire"
                      title="Supprimer le commentaire"
                      disabled={deletingId === c.id}
                      onClick={() => setConfirmDelete(c)}
                      className="ep-ed-icon-btn"
                      style={{ marginLeft: 'auto' }}
                    >
                      <TrashIcon size={13} />
                    </button>
                  )}
                </div>
                {c.quote && (
                  <div className="ep-ed-quote" style={{ borderLeftColor: open ? 'var(--red)' : commentColor(i) }}>
                    <div className="ep-ed-clamp">
                      « {c.quote} »{changed && <span className="ep-ed-changed"> modifié</span>}
                    </div>
                    {changed && current !== '' && <div className="ep-ed-clamp">maintenant : « {current} »</div>}
                    {c.anchorFrom != null && c.anchorTo != null && (
                      <button type="button" onClick={() => revealComment(c)} className="ep-ed-link-btn">
                        voir dans le texte
                      </button>
                    )}
                  </div>
                )}
                <div>{c.text}</div>
                {c.correction && !resolved && (
                  <div className="ep-ed-card-row">
                    <span className="ep-ed-tag">
                      <Parts items={['Correction', c.correction.status !== 'a_corriger' && CORRECTION_STATUS_LABELS[c.correction.status]]} />
                    </span>
                    {canStatus ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--muted)', minWidth: 0 }}>
                        Assignée à
                        <OnBrandSelect
                          aria-label="Assignée à"
                          value={c.correction.assigneeId ?? ''}
                          disabled={statusBusyId === c.id}
                          onChange={(e) => {
                            const next = e.target.value || null;
                            if (next === (c.correction!.assigneeId ?? null)) return;
                            setStatusBusyId(c.id);
                            void onCorrectionAssign(c, next).finally(() => setStatusBusyId((id) => (id === c.id ? null : id)));
                          }}
                          style={{ border: 'none', background: 'transparent', padding: '2px 0', fontSize: 11, width: 'auto', color: 'var(--ink)' }}
                        >
                          <option value="">personne</option>
                          {members.map((m) => (
                            <option key={m.accountId} value={m.accountId}>
                              {m.displayName}
                            </option>
                          ))}
                        </OnBrandSelect>
                      </span>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {c.correction.assigneeId ? (
                          <>
                            Assignée à <b>{names.get(c.correction.assigneeId) ?? '…'}</b>
                          </>
                        ) : (
                          'Non assignée'
                        )}
                      </span>
                    )}
                  </div>
                )}
                {resolved ? (
                  <div className="ep-ed-resolved">{resolver ? `Résolu par ${resolver}` : 'Résolu'}</div>
                ) : (
                  <div className="ep-ed-card-actions">
                    {novel?.onResolve && !c.correction && (
                      <button
                        type="button"
                        className="ep-btn-dark ep-ed-card-btn"
                        title="Enregistrer une version résout les commentaires ouverts"
                        onClick={novel.onResolve}
                      >
                        Résoudre
                      </button>
                    )}
                    {c.correction && (
                      <button
                        type="button"
                        className="ep-btn-dark ep-ed-card-btn"
                        disabled={!canStatus || statusBusyId === c.id}
                        title={canStatus ? undefined : 'Seuls l’auteur et la personne assignée peuvent résoudre'}
                        onClick={() => {
                          setStatusBusyId(c.id);
                          void onCorrectionStatus(c, 'corrige').finally(() => setStatusBusyId((id) => (id === c.id ? null : id)));
                        }}
                      >
                        Résoudre
                      </button>
                    )}
                    <button type="button" className="ep-btn-secondary ep-ed-card-btn" onClick={() => reply(c)} disabled={!canComment}>
                      Répondre
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {!showComposer ? null : canComment ? (
          <form onSubmit={submit} className="ep-comment-composer ep-ed-composer" style={{ '--ed-composer': `${composerSize.size}px` } as React.CSSProperties}>
            <Splitter {...composerSize} edge="start" orientation="horizontal" label="Redimensionner la zone de commentaire" minViewport={900} />
            {range && (
              <div className="ep-ed-quote ep-ed-clamp" style={{ borderLeftColor: 'var(--red)', fontStyle: 'italic' }}>
                « {range.quote} »
              </div>
            )}
            <textarea
              id="ep-comment-input"
              ref={commentInputRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                // Enter validates the comment; Shift+Enter inserts a newline.
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submit(e);
                }
              }}
              placeholder={range ? 'Votre remarque sur ce passage…' : 'Sélectionnez un passage à corriger…'}
              aria-label={range ? 'Commenter la sélection' : 'Ajouter un commentaire'}
              aria-invalid={!!error}
              rows={2}
              className="ep-ed-textarea"
            />
            {error && (
              <div role="alert" className="ep-ed-error">
                {error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="submit" disabled={busy || correctionBusy} className="ep-btn-secondary ep-ed-card-btn">
                Commenter
              </button>
              {novel && (
                <button type="button" className="ep-btn-secondary ep-ed-card-btn" onClick={() => setComposing(false)}>
                  Annuler
                </button>
              )}
              {!novel && (
              <button
                type="button"
                onClick={() => void requestCorrection()}
                disabled={!canCorrect || busy || correctionBusy || !range || !documentId}
                title={!canCorrect ? correctionHint : !documentId ? 'Enregistrez d’abord le scénario' : !range ? 'Sélectionnez un passage à corriger' : undefined}
                className="ep-btn-primary ep-ed-card-btn"
              >
                {correctionBusy ? 'Envoi…' : 'Corriger'}
              </button>
              )}
            </div>
          </form>
        ) : (
          <p className="ep-comment-composer ep-ed-composer ep-ed-empty">Enregistrez d’abord le scénario pour commenter.</p>
        )}
          </>
        )}
        {novel?.footer(() => setTab('versions'))}
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title="Supprimer ce commentaire ?"
          confirmLabel="Supprimer"
          onConfirm={() => {
            const c = confirmDelete;
            setConfirmDelete(null);
            setDeletingId(c.id);
            void onDelete(c).finally(() => setDeletingId((id) => (id === c.id ? null : id)));
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </aside>
  );
}

/** The case number containing the caret; 1 for a fresh doc (and for the chapter's prose). */
export function caseNoAtSelection(editor: Editor | null): number {
  if (!editor) return 1;
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === 'caseBlock') return Number(node.attrs.no) || 1;
  }
  return 1;
}

