'use client';

// Studio 2B « Étape 3 · Éditeur » — ONE editor, two documents: « Cases · planche NN » (this route,
// /projet/[slug]/editeur/[pageId]: the planche's scenario as case blocks) and « Scénario · chapitre N »
// (the chapter's continuous scenario, mounted by studio/ScenarioTab). The Studio bar + tab row come
// from the route layout; this draws the document bar, the formatting row, the chapter/planches rail,
// the case canvas, the comments panel and the dark planche bar.
// Engine (unchanged from CS-4/CS-21/CS-22): TipTap v3 + Yjs over the /editor WS namespace, background
// compaction (no « Enregistrer »), explicit version snapshots, compare, per-case comments with durable
// anchors, live presence + named carets.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as Y from 'yjs';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import {
  COLLAB_COLORS,
  chapterPageNumbers,
  countSignes,
  readingMinutes,
  type AssetItem,
  type AssetVersionItem,
  type AutosaveDocumentRequest,
  type CaseCommentDto,
  type CorrectionStatus,
  type CreateCaseCommentRequest,
  type EditorAwarenessState,
  type EditorDocumentResponse,
  type SnapshotVersionRequest,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { LINK_PROPOSED_NOTICE, PROPOSED_NOTICE, uploadAssetFile, validateAssetFile } from '../../lib/assetUpload';
import { EditorCollabProvider, type CollabStatus } from '../../lib/editor-collab';
import { buildRichTextExtensions } from '../editor/richtext/core';
import { AddCaseShortcut, EmptyCaseEnter, plancheExtensions, blankPlancheDoc, casePlaceholder } from '../editor/richtext/planche-schema';
import { commentRangesFrom, commentColor, resolveCommentTexts } from '../editor/richtext/comment-highlight';
import { novelExtensions } from '../editor/richtext/novel-schema';
import { useMaybeStudioProject } from '../studio/StudioProject';
import { STAGE_META } from '../studio/PlanchesTab';
import { MenuHead, MenuRow } from '../studio/ContextMenu';
import { Splitter, usePanelSize } from '../studio/Resizable';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import VersionSheet from './VersionSheet';
import CompareVersionsModal from './CompareVersionsModal';
import SnapshotConfirmModal from './SnapshotConfirmModal';
import CommentsPanel, { type NovelPanel } from './CommentsPanel';
import EditorToolbar from './EditorToolbar';
import ZoomControl from './ZoomControl';
import { SHEET_W, WHEEL_STEP, fitZoom, stepZoom, useEditorZoom } from './zoom';
import { CaretDownIcon } from '../icons';
import './editeur.css';
import { useReadOnly } from '../../lib/viewAs';

const colorForId = (id: string): string => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return COLLAB_COLORS[h % COLLAB_COLORS.length];
};

// CS-21 — the idle window before the client compacts. ~5s: long enough that a normal typing burst is
// one request, short enough that a crashed tab leaves only seconds of update log behind (and the F-8
// `scenario-compaction` job sweeps up whatever it still leaves).
const COMPACT_IDLE_MS = 5000;
/** The Studio bar is sticky above the editor's own sticky rows. */
const STUDIO_BAR_H = 52;

const pad = (n: number) => String(n).padStart(2, '0');

interface Peer {
  id: string;
  name: string;
  color: string;
  role: 'pen' | 'brush';
  typing: boolean;
  avatar: string | null;
}

/** Which document the editor is bound to. */
export type EditorTarget = { kind: 'page'; pageId: string; assetId?: string } | { kind: 'chapter'; chapterId: string };

/** What both loaders return (EditorDocumentResponse for a planche, ChapterScenarioResponse for a chapter). */
export type EditorInitial = Pick<EditorDocumentResponse, 'asset' | 'documentId' | 'ydocState' | 'contentJson' | 'initialHtml' | 'comments' | 'members' | 'canMerge'> & {
  chapter: { id: string; number: number; title: string | null } | null;
  hasDessin?: boolean;
  plancheNo?: number;
};

/** The REST seams for one document: page-keyed (planche) or chapter-keyed (chapter scenario). */
function docApiFor(t: EditorTarget) {
  if (t.kind === 'page') {
    return {
      collab: t.pageId as string | { chapterId: string },
      assetParam: t.assetId,
      autosave: (body: AutosaveDocumentRequest, assetId?: string) => api.autosaveEditorDocument(t.pageId, body, assetId),
      snapshot: (body: SnapshotVersionRequest, assetId?: string) => api.snapshotEditorVersion(t.pageId, body, assetId),
      addComment: (caseNo: number, body: CreateCaseCommentRequest) => api.addCaseComment(t.pageId, caseNo, body, t.assetId),
      deleteComment: (id: string) => api.deleteCaseComment(t.pageId, id, t.assetId),
      versionHtml: async (assetId: string, v: number) => (await api.getReview(t.pageId, { file: assetId, from: v, to: v })).selected?.fromHtml ?? null,
    };
  }
  return {
    collab: { chapterId: t.chapterId } as string | { chapterId: string },
    assetParam: undefined as string | undefined,
    autosave: (body: AutosaveDocumentRequest) => api.autosaveChapterScenario(t.chapterId, body),
    snapshot: (body: SnapshotVersionRequest) => api.snapshotChapterScenario(t.chapterId, body),
    addComment: (caseNo: number, body: CreateCaseCommentRequest) => api.addChapterScenarioComment(t.chapterId, caseNo, body),
    deleteComment: (id: string) => api.deleteChapterScenarioComment(t.chapterId, id),
    versionHtml: async (_assetId: string, v: number) => (await api.getChapterScenarioVersion(t.chapterId, v)).html,
  };
}

/** Studio 6A « Éditeur · romans » — what the novel manuscript screen plugs into this editor: the chapter
 *  rail, the dark chapter bar, the illustration tools. The document is the chapter's own (same store,
 *  versions and comments as the chapter scenario); only the chrome differs. */
export interface NovelChrome {
  chapterNumber: number;
  chapterTitle: string;
  rail: React.ReactNode;
  bar: (live: { openComments: number; signes: number }) => React.ReactNode;
  /** The live signes count (the rail's current row reads it). */
  onSignes?: (signes: number) => void;
  /** The live editor, for the screen's illustration picker. */
  onEditor?: (editor: Editor | null) => void;
  onInsertIllustration: () => void;
}

export interface EditorClientProps {
  pageId: string;
  slug: string;
  /** D9 — optional `?asset=<id>`: open a chosen scenario/texte asset instead of the card default. */
  assetId?: string | null;
}

export default function EditorClient({ pageId, slug, assetId }: EditorClientProps) {
  const { account, loading: sessionLoading } = useSession();
  const router = useRouter();

  // DR-14: the shared hook owns the load — a transient failure keeps the skeleton and retries, so
  // "Éditeur indisponible" is reached only on a terminal 4xx (no page / no access).
  const canLoad = !sessionLoading && !!account;
  const feed = useFetchState(
    () => (canLoad ? api.getEditorDocument(pageId, assetId ?? undefined) : Promise.resolve(null)),
    [pageId, assetId, account?.id, canLoad],
  );
  const doc: EditorDocumentResponse | null = feed.data;
  const loadState = feed.state;

  // The chapter mode's « Cases · planche » toggle reopens the last planche edited in this project.
  useEffect(() => {
    try {
      localStorage.setItem(`ep:lastEditor:${slug}`, pageId);
    } catch {
      /* storage unavailable (private mode) — the fallback to the first planche still works */
    }
  }, [slug, pageId]);

  useEffect(() => {
    if (sessionLoading || account) return;
    const next = `/projet/${slug}/editeur/${pageId}${assetId ? `?asset=${assetId}` : ''}`;
    router.replace(`/connexion?next=${encodeURIComponent(next)}`);
  }, [pageId, slug, assetId, account, sessionLoading, router]);

  // Planche switches are DOUBLE-BUFFERED: the editor on screen stays put while the next planche's
  // document loads AND while its editor binds, syncs and paints off-screen; only then does it slide into
  // place — the same element, moved, never rebuilt — and the old one goes. Remounting in place made the
  // toolbar and the cases jump on every switch. The skeleton is only for the very first load.
  const loaded =
    loadState === 'ready' && doc && account
      ? { doc, pageId, assetId, key: `${pageId}:${assetId ?? ''}:${account.id}` }
      : null;
  const latest = useLastLoaded(loaded);
  const [committedKey, setCommittedKey] = useState<string | null>(null);
  const committedRef = useRef<typeof latest>(null);
  if (latest && (committedRef.current === null || committedKey === latest.key)) committedRef.current = latest;
  const committed = committedRef.current;
  const pending = latest && committed && latest.key !== committed.key ? latest : null;

  if (!account || sessionLoading || (!committed && loadState === 'loading')) return <EditorSkeleton />;
  if (loadState === 'error' || (!committed && !doc)) {
    return (
      <div style={{ maxWidth: 620, margin: '48px auto', padding: '0 20px', width: '100%' }}>
        <div style={{ border: '1px solid var(--line)', borderRadius: 4, background: 'var(--surface)', padding: '28px 24px' }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 24, textTransform: 'uppercase', marginBottom: 10 }}>Éditeur indisponible</div>
          <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 16 }}>Cette page n’existe pas ou vous n’y avez pas accès.</p>
          <Link href={`/projet/${slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
            ‹ Retour aux planches
          </Link>
        </div>
      </div>
    );
  }
  const views = [committed!, ...(pending ? [pending] : [])];

  // Fb-8 — key on the account id too: if the session identity changes, remount so awareness/meId/
  // attribution pick up the acting account. Keyed list: the pending view keeps its instance when it
  // becomes the committed one.
  return (
    <>
      {views.map((v) => (
        <div
          key={v.key}
          className={v === pending ? 'ep-ed-buffer' : undefined}
          aria-hidden={v === pending || undefined}
          aria-busy={(v !== pending && !!pending) || undefined}
          style={v === pending ? undefined : { display: 'contents' }}
        >
          <EditorLoaded
            slug={slug}
            target={{ kind: 'page', pageId: v.pageId, assetId: v.assetId ?? undefined }}
            initial={v.doc}
            account={account}
            onReady={v === pending ? () => setCommittedKey(v.key) : undefined}
          />
        </div>
      ))}
    </>
  );
}

/** The last value that was non-null — what the editor keeps showing while the next one loads. */
function useLastLoaded<T>(value: T | null): T | null {
  const ref = useRef<T | null>(null);
  if (value) ref.current = value;
  return ref.current;
}

export function EditorSkeleton() {
  return (
    <div role="status" aria-label="Chargement de l’éditeur…" className="ep-skeleton-delayed" style={{ padding: '24px 28px' }}>
      <div aria-hidden="true" style={{ height: 420, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
    </div>
  );
}

export function EditorLoaded({
  slug,
  target,
  initial,
  account,
  novel,
  onReady,
}: {
  slug: string;
  target: EditorTarget;
  initial: EditorInitial;
  account: { id: string; displayName: string; role: string; avatar?: string | null };
  novel?: NovelChrome;
  /** Called once the editor is fully drawn (bound, synced, seeded, painted) — the planche switch swaps
   *  the previous editor out only then, so the user never sees an empty or half-built frame. */
  onReady?: () => void;
}) {
  const cases = target.kind === 'page';
  const novelRef = useRef(novel);
  novelRef.current = novel;
  const pageId = target.kind === 'page' ? target.pageId : null;
  const urlAssetId = target.kind === 'page' ? target.assetId : undefined;
  const targetKey = target.kind === 'page' ? `p:${target.pageId}:${target.assetId ?? ''}` : `c:${target.chapterId}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const docApi = useMemo(() => docApiFor(target), [targetKey]);
  const studio = useMaybeStudioProject();
  const studioReload = studio?.reload;

  const [asset, setAsset] = useState(initial.asset);
  // CS-5 QA F1 / FR7 — the scenario document id, reactive: a same-session compaction materializes the
  // doc and returns its id, so « Corriger » enables without a page reload.
  const [documentId, setDocumentId] = useState(initial.documentId);
  // CS-5 Fb-5 — in-editor version switcher: the versions, the one viewed (null = live), its HTML.
  const [versions, setVersions] = useState<AssetVersionItem[]>([]);
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [viewHtml, setViewHtml] = useState<string | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  // CS-5 — deep-link from the review screen: `?from=&to=` selects and reveals that scenario range.
  const searchParams = useSearchParams();
  const deepLink = useMemo(() => {
    const f = Number(searchParams.get('from'));
    const t = Number(searchParams.get('to'));
    return Number.isInteger(f) && Number.isInteger(t) && t > f ? { from: f, to: t } : null;
  }, [searchParams]);
  // CS-21 — persistence is background compaction: the only UI state is "a request is in flight" (+ when
  // the last one landed, for « il y a 12 s »).
  const [compacting, setCompacting] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [status, setStatus] = useState<CollabStatus>('connecting');
  const [synced, setSynced] = useState(false);
  // CS-10 — the group « Écriture » permission, shipped on the sync payload (undefined → writable).
  const [writable, setCanWrite] = useState(true);
  // Task 25: never while an admin views the site as a member (the socket is refused then, so no sync payload comes).
  const { readOnly } = useReadOnly();
  const canWrite = writable && !readOnly;
  const [peers, setPeers] = useState<Peer[]>([]);
  const [comments, setComments] = useState<CaseCommentDto[]>(initial.comments);
  // Task 28b — read by EmptyCaseEnter (built once per provider): no case removal shifts a comment or correction.
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const [toasts, setToasts] = useState<{ id: number; msg: string }[]>([]);
  const toastSeq = useRef(0);
  const [provider, setProvider] = useState<EditorCollabProvider | null>(null);
  const [counts, setCounts] = useState({ cases: 0, words: 0, signes: 0 });
  const [comparing, setComparing] = useState(false);

  // F-I7 — the shared Yjs doc, seeded from the persisted CRDT bytes BEFORE the editor binds, so the
  // fragment is already populated when the editor mounts (no default caseBlock racing the WS sync into
  // a duplicate CASE 1). EditorLoaded is keyed per document, so this runs once per opened document.
  const ydoc = useMemo(() => {
    const d = new Y.Doc();
    if (initial.ydocState) {
      try {
        Y.applyUpdate(d, decodeState(initial.ydocState));
      } catch {
        // Corrupt/partial snapshot → fall through to the empty-doc seed path (seedIfEmpty).
      }
    }
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const seededRef = useRef(false);
  const compactTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const compactRef = useRef<() => Promise<{ assetId: string; filename: string } | null | undefined>>(async () => undefined);
  const failuresRef = useRef(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);

  const myColor = colorForId(account.id);
  const myRole: 'pen' | 'brush' = account.role.includes('dessin') ? 'brush' : 'pen';

  const pushToast = useCallback((msg: string, ms = 3000) => {
    const id = ++toastSeq.current;
    setToasts((list) => [...list, { id, msg }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), ms);
  }, []);

  // ── StrictMode-safe provider lifecycle (D8/F-I1): created + owned by THIS effect. ─────────────
  useEffect(() => {
    seededRef.current = false;
    setSynced(false);
    setStatus('connecting');
    const p = new EditorCollabProvider(
      ydoc,
      docApi.collab,
      {
        onStatus: setStatus,
        onSync: (payload) => {
          setSynced(true);
          setCanWrite(payload?.canWrite !== false);
        },
        onMaterialized: (aid) => setAsset((a) => a ?? { id: aid, filename: 'scenario.html', currentVersion: 1 }),
        onComment: (raw) => setComments((list) => mergeComment(list, raw as CaseCommentDto)),
        // CS-15 — a peer deleted a comment: drop it (the highlight effect clears its decoration).
        onCommentDeleted: (id) => setComments((list) => list.filter((c) => c.id !== id)),
      },
      docApi.assetParam,
    );
    p.setLocalUser('user', { id: account.id, name: account.displayName, color: myColor, role: myRole, avatar: account.avatar ?? null });
    p.setLocalUser('typing', false);
    setProvider(p);
    return () => {
      p.destroy();
      setProvider(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ydoc, docApi, account.id]);

  // Live presence from awareness (roster keyed by account id; join/leave toasts after the first read).
  useEffect(() => {
    if (!provider) return;
    const selfClientId = provider.awareness.clientID;
    const selfUserId = account.id;
    let known = new Map<string, string>();
    let primed = false;
    const namesNow = () => {
      const m = new Map<string, string>();
      provider.awareness.getStates().forEach((state, clientId) => {
        if (clientId === selfClientId) return;
        const u = (state as Partial<EditorAwarenessState>).user;
        if (!u) return;
        const uid = u.id ?? String(clientId);
        if (uid === selfUserId) return;
        if (!m.has(uid)) m.set(uid, u.name ?? 'Collaborateur');
      });
      return m;
    };
    const sync = () => {
      const now = namesNow();
      if (primed) {
        now.forEach((name, id) => {
          if (!known.has(id)) pushToast(`${name} a rejoint l’éditeur`, 2500);
        });
        known.forEach((name, id) => {
          if (!now.has(id)) pushToast(`${name} a quitté l’éditeur`, 2500);
        });
      }
      known = now;
      primed = true;
      setPeers(readPeers(provider, selfUserId));
    };
    provider.awareness.on('change', sync);
    sync();
    return () => {
      provider.awareness.off('change', sync);
    };
  }, [provider, pushToast, account.id]);

  // ── The TipTap editor bound to the Y.Doc; recreated when the provider instance changes. ──────
  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: [
        ...buildRichTextExtensions({
          collab: true,
          ownDocument: true,
          placeholder: ({ editor: ed, pos }) => (cases ? casePlaceholder({ editor: ed, pos }) : chapterPlaceholder(ed, pos, !!novel)),
        }),
        ...plancheExtensions,
        ...(cases ? [AddCaseShortcut, EmptyCaseEnter.configure({ commentedCases: () => commentsRef.current.map((c) => c.caseNo), onRemovalRefused: pushToast })] : []),
        ...(novel ? novelExtensions : []),
        Collaboration.configure({ document: ydoc }),
        ...(provider
          ? [
              CollaborationCaret.configure({
                provider: { awareness: provider.awareness } as never,
                user: { id: account.id, name: account.displayName, color: myColor, role: myRole },
                render: caretRender,
                // Studio 2B — a collaborator's selection reads as a solid block in their colour.
                selectionRender: (user: Record<string, unknown>) => ({
                  nodeName: 'span',
                  class: 'collaboration-carets__selection',
                  style: `background-color: ${String(user.color ?? '#3d7ea6')}; color: #fff`,
                }),
              }),
            ]
          : []),
      ],
      editorProps: {
        attributes: { 'aria-label': novel ? 'Manuscrit' : 'Éditeur de scénario', role: 'textbox', 'aria-multiline': 'true' },
        // Word-like caret scrolling: the window scrolls (no inner frame) only when the caret changes line
        // and leaves the band between the sticky chrome and the bottom bar.
        handleScrollToSelection: scrollCaretIntoView,
      },
    },
    [provider],
  );

  // Seed the shared doc from the DB projection ONCE, only when the fragment is still empty after the
  // first sync (F-I7 seed order: saved contentJson → initialHtml into CASE 1 → genuinely-blank doc).
  const seedIfEmpty = useCallback(() => {
    if (seededRef.current || !editor) return;
    const frag = ydoc.getXmlFragment('default');
    if (frag.length > 0) {
      seededRef.current = true;
      return;
    }
    seededRef.current = true;
    if (initial.contentJson) {
      editor.commands.setContent(initial.contentJson as Record<string, unknown>, { emitUpdate: false });
      return;
    }
    editor.commands.setContent(blankPlancheDoc(), { emitUpdate: false });
    if (initial.initialHtml) {
      let descPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (descPos < 0 && node.type.name === 'caseDescription') descPos = pos;
      });
      if (descPos >= 0) editor.chain().insertContentAt(descPos + 1, initial.initialHtml).run();
    }
  }, [editor, ydoc, initial]);

  useEffect(() => {
    if (editor && synced) seedIfEmpty();
  }, [editor, synced, seedIfEmpty]);

  // Planche switch double-buffering: report « ready » after the seeded content has been painted; with
  // no live sync (offline), give up waiting after 1.5 s so the switch still happens.
  const readyRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    if (readyRef.current || !editor || !onReadyRef.current) return;
    const fire = () => {
      if (readyRef.current) return;
      readyRef.current = true;
      onReadyRef.current?.();
    };
    if (synced) {
      const raf = requestAnimationFrame(() => requestAnimationFrame(fire));
      return () => cancelAnimationFrame(raf);
    }
    const t = setTimeout(fire, 1500);
    return () => clearTimeout(t);
  }, [editor, synced]);

  useEffect(() => {
    novelRef.current?.onEditor?.(editor ?? null);
  }, [editor]);

  // Read-only fallback while the connection is down, or when CS-10 denies the « Écriture » permission.
  useEffect(() => {
    editor?.setEditable(status === 'connected' && canWrite);
  }, [editor, status, canWrite]);

  // « 4 cases · 312 mots » / « 4 210 signes » — recounted on every local/remote edit (signes: the ONE
  // shared rule the chemin de fer also counts with, server-side, from the stored draft).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const count = () => {
      const doc = editor.state.doc;
      const words = doc.textBetween(0, doc.content.size, ' ', ' ').split(/\s+/).filter(Boolean).length;
      const signes = countSignes(doc.textBetween(0, doc.content.size, '\n', '\n'));
      setCounts({ cases: doc.childCount, words, signes });
      novelRef.current?.onSignes?.(signes);
    };
    count();
    editor.on('update', count);
    return () => {
      editor.off('update', count);
    };
  }, [editor, synced]);

  // Item 5 — paint the inline highlight for every range-anchored comment, coloured by message order;
  // an OPEN correction paints red (Studio 2B), and keeps its distinct double underline (FR14).
  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view) return;
    const order = new Map(comments.map((c, i) => [c.id, i]));
    const byId = new Map(comments.map((c) => [c.id, c]));
    const ranges = commentRangesFrom(comments, editor.state.doc.content.size).map((r) => {
      const c = byId.get(r.id);
      const open = !!c?.correction && c.correction.status !== 'corrige';
      return { ...r, color: open ? 'var(--red)' : commentColor(order.get(r.id) ?? 0), correction: !!c?.correction };
    });
    editor.commands.setCommentHighlights(ranges);
  }, [editor, comments, synced]);

  // CS-15 — the live text under each comment anchor, for the panel's « · modifié » indicator.
  const [liveTexts, setLiveTexts] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.view) return;
    const derive = () => setLiveTexts(resolveCommentTexts(editor.state));
    derive();
    editor.on('update', derive);
    return () => {
      editor.off('update', derive);
    };
  }, [editor, comments, synced]);

  // CS-15 — author-only optimistic delete (404 = already gone; 403/network → restore + toast).
  const deleteComment = useCallback(
    async (c: CaseCommentDto) => {
      setComments((list) => list.filter((x) => x.id !== c.id));
      try {
        await docApi.deleteComment(c.id);
      } catch (err) {
        if ((err as { statusCode?: number })?.statusCode === 404) return;
        setComments((list) => mergeComment(list, c));
        pushToast('Impossible de supprimer le commentaire');
      }
    },
    [docApi, pushToast],
  );

  // CS-5 r4 (FR14) — « Résoudre » steps a scenario correction (author/assignee; server re-enforces).
  const changeCorrectionStatus = useCallback(
    async (c: CaseCommentDto, next: CorrectionStatus) => {
      if (!c.correction) return;
      try {
        const updated = await api.updateCorrection(c.correction.id, { status: next });
        setComments((list) =>
          list.map((x) =>
            x.id === c.id && x.correction ? { ...x, correction: { ...x.correction, status: updated.status, resolvedById: updated.resolvedById ?? null } } : x,
          ),
        );
        studioReload?.(); // the planche bar's « N corrections bloquent » + the tab summary
      } catch {
        pushToast('Changement de statut refusé.');
      }
    },
    [pushToast, studioReload],
  );

  // Feedback round 2 (2026-09-01) — (re)assign a correction-comment after creation, same PATCH.
  const changeCorrectionAssignee = useCallback(
    async (c: CaseCommentDto, assigneeId: string | null) => {
      if (!c.correction) return;
      try {
        const updated = await api.updateCorrection(c.correction.id, { assigneeId });
        setComments((list) =>
          list.map((x) => (x.id === c.id && x.correction ? { ...x, correction: { ...x.correction, assigneeId: updated.assigneeId } } : x)),
        );
      } catch {
        pushToast('Assignation refusée.');
      }
    },
    [pushToast],
  );

  // ── CS-21 — compaction: folds the live CRDT update log into the stored draft. It NEVER creates a
  // version (« Enregistrer une nouvelle version » is the only version-creating action). Returns the
  // materialized asset (a blank planche's first save cuts v1), null when it updated an existing doc,
  // undefined when nothing was persisted (blank / no permission / error).
  const compact = useCallback(async (): Promise<{ assetId: string; filename: string } | null | undefined> => {
    if (!editor || editor.isDestroyed) return undefined;
    if (!canWrite) return undefined; // CS-10 — the server 403s anyway; don't even ask
    const html = editor.getHTML();
    // Version off-by-one — never persist a blank document (it would materialize an EMPTY v1).
    if (isBlankHtml(html)) return undefined;
    setCompacting(true);
    try {
      const res = await docApi.autosave(
        { ydocState: encodeState(ydoc), contentJson: editor.getJSON() as Record<string, unknown>, html },
        // Target the OPENED asset so an imported / ?asset-opened file is edited IN PLACE.
        asset?.id ?? urlAssetId,
      );
      if (res.materialized) {
        setAsset((a) => a ?? { id: res.materialized!.assetId, filename: res.materialized!.filename, currentVersion: 1 });
        setDocumentId((d) => d ?? res.materialized!.documentId);
      }
      failuresRef.current = 0;
      setSavedAt(Date.now());
      return res.materialized ? { assetId: res.materialized.assetId, filename: res.materialized.filename } : null;
    } catch {
      // F5 — a failed compaction loses nothing (the updates are in Postgres; the next tick retries).
      failuresRef.current += 1;
      if (failuresRef.current === 2) pushToast('L’enregistrement continu a échoué. Vos modifications restent partagées.');
      return undefined;
    } finally {
      setCompacting(false);
    }
  }, [editor, ydoc, asset, urlAssetId, canWrite, docApi, pushToast]);

  useEffect(() => {
    compactRef.current = compact;
  }, [compact]);

  /** Restart the idle window. Called on every editor `update`, local or remote. */
  const scheduleCompaction = useCallback(() => {
    if (compactTimer.current) clearTimeout(compactTimer.current);
    compactTimer.current = setTimeout(() => {
      compactTimer.current = null;
      void compactRef.current();
    }, COMPACT_IDLE_MS);
  }, []);

  /** Compact NOW if a tick is pending — a closing tab compacts rather than leaving a long update log. */
  const flushCompaction = useCallback(() => {
    if (!compactTimer.current) return Promise.resolve(undefined);
    clearTimeout(compactTimer.current);
    compactTimer.current = null;
    return compactRef.current();
  }, []);

  /** Save NOW unconditionally: a version snapshot persists the draft first (on a blank planche this cuts v1). */
  const forceSave = useCallback(() => {
    if (compactTimer.current) {
      clearTimeout(compactTimer.current);
      compactTimer.current = null;
    }
    return compactRef.current();
  }, []);

  // Typing awareness + the compaction tick (local AND remote edits restart the idle window).
  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => {
      provider?.setLocalUser('typing', true);
      if (typingTimer.current) clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => provider?.setLocalUser('typing', false), 1500);
      scheduleCompaction();
    };
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor, provider, scheduleCompaction]);

  useEffect(() => () => { if (typingTimer.current) clearTimeout(typingTimer.current); }, []);

  // CS-21 — flush on hide and on unmount (no `beforeunload` prompt: nothing is ever unsaved).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void flushCompaction();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void flushCompaction();
    };
  }, [flushCompaction]);

  const onVersionSaved = (updated: AssetItem) => {
    setAsset({ id: updated.id, filename: updated.filename, currentVersion: updated.currentVersion });
    // CS-19 — without « Fusion » the version is a proposal: the head (and its « vN » chip) stays put.
    if (updated.proposedVersion != null) return pushToast(PROPOSED_NOTICE);
    // Fb-6 — the server no-ops an identical snapshot (returns the unchanged head): say so.
    const unchanged = asset != null && updated.currentVersion === asset.currentVersion;
    pushToast(unchanged ? `Aucune modification depuis la v${updated.currentVersion}` : 'Nouvelle version enregistrée');
    if (novel && !unchanged) studioReload?.(); // the chemin de fer's open comments + « Validé » gate
  };
  // CS-19 — a writer without « Fusion » proposes; a read-only member keeps the plain (disabled) wording.
  const propose = initial.canMerge === false && canWrite;

  // Fb-5 — the asset's version list (for the picker), refreshed when the head advances.
  useEffect(() => {
    if (!asset) {
      setVersions([]);
      return;
    }
    let alive = true;
    api
      .getAssetVersions(asset.id)
      .then((v) => alive && setVersions(v))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [asset]);

  // Fb-5 — head (or null) → live editing; an older version → its sanitized HTML, read-only.
  const onSelectVersion = useCallback(
    async (v: number | null) => {
      if (!asset || v == null || v === asset.currentVersion) {
        setViewVersion(null);
        setViewHtml(null);
        return;
      }
      setViewVersion(v);
      setViewLoading(true);
      try {
        setViewHtml(await docApi.versionHtml(asset.id, v));
      } catch {
        setViewHtml(null);
      } finally {
        setViewLoading(false);
      }
    },
    [asset, docApi],
  );
  const backToLive = () => {
    setViewVersion(null);
    setViewHtml(null);
  };
  const restoreIntoDraft = () => {
    if (viewHtml != null && editor) editor.commands.setContent(viewHtml);
    scheduleCompaction(); // restoring replaces the live draft → it earns a compaction tick
    backToLive();
    pushToast('Version restaurée dans le brouillon');
  };

  const typingPeer = peers.find((p) => p.typing);

  // Resizable side panels (the novel manuscript keeps its own sizes): the left rail from 1180px, the
  // comments panel from 900px — where they sit beside the canvas.
  const leftPanel = usePanelSize(novel ? 'novel-left' : 'editeur-left', novel ? 212 : 150, novel ? 160 : 130, novel ? 420 : 360);
  const rightPanel = usePanelSize(novel ? 'novel-right' : 'editeur-right', novel ? 268 : 262, 200, 480);

  // The sticky document bar + formatting row: their height places the side panels just below them.
  const rootRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const [stickyH, setStickyH] = useState(90);
  useEffect(() => {
    const sticky = stickyRef.current;
    const root = rootRef.current;
    if (!sticky || !root) return;
    const apply = () => {
      root.style.setProperty('--ep-ed-sticky-h', `${sticky.offsetHeight}px`);
      setStickyH(sticky.offsetHeight);
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(apply);
    ro.observe(sticky);
    return () => ro.disconnect();
  }, []);

  // CS-17 — zoom of the writing sheet only (CSS `zoom` on .ep-ed-sheet), remembered per user. The first
  // visit defaults to fit-to-width when the canvas is narrower than the sheet (mobile/tablet).
  const canvasRef = useRef<HTMLElement>(null);
  const fit = useCallback(() => fitZoom((canvasRef.current?.clientWidth ?? 0) - 24), []);
  const [zoom, setZoom] = useEditorZoom(account.id, fit);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // Wheel anchoring: the scroll correction needs the NEW layout, so it is applied after the commit.
  const anchor = useRef<{ k: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const a = anchor.current;
    const canvas = canvasRef.current;
    if (!a || !canvas) return;
    anchor.current = null;
    canvas.scrollLeft += a.x * (a.k - 1);
    window.scrollBy(0, a.y * (a.k - 1));
  }, [zoom]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      // Leave the shortcuts to modals and form fields (the editor itself is a contenteditable).
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[role="dialog"],[aria-modal="true"],input,textarea,select') || (t?.isContentEditable && !t.closest('.ProseMirror'))) return;
      if (e.key === '=' || e.key === '+') setZoom(stepZoom(zoomRef.current, 1));
      else if (e.key === '-') setZoom(stepZoom(zoomRef.current, -1));
      else if (e.key === '0') setZoom(100);
      else return;
      e.preventDefault();
    };
    // Cmd/Ctrl + wheel (also a trackpad pinch): one 25% step per WHEEL_STEP of accumulated delta, keeping
    // the point under the pointer in place.
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !canvas) return;
      e.preventDefault();
      if (acc * e.deltaY < 0) acc = 0; // direction change
      acc += e.deltaY;
      if (Math.abs(acc) < WHEEL_STEP) return;
      const from = zoomRef.current;
      const to = stepZoom(from, acc < 0 ? 1 : -1);
      acc = 0;
      if (to === from) return;
      const sheet = canvas.querySelector('.ep-ed-sheet[data-zoom]') ?? canvas;
      anchor.current = {
        k: to / from,
        x: e.clientX - canvas.getBoundingClientRect().left + canvas.scrollLeft,
        y: e.clientY - sheet.getBoundingClientRect().top,
      };
      zoomRef.current = to; // the next event of the same gesture steps from here
      setZoom(to);
    };
    window.addEventListener('keydown', onKey);
    canvas?.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKey);
      canvas?.removeEventListener('wheel', onWheel);
    };
  }, [setZoom]);

  // zoom > 100 keeps the sheet at its full layout width so the canvas scrolls instead of reflowing.
  const sheetStyle = { zoom: zoom / 100, minWidth: zoom > 100 ? SHEET_W : undefined } as React.CSSProperties;

  // ── The chapter and its planches (from the Studio's one workspace fetch). ──────────────────
  const chapter = initial.chapter;
  const chapterPages = useMemo(
    () => (studio && chapter ? studio.workspace.pages.filter((p) => p.chapterId === chapter.id).sort((a, b) => a.position - b.position) : []),
    [studio, chapter],
  );
  const numbers = useMemo(() => chapterPageNumbers(chapterPages), [chapterPages]);
  const numberOf = (id: string) => {
    const i = chapterPages.findIndex((p) => p.id === id);
    return i >= 0 ? numbers[i]!.from : null;
  };
  // The planche the « Cases » toggle opens from the chapter: the last edited one if it's in this chapter.
  const plancheTarget = useMemo(() => {
    if (pageId) return pageId;
    let last: string | null = null;
    try {
      last = localStorage.getItem(`ep:lastEditor:${slug}`);
    } catch {
      /* private mode */
    }
    return chapterPages.find((p) => p.id === last)?.id ?? chapterPages[0]?.id ?? null;
  }, [pageId, slug, chapterPages]);
  const plancheNo = plancheTarget ? (numberOf(plancheTarget) ?? (pageId ? initial.plancheNo : undefined)) : undefined;
  const chQs = chapter ? `?ch=${chapter.number}` : '';
  const chapterHref = chapter ? `/projet/${slug}?tab=scenario&ch=${chapter.number}` : null;
  const plancheHref = (id: string) => `/projet/${slug}/editeur/${id}${chQs}`;
  const currentPage = pageId && studio ? (studio.workspace.pages.find((p) => p.id === pageId) ?? null) : null;

  // The Studio bar's chapter picker follows the planche being edited (a deep link may omit ?ch=). Once per
  // planche only (task 28): a chapter picked later in the rail or the bar is the user's, and StudioProject
  // turns it into a planche switch; snapping it back from here would bounce the buffered planche.
  const setStudioChapter = studio?.setChapterId;
  const studioChapterId = studio?.chapter?.id;
  useEffect(() => {
    if (pageId && chapter && setStudioChapter && studioChapterId && studioChapterId !== chapter.id) setStudioChapter(chapter.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, chapter?.id]);

  // Open corrections per case → the red outline + « N CORRECTION » tag on that case block.
  const openByCase = useMemo(() => {
    const m = new Map<number, number>();
    for (const c of comments) if (c.correction && c.correction.status !== 'corrige') m.set(c.caseNo, (m.get(c.caseNo) ?? 0) + 1);
    return m;
  }, [comments]);

  const version = asset?.currentVersion ?? null;
  // Studio 6A — open = filed against the current version (the server's « Validé » gate, same rule).
  const openComments = comments.filter((c) => c.correction?.status !== 'corrige' && (c.version == null || c.version === version)).length;
  const versionRequest = useRef<(() => void) | null>(null);
  const novelPanel: NovelPanel | undefined = novel
    ? {
        headVersion: version,
        versionAuthor: (v) => versions.find((x) => x.version === v)?.authorName,
        versionCount: versions.length || (version ?? 0),
        versions: <NovelVersionList versions={versions} head={version} viewing={viewVersion} onSelect={(v) => void onSelectVersion(v)} />,
        footer: (showVersions: () => void) => (
          <NovelPanelFooter head={versions.find((v) => v.version === version) ?? null} onShowVersions={showVersions} onNewVersion={() => versionRequest.current?.()} canWrite={canWrite} />
        ),
        onResolve: canWrite ? () => versionRequest.current?.() : undefined,
      }
    : undefined;
  const switcherOptions = versions.length > 0 ? [...versions].sort((a, b) => b.version - a.version) : version != null ? [{ version, note: null }] : [];

  return (
    <div ref={rootRef} className={`ep-ed ${cases ? 'ep-ed--cases' : 'ep-ed--chapter'}${novel ? ' ep-ed--novel' : ''}${(currentPage && studio) || novel ? ' ep-ed--bar' : ''}`}>
      {cases && openByCase.size > 0 && (
        <style>
          {[...openByCase]
            .map(
              ([no, n]) =>
                `.ep-ed--cases .ep-case-block[data-case-no="${no}"]{outline:2px solid var(--red);outline-offset:0}` +
                `.ep-ed--cases .ep-case-block[data-case-no="${no}"]::after{content:"${n} CORRECTION${n > 1 ? 'S' : ''}"}`,
            )
            .join('')}
        </style>
      )}
      <div ref={stickyRef} className="ep-ed-sticky">
        <div className="ep-ed-subbar">
          <div className="ep-ed-switch" role="group" aria-label="Document">
            {novel ? (
              <>
                <span className="ep-ed-switch-item" aria-current="page">
                  <Parts items={['Manuscrit', `ch. ${novel.chapterNumber}`]} />
                </span>
                <span className="ep-ed-switch-item" aria-disabled="true" title="Pas encore disponible">
                  Notes
                </span>
              </>
            ) : chapterHref && cases ? (
              <Link href={chapterHref} className="ep-ed-switch-item">
                <Parts items={['Scénario', `chapitre ${chapter!.number}`]} />
              </Link>
            ) : (
              <span className="ep-ed-switch-item" aria-current={cases ? undefined : 'page'}>
                <Parts items={['Scénario', chapter && `chapitre ${chapter.number}`]} />
              </span>
            )}
            {novel ? null : cases || !plancheTarget ? (
              <span className="ep-ed-switch-item" aria-current={cases ? 'page' : undefined} aria-disabled={cases ? undefined : 'true'} title={cases ? undefined : 'Aucune planche dans ce chapitre'}>
                <Parts items={['Cases', `planche${plancheNo != null ? ` ${pad(plancheNo)}` : ''}`]} />
              </span>
            ) : (
              <Link href={plancheHref(plancheTarget)} className="ep-ed-switch-item">
                <Parts items={['Cases', `planche${plancheNo != null ? ` ${pad(plancheNo)}` : ''}`]} />
              </Link>
            )}
          </div>
          {version != null && (
            <div className="ep-ed-version">
              <OnBrandSelect
                aria-label="Version affichée"
                value={String(viewVersion ?? version)}
                onChange={(e) => void onSelectVersion(Number(e.target.value))}
                style={{ padding: '6px 11px' }}
              >
                {switcherOptions.map((v) => (
                  <option key={v.version} value={String(v.version)}>
                    {`v${v.version}${v.note ? ` (${v.note})` : ''}`}
                  </option>
                ))}
              </OnBrandSelect>
            </div>
          )}
          <div style={{ flex: '1 1 auto', minWidth: 12 }} />
          <Presence self={{ color: myColor, avatar: account.avatar ?? null }} peers={peers} />
          <ZoomControl zoom={zoom} onZoom={setZoom} onFit={() => setZoom(fit())} />
          <span className="ep-ed-count">
            {novel ? (
              <Parts
                peers
                items={[
                  <><b>{counts.signes.toLocaleString('fr-FR')}</b> signe{counts.signes === 1 ? '' : 's'}</>,
                  <><b>{readingMinutes(counts.signes)}</b> min de lecture</>,
                ]}
              />
            ) : (
              <Parts
                peers
                items={[
                  cases && <><b>{counts.cases}</b> case{counts.cases > 1 ? 's' : ''}</>,
                  <><b>{counts.words.toLocaleString('fr-FR')}</b> mot{counts.words > 1 ? 's' : ''}</>,
                ]}
              />
            )}
          </span>
          <VersionButton
            pageId={pageId}
            currentAsset={asset}
            hasUrlAsset={!!urlAssetId}
            editorText={() => editor?.getText() ?? ''}
            editorHtml={() => editor?.getHTML() ?? ''}
            ready={!!editor}
            canWrite={canWrite}
            snapshot={(body, aid) => docApi.snapshot(body, aid)}
            onForceSave={forceSave}
            onSnapshot={onVersionSaved}
            onError={pushToast}
            urlAssetId={urlAssetId}
            label={propose ? (novel ? 'Proposer une version' : 'Proposer une nouvelle version') : novel ? 'Enregistrer une version' : undefined}
            propose={propose}
            requestRef={versionRequest}
          />
          <MoreMenu
            slug={slug}
            pageId={pageId}
            currentAssetId={urlAssetId}
            canCompare={versions.length >= 2 && !!asset}
            onCompare={() => setComparing(true)}
            onToast={pushToast}
          />
          <PersistenceStatus compacting={compacting} status={status} savedAt={savedAt} />
        </div>
        <EditorToolbar
          editor={editor}
          disabled={status !== 'connected' || !canWrite || viewVersion != null}
          cases={cases}
          novel={novel ? { onInsertIllustration: novel.onInsertIllustration } : undefined}
        />
      </div>

      <div className="ep-ed-body" style={{ '--ed-left': `${leftPanel.size}px`, '--ed-right': `${rightPanel.size}px` } as React.CSSProperties}>
        {novel ? (
          <aside className="ep-ed-left" aria-label="Chapitres">
            <Splitter {...leftPanel} edge="end" label="Redimensionner la liste des chapitres" minViewport={1180} />
            <div className="ep-ed-sidepanel ep-novel-rail">{novel.rail}</div>
          </aside>
        ) : (
        <aside className="ep-ed-left" aria-label={chapter ? `Chapitre ${chapter.number}` : 'Chapitre'}>
          <Splitter {...leftPanel} edge="end" label="Redimensionner la colonne du chapitre" minViewport={1180} />
          <div className="ep-ed-sidepanel">
            <div className="ep-ed-eyebrow" style={{ padding: '0 16px 10px' }}>
              {chapter ? `Chapitre ${chapter.number}` : 'Chapitre'}
            </div>
            <p className="ep-ed-left-note">
              {cases ? 'Le scénario complet du chapitre.' : `Le scénario complet du chapitre, ${counts.words.toLocaleString('fr-FR')} mot${counts.words > 1 ? 's' : ''}.`}
            </p>
            {cases && chapterHref && (
              <div style={{ padding: '0 16px 14px' }}>
                <Link href={chapterHref} className="ep-ed-prose-btn">
                  Ouvrir la prose
                </Link>
              </div>
            )}
            <div className="ep-ed-eyebrow ep-ed-left-sep">Planches</div>
            {chapterPages.length === 0 ? (
              <p className="ep-ed-left-note">Aucune planche pour l’instant.</p>
            ) : (
              <nav className="ep-ed-mini" aria-label="Planches du chapitre">
                {chapterPages.map((p, i) => (
                  <Link
                    key={p.id}
                    href={plancheHref(p.id)}
                    className="ep-ed-mini-item"
                    aria-current={p.id === pageId ? 'page' : undefined}
                    aria-label={`Planche ${pad(numbers[i]!.from)}, cases`}
                  >
                    {pad(numbers[i]!.from)}
                  </Link>
                ))}
              </nav>
            )}
            <div style={{ flex: 1 }} />
            <Link href={`/projet/${slug}${chQs}`} className="ep-ed-back">
              ‹ Retour aux planches
            </Link>
          </div>
        </aside>
        )}

        <main className="ep-ed-canvas" ref={canvasRef}>
          <ConnectionBanner status={status} />
          {viewVersion != null ? (
            <div className="ep-ed-sheet" style={sheetStyle} data-zoom={zoom}>
              <div role="status" className="ep-ed-note">
                <Parts items={['Lecture seule', `v${viewVersion}`]} />
                <button type="button" onClick={backToLive} className="ep-btn-secondary ep-ed-note-btn">
                  Revenir à la version actuelle
                </button>
                <button type="button" onClick={restoreIntoDraft} disabled={viewLoading || viewHtml == null || !canWrite} className="ep-btn-primary ep-ed-note-btn">
                  Restaurer dans le brouillon
                </button>
              </div>
              {viewLoading ? (
                <div className="ep-ed-empty">Chargement de la version…</div>
              ) : viewHtml == null ? (
                <div className="ep-ed-empty">Aperçu indisponible pour cette version.</div>
              ) : (
                <VersionSheet html={viewHtml} />
              )}
            </div>
          ) : (
            <div className="ep-ed-sheet" style={sheetStyle} data-zoom={zoom}>
              {/* CS-10 — a member without the group « Écriture » permission reads but never writes. */}
              {!canWrite && (
                <div role="status" className="ep-ed-note">
                  Lecture seule : vous n&apos;avez pas la permission d&apos;écriture.
                </div>
              )}
              <div className={novel ? 'ep-planche-canvas ep-novel-page' : 'ep-planche-canvas'}>
                {novel && (
                  <>
                    <div className="ep-novel-eyebrow">Chapitre {novel.chapterNumber}</div>
                    <h2 className="ep-novel-title">{novel.chapterTitle}</h2>
                  </>
                )}
                <EditorContent editor={editor} />
              </div>
            </div>
          )}
        </main>

        <CommentsPanel
          comments={comments}
          typingPeer={typingPeer ?? null}
          canComment={!!asset}
          editor={editor}
          documentId={documentId}
          showCases={cases}
          canCorrect={!!pageId}
          correctionHint="Les corrections se demandent sur une planche"
          deepLink={deepLink}
          commentInputRef={commentInputRef}
          onAddComment={docApi.addComment}
          onCommentAdded={(c) => setComments((list) => mergeComment(list, c))}
          onCreateCorrection={async ({ anchor, description, caseNo }) => {
            await api.createCorrection(pageId!, { type: 'scenario', anchor, description, caseNo, caseRef: `case ${caseNo}` });
            studioReload?.();
          }}
          meId={account.id}
          liveTexts={liveTexts}
          onDelete={deleteComment}
          onCorrectionStatus={changeCorrectionStatus}
          onCorrectionAssign={changeCorrectionAssignee}
          members={initial.members}
          notify={pushToast}
          revealTop={STUDIO_BAR_H + stickyH}
          novel={novelPanel}
          widthHandle={<Splitter {...rightPanel} edge="start" label="Redimensionner le panneau des commentaires" minViewport={900} />}
        />
      </div>

      {novel?.bar({ openComments, signes: counts.signes })}

      {currentPage && studio && (
        <PlancheBar
          slug={slug}
          page={currentPage}
          number={plancheNo ?? null}
          chapterId={chapter?.id}
          members={studio.workspace.members}
          canWrite={studio.workspace.viewer.canWrite}
          onChanged={studio.reload}
          onError={pushToast}
        />
      )}

      {comparing && asset && version != null && (
        <CompareVersionsModal
          pageId={pageId ?? undefined}
          assetId={asset.id}
          versions={versions}
          headVersion={version}
          loadVersion={pageId ? undefined : (v) => docApi.versionHtml(asset.id, v)}
          onClose={() => setComparing(false)}
        />
      )}

      {toasts.length > 0 && (
        <div className="ep-ed-toasts">
          {toasts.map((t) => (
            <div key={t.id} role="status" className="ep-ed-toast">
              {t.msg}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Document bar pieces ─────────────────────────────────────────────────────────

/**
 * CS-21 — the one persistence indicator: « ● Enregistré · il y a 12 s ». Connection state wins (offline
 * means edits are queued and will replay). A `role="status"` report — never a button.
 */
function PersistenceStatus({ compacting, status, savedAt }: { compacting: boolean; status: CollabStatus; savedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (savedAt == null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, [savedAt]);
  const offline = status !== 'connected';
  const label = offline ? 'Hors ligne : les modifications reprendront à la reconnexion' : compacting ? 'Enregistrement…' : 'Enregistré';
  return (
    <span role="status" aria-live="polite" title={label} className="ep-ed-status" data-offline={offline || undefined}>
      <span aria-hidden="true" className="ep-ed-status-dot" />
      <span className="ep-ed-status-text">
        <Parts items={[label, !offline && !compacting && savedAt != null && ago(now - savedAt)]} />
      </span>
    </span>
  );
}

function ago(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `il y a ${s} s`;
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  return `il y a ${Math.floor(s / 3600)} h`;
}

// Item 17 — each collaborator's real avatar (awareness), ringed in their caret colour.
function Presence({ self, peers }: { self: { color: string; avatar: string | null }; peers: Peer[] }) {
  return (
    <span className="ep-ed-presence">
      <AvatarDot color={self.color} avatar={self.avatar} />
      {peers.map((p) => (
        <AvatarDot key={p.id} color={p.color} avatar={p.avatar} shift />
      ))}
      <span className="ep-ed-count" style={{ marginLeft: 7 }}>
        {peers.length + 1} en ligne
      </span>
    </span>
  );
}

function AvatarDot({ color, avatar, shift }: { color: string; avatar?: string | null; shift?: boolean }) {
  const style = { borderColor: color, marginLeft: shift ? -7 : 0 };
  // eslint-disable-next-line @next/next/no-img-element
  if (avatar) return <img src={avatar} alt="" className="ep-ed-avatar" style={style} />;
  return <span aria-hidden="true" className="ep-ed-avatar ep-ed-dot-avatar" style={style} />;
}

/** « Enregistrer une nouvelle version » (dark) + its confirm modal. On a blank planche the forced save
 *  materializes v1 — that IS the new version. */
function VersionButton({
  pageId,
  currentAsset,
  hasUrlAsset,
  urlAssetId,
  editorText,
  editorHtml,
  ready,
  canWrite,
  snapshot,
  onForceSave,
  onSnapshot,
  onError,
  label = 'Enregistrer une nouvelle version',
  propose = false,
  requestRef,
}: {
  label?: string;
  /** CS-19 — the version will be a proposal (no « Fusion »): the confirm modal says so. */
  propose?: boolean;
  /** Lets another control (6A « ＋ Version », « Résoudre ») open the same confirm. */
  requestRef?: React.MutableRefObject<(() => void) | null>;
  pageId: string | null;
  currentAsset: EditorInitial['asset'];
  hasUrlAsset: boolean;
  urlAssetId?: string;
  editorText: () => string;
  editorHtml: () => string;
  ready: boolean;
  canWrite: boolean;
  snapshot: (body: SnapshotVersionRequest, assetId?: string) => Promise<AssetItem>;
  onForceSave: () => Promise<{ assetId: string; filename: string } | null | undefined>;
  onSnapshot: (a: AssetItem) => void;
  onError: (msg: string) => void;
}) {
  const [snapping, setSnapping] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Fb-6 — a ref-based in-flight guard: a double-click must not fire two POSTs.
  const snappingRef = useRef(false);
  const version = currentAsset?.currentVersion ?? null;
  if (requestRef) requestRef.current = canWrite ? () => setConfirmOpen(true) : null;

  const run = async (note?: string) => {
    if (!ready || snappingRef.current || !canWrite) return;
    snappingRef.current = true;
    setSnapping(true);
    try {
      // Persist the draft FIRST so the latest edits land in the version.
      const saved = await onForceSave();
      if (pageId && !currentAsset && !hasUrlAsset) {
        if (!saved?.assetId) {
          onError('Rien à enregistrer : le scénario est vide.');
          return;
        }
        onSnapshot({ id: saved.assetId, filename: saved.filename, currentVersion: 1 } as AssetItem);
        setConfirmOpen(false);
        return;
      }
      const updated = await snapshot({ html: editorHtml(), ...(note ? { note } : {}) }, currentAsset?.id ?? urlAssetId);
      onSnapshot(updated);
      setConfirmOpen(false);
    } catch (err) {
      onError((err as { message?: string })?.message ?? 'Impossible d’enregistrer la version');
    } finally {
      snappingRef.current = false;
      setSnapping(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        disabled={snapping || !canWrite}
        title={canWrite ? undefined : 'Lecture seule : permission « Écriture » requise'}
        className="ep-btn-dark ep-ed-save"
      >
        {snapping ? 'Enregistrement…' : label}
      </button>
      {confirmOpen && ready && (
        <SnapshotConfirmModal
          version={version ?? 0}
          propose={propose}
          previewText={editorText()}
          snapping={snapping}
          onConfirm={(note) => void run(note)}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </>
  );
}

/** « ⋯ » — Comparer les versions · Ouvrir un fichier (planche: open / import a text file into THIS
 *  editor, D9/U4) · Copier le lien. */
function MoreMenu({
  slug,
  pageId,
  currentAssetId,
  canCompare,
  onCompare,
  onToast,
}: {
  slug: string;
  pageId: string | null;
  currentAssetId?: string;
  canCompare: boolean;
  onCompare: () => void;
  onToast: (msg: string) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'root' | 'files'>('root');
  const [files, setFiles] = useState<AssetItem[] | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, (restore) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, { width: 260 });

  useEffect(() => {
    if (!open) setView('root');
  }, [open]);

  useEffect(() => {
    if (view !== 'files' || files) return;
    Promise.all([api.listProjectAssets(slug, { type: 'scenario' }), api.listProjectAssets(slug, { type: 'texte' })])
      .then(([sc, tx]) => setFiles([...sc.items, ...tx.items]))
      .catch(() => setFiles([]));
  }, [view, files, slug]);

  const close = () => setOpen(false);
  const openFile = (id: string) => {
    close();
    if (pageId && id !== currentAssetId) router.push(`/projet/${slug}/editeur/${pageId}?asset=${encodeURIComponent(id)}`);
  };
  // U4 — in-editor import via CS-3 (presigned upload → scenario asset → link to the planche → open).
  const runImport = async (file: File) => {
    if (!pageId) return;
    const invalid = validateAssetFile(file);
    if (invalid) return onToast(invalid);
    setImporting(true);
    try {
      const mediaId = await uploadAssetFile(file);
      const created = await api.createProjectAsset(slug, { mediaId, filename: file.name, type: 'scenario' });
      const linked = await api.linkAssetToPage(created.id, { pageId });
      // CS-19 Q3: without « Fusion » the planche keeps its scenario until a Fusion holder integrates the link.
      if (linked.proposedLinks?.some((l) => l.pageId === pageId)) onToast(LINK_PROPOSED_NOTICE);
      close();
      router.push(`/projet/${slug}/editeur/${pageId}?asset=${encodeURIComponent(created.id)}`);
    } catch (err) {
      onToast((err as { message?: string })?.message ?? 'Échec de l’import. Réessayez.');
    } finally {
      setImporting(false);
    }
  };
  const copyLink = async () => {
    close();
    try {
      await navigator.clipboard?.writeText(window.location.href);
      onToast('Lien copié');
    } catch {
      onToast('Impossible de copier le lien');
    }
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button ref={triggerRef} type="button" aria-label="Plus d’actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="ep-ed-tool ep-ed-more">
        <span aria-hidden="true">⋯</span>
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.docx"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void runImport(f);
        }}
      />
      {open && (
        <div ref={panelRef} role="menu" aria-label={view === 'files' ? 'Ouvrir un fichier texte' : 'Plus d’actions'} style={anchoredPanelStyle(pos, 260)}>
          {view === 'root' ? (
            <div style={{ padding: '5px 0' }}>
              <MenuRow
                disabled={!canCompare}
                hint={canCompare ? undefined : '2 versions min.'}
                onClick={() => {
                  close();
                  onCompare();
                }}
              >
                Comparer les versions
              </MenuRow>
              {pageId && <MenuRow onClick={() => setView('files')}>Ouvrir un fichier…</MenuRow>}
              <MenuRow onClick={() => void copyLink()}>Copier le lien</MenuRow>
            </div>
          ) : (
            <>
              <MenuHead title="Ouvrir un fichier texte" />
              <div style={{ padding: '5px 0', maxHeight: 280, overflowY: 'auto' }}>
                <MenuRow onClick={() => setView('root')}>‹ Retour</MenuRow>
                {files === null ? (
                  <MenuRow disabled>Chargement…</MenuRow>
                ) : files.length === 0 ? (
                  <MenuRow disabled>Aucun fichier texte</MenuRow>
                ) : (
                  files.map((f) => (
                    <MenuRow key={f.id} strong={f.id === currentAssetId} hint={f.id === currentAssetId ? 'ouvert' : `v${f.currentVersion}`} onClick={() => openFile(f.id)}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 170 }} title={f.filename}>
                        {f.filename}
                      </span>
                    </MenuRow>
                  ))
                )}
                <MenuRow sep disabled={importing} onClick={() => fileInputRef.current?.click()}>
                  {importing ? 'Import en cours…' : '＋ Importer un fichier…'}
                </MenuRow>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ── Studio 6A · the novel panel's « Versions » tab and footer ────────────────────

function NovelVersionList({
  versions,
  head,
  viewing,
  onSelect,
}: {
  versions: AssetVersionItem[];
  head: number | null;
  viewing: number | null;
  onSelect: (v: number) => void;
}) {
  const now = Date.now();
  if (versions.length === 0) return <div className="ep-ed-cards ep-ed-empty">Aucune version enregistrée</div>;
  return (
    <ol className="ep-ed-cards ep-novel-versions">
      {[...versions]
        .sort((a, b) => b.version - a.version)
        .map((v) => {
          const current = (viewing ?? head) === v.version;
          return (
            <li key={v.version}>
              <button type="button" className="ep-ed-card ep-novel-version" aria-current={current ? 'true' : undefined} onClick={() => onSelect(v.version)}>
                <b>
                  <Parts items={[`v${v.version}`, v.note]} />
                </b>
                <span className="ep-ed-card-meta">
                  <Parts items={[v.authorName, ago(now - new Date(v.createdAt).getTime()), v.version === head && 'actuelle', v.status === 'proposee' && 'en attente de fusion']} />
                </span>
              </button>
            </li>
          );
        })}
    </ol>
  );
}

/** « v12 ▾ · Théo · il y a 40 min » + « ＋ Version ». */
function NovelPanelFooter({
  head,
  onShowVersions,
  onNewVersion,
  canWrite,
}: {
  head: AssetVersionItem | null;
  onShowVersions: () => void;
  onNewVersion: () => void;
  canWrite: boolean;
}) {
  return (
    <div className="ep-novel-foot">
      <button type="button" className="ep-novel-foot-v" onClick={onShowVersions} aria-label="Voir les versions">
        <b>
          {head ? `v${head.version}` : 'v–'} <CaretDownIcon size={8} />
        </b>
        {head && (
          <span>
            <Parts items={[head.authorName.split(' ')[0], ago(Date.now() - new Date(head.createdAt).getTime())]} />
          </span>
        )}
      </button>
      <button type="button" className="ep-btn-dark ep-novel-foot-btn" onClick={onNewVersion} disabled={!canWrite}>
        ＋ Version
      </button>
    </div>
  );
}

// ── The dark planche bar ────────────────────────────────────────────────────────

/** « PLANCHE 07 · Étape · Encrage · La main est à Maya depuis 2 j · 1 correction bloque la validation ·
 *  Voir les corrections · Passer la main ▾ ». « La main » = the first assignee (D3); « depuis » comes
 *  from the relay journal; « Passer la main » rewrites the assignees. */
function PlancheBar({
  slug,
  page,
  number,
  chapterId,
  members,
  canWrite,
  onChanged,
  onError,
}: {
  slug: string;
  page: { id: string; stage: keyof typeof STAGE_META; assignees: { accountId: string; displayName: string }[]; openCorrectionCount: number };
  number: number | null;
  chapterId?: string;
  members: { accountId: string; displayName: string }[];
  canWrite: boolean;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const holder = page.assignees[0] ?? null;
  const [heldSince, setHeldSince] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, (restore) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, { width: 268 });

  useEffect(() => {
    let alive = true;
    api
      .getRelay(slug, chapterId)
      .then((r) => alive && setHeldSince(r.heldSince[page.id] ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [slug, chapterId, page.id, holder?.accountId]);

  const handTo = async (accountId: string | null) => {
    setOpen(false);
    setBusy(true);
    try {
      await api.updatePage(page.id, { assigneeIds: accountId ? [accountId] : [] });
      onChanged();
    } catch (e) {
      onError((e as { message?: string })?.message ?? 'Impossible de passer la main.');
    } finally {
      setBusy(false);
    }
  };

  const n = page.openCorrectionCount;
  const label = number != null ? pad(number) : '';
  return (
    <div className="ep-ed-bar">
      <span className="ep-ed-bar-title">Planche {label}</span>
      <span className="ep-ed-bar-chip">
        <Parts items={['Étape', STAGE_META[page.stage].label]} />
      </span>
      <span className="ep-ed-bar-muted">
        {holder ? (
          <>
            La main est à <b>{holder.displayName.split(' ')[0]}</b>
            {heldSince ? ` depuis ${sinceLabel(heldSince)}` : ''}
          </>
        ) : (
          'Sans main'
        )}
      </span>
      <div style={{ flex: '1 1 auto', minWidth: 12 }} />
      {n > 0 && (
        <span className="ep-ed-bar-muted">
          {n} correction{n > 1 ? 's bloquent' : ' bloque'} la validation
        </span>
      )}
      <Link href={`/projet/${slug}/revision/${page.id}`} className="ep-ed-bar-ghost">
        Voir les corrections
      </Link>
      <div ref={rootRef} style={{ position: 'relative' }}>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={!canWrite || busy}
          title={canWrite ? undefined : 'Permission « Écriture » requise'}
          onClick={() => setOpen((o) => !o)}
          className="ep-btn-primary ep-ed-bar-cta"
        >
          Passer la main <CaretDownIcon size={10} />
        </button>
        {open && (
          <div ref={panelRef} role="menu" aria-label={`Passer la main, pl. ${label}`} style={anchoredPanelStyle(pos, 268)}>
            <MenuHead title={<Parts items={['Passer la main', `pl. ${label}`]} />} />
            <div style={{ padding: '6px 0' }}>
              {members.map((m) => {
                const isHolder = holder?.accountId === m.accountId;
                return (
                  <MenuRow key={m.accountId} strong={isHolder} hint={isHolder ? 'a la main' : undefined} onClick={() => (isHolder ? setOpen(false) : void handTo(m.accountId))}>
                    <span aria-hidden="true" className="ep-ed-dot-avatar" style={{ width: 18, height: 18, borderRadius: '50%', display: 'inline-block' }} />
                    {m.displayName}
                  </MenuRow>
                );
              })}
              <MenuRow sep disabled={!holder} onClick={() => void handTo(null)}>
                Laisser sans main
              </MenuRow>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function sinceLabel(iso: string): string {
  const ms = Math.max(0, Date.now() - new Date(iso).getTime());
  return ms < 86_400_000 ? `${Math.max(1, Math.floor(ms / 3_600_000))} h` : `${Math.floor(ms / 86_400_000)} j`;
}

function ConnectionBanner({ status }: { status: CollabStatus }) {
  if (status === 'connected') return null;
  return (
    <div role="status" aria-live="polite" className="ep-ed-note ep-ed-sheet">
      {status === 'connecting' ? 'Connexion…' : 'Reconnexion en cours, lecture seule'}
    </div>
  );
}

// ── helpers ────────────────────────────────────────────────────────────────────

/** Chapter mode is one continuous text: one prompt on a blank document, nothing once it has words. */
function chapterPlaceholder(
  editor: { state: { doc: { textContent: string; content: { size: number }; resolve: (p: number) => { depth: number; node: (d: number) => { type: { name: string } } } } } },
  pos: number,
  novel = false,
): string {
  const doc = editor.state.doc;
  if (doc.textContent.length > 0) return '';
  // Clamp: the Placeholder plugin decorates the NEXT state while `editor.state` can still be the previous
  // one (a remote sync filling a blank doc), so `pos` may be past this doc's end.
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === 'caseDescription') return novel ? 'Écrivez le chapitre…' : 'Écrivez le scénario du chapitre…';
  return '';
}

// F-I3.3 — custom caret DOM matching the default CollaborationCaret markup, plus an accessible name.
function caretRender(user: Record<string, unknown>): HTMLElement {
  const name = String(user.name ?? 'Collaborateur');
  const color = String(user.color ?? 'var(--red)');
  const cursor = document.createElement('span');
  cursor.classList.add('collaboration-carets__caret');
  cursor.setAttribute('style', `border-color: ${color}`);
  cursor.setAttribute('role', 'img');
  cursor.setAttribute('aria-label', `Curseur de ${name}`);
  const label = document.createElement('div');
  label.classList.add('collaboration-carets__label');
  label.setAttribute('style', `background-color: ${color}`);
  label.insertBefore(document.createTextNode(name), null);
  cursor.insertBefore(label, null);
  return cursor;
}

// Word-like caret scrolling. The camera reacts to the caret changing LINE, never to typing on the
// current line. When the caret moves to a new line it checks the comfortable band: below the bottom
// edge (minus the planche bar) → scroll down with runway (~72%); behind the sticky chrome → scroll up
// just enough. One editor per page load, so a module-level "last line Y" is enough.
const CARET_TOP_MARGIN = 180; // px kept clear at the top for the Studio bar + document bar + toolbar
const CARET_BOTTOM_MARGIN = 80; // px kept clear at the bottom: the planche bar (56) + breathing room
const CARET_REANCHOR = 0.72;
let lastCaretDocY: number | null = null;
function scrollCaretIntoView(view: { state: { selection: { head: number } }; coordsAtPos: (pos: number) => { top: number; bottom: number } }): boolean {
  if (typeof window === 'undefined') return false;
  let coords: { top: number; bottom: number };
  try {
    coords = view.coordsAtPos(view.state.selection.head);
  } catch {
    return false;
  }
  const docY = Math.round(coords.top + window.scrollY);
  if (lastCaretDocY !== null && Math.abs(docY - lastCaretDocY) < 2) return true;
  lastCaretDocY = docY;
  let delta = 0;
  if (coords.bottom > window.innerHeight - CARET_BOTTOM_MARGIN) {
    delta = coords.bottom - window.innerHeight * CARET_REANCHOR;
  } else if (coords.top < CARET_TOP_MARGIN) {
    delta = coords.top - CARET_TOP_MARGIN;
  }
  if (delta !== 0) window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: 'auto' });
  return true;
}

// Mirrors the server's isBlankHtml: a blank save is suppressed so it can never materialize an empty v1.
function isBlankHtml(html: string): boolean {
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, '').replace(/\s+/g, '').length === 0;
}

function encodeState(ydoc: Y.Doc): string {
  const u = Y.encodeStateAsUpdate(ydoc);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}

function decodeState(b64: string): Uint8Array {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

// B-2 — self-exclusion keys off the awareness clientID AND the account id (a reload's lingering ghost),
// one avatar per account across connections.
function readPeers(provider: EditorCollabProvider, selfUserId: string): Peer[] {
  const byUser = new Map<string, Peer>();
  const selfClientId = provider.awareness.clientID;
  provider.awareness.getStates().forEach((state, clientId) => {
    if (clientId === selfClientId) return;
    const s = state as Partial<EditorAwarenessState>;
    if (!s.user) return;
    const uid = s.user.id ?? String(clientId);
    if (uid === selfUserId) return;
    if (byUser.has(uid)) return;
    byUser.set(uid, {
      id: uid,
      name: s.user.name ?? 'Collaborateur',
      color: s.user.color ?? '#888',
      role: s.user.role ?? 'pen',
      typing: !!s.typing,
      avatar: s.user.avatar ?? null,
    });
  });
  return [...byUser.values()];
}

function mergeComment(list: CaseCommentDto[], c: CaseCommentDto): CaseCommentDto[] {
  return list.some((x) => x.id === c.id) ? list : [...list, c];
}
