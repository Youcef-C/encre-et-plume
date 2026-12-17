'use client';

// Studio 1D « Étape 2 · Atelier » — ONE planche, opened from a vignette of the chemin de fer.
// Left: the planche's cases (read from its scenario document) | the chapter's continuous scenario.
// Centre: the displayed file with its correction pins, the stage bar and « Passer la main ».
// Right: corrections + commentaires | the versions of the planche's drawing files.
// Replaces the CS-5 review screen and absorbs what the retired kanban card modal offered for a planche
// (files, versions, holder, due date). The Studio bar gets « Planche NN » + the « Fichier affiché » menu.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ASSET_KIND_META,
  PAGE_STAGES,
  chapterPageNumbers,
  type AssetItem,
  type AssetPreviewResponse,
  type AssetType,
  type AssetVersionItem,
  type CorrectionDto,
  type CorrectionStatus,
  type DessinRegion,
  type EditorDocumentResponse,
  type PageCommentItem,
  type PageStage,
  type ReviewFileItem,
  type ReviewPayload,
  type WorkspacePage,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import * as api from '../../lib/api';
import { relativeTime } from '../../lib/notifications';
import Parts from '../Parts';
import ConfirmDialog from '../projet/ConfirmDialog';
import AssetVersionsModal from '../projet/AssetVersionsModal';
import HandoffBanner from '../projet/HandoffBanner';
import OnBrandSelect from '../form/OnBrandSelect';
import DessinSurface from '../revision/DessinSurface';
import { CaretDownIcon } from '../icons';
import ContextMenu, { MenuHead, MenuNote, MenuRow, type MenuPoint } from './ContextMenu';
import { STAGE_META } from './PlanchesTab';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import { CommentCard, CorrectionCard, CorrigerButton, HandoffButton, firstName, type HandoffChoice, type HandoffMember, type NoteKind, type Person } from './AtelierSide';
import './atelier.css';

const pad = (n: number) => String(n).padStart(2, '0');
const FULL_PAGE: DessinRegion = { x: 0, y: 0, w: 1, h: 1 };
const ROLE_WORD: Record<string, string> = { scenariste: 'scénario', dessinateur: 'dessin', lettreur: 'lettrage' };
/** Drawing kinds, most advanced first: the Atelier opens on the latest work product. */
const KIND_ORDER = ['lettrage', 'encrage', 'nemu'] as const;
const KIND_DOT: Record<string, string> = { lettrage: 'var(--stage-d)', encrage: 'var(--stage-c)', nemu: 'var(--stage-b)' };
const SR_ONLY: React.CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 };
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

function fileLabel(f: Pick<ReviewFileItem, 'kind' | 'type'>): string {
  if (f.kind) return ASSET_KIND_META[f.kind].label;
  return f.type === 'page' ? 'Planche' : 'Dessin';
}
const kindRank = (f: ReviewFileItem) => {
  const i = KIND_ORDER.indexOf(f.kind as (typeof KIND_ORDER)[number]);
  return i === -1 ? KIND_ORDER.length : i;
};
const errMessage = (e: unknown, fallback: string) => (e as { message?: string })?.message || fallback;

type Params = { file?: string; from?: number; to?: number };
type Busy = { id: string; message?: string } | null;

export default function Atelier({ pageId }: { pageId: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const deepLinkId = search.get('correction');
  const chParam = search.get('ch');
  const { account } = useSession();
  const { slug, workspace, setWorkspace, reload, setChapterId, setBarExtra } = useStudioProject();
  const meId = account?.id ?? '';
  const canWrite = workspace.viewer.canWrite;
  const page = workspace.pages.find((p) => p.id === pageId) ?? null;
  const chapter = page ? (workspace.chapters.find((c) => c.id === page.chapterId) ?? null) : null;
  // Desktop (≥1024): both side panels can be dragged wider / narrower.
  const leftPanel = usePanelSize('atelier-left', 268, 200, 460);
  const rightPanel = usePanelSize('atelier-right', 216, 180, 420);

  // ── data ────────────────────────────────────────────────────────────────────
  const [payload, setPayload] = useState<ReviewPayload | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [params, setParams] = useState<Params>({});
  const [reloadKey, setReloadKey] = useState(0);
  const [all, setAll] = useState<CorrectionDto[]>([]);
  const [morePage, setMorePage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [doc, setDoc] = useState<EditorDocumentResponse | null>(null);
  const [pageComments, setPageComments] = useState<PageCommentItem[]>([]);
  const [versions, setVersions] = useState<Record<string, AssetVersionItem[]>>({});
  const [chapterScenario, setChapterScenario] = useState<AssetPreviewResponse | null | 'loading'>(null);
  const [nemuUrl, setNemuUrl] = useState<string | null>(null);

  // ── view state ──────────────────────────────────────────────────────────────
  const [leftTab, setLeftTab] = useState<'cases' | 'chapter'>('cases');
  const [rightTab, setRightTab] = useState<'corrections' | 'versions'>('corrections');
  const [selectedCase, setSelectedCase] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftRegion, setDraftRegion] = useState<DessinRegion | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [compare, setCompare] = useState(false);
  const [fileMenu, setFileMenu] = useState<MenuPoint | null>(null);
  const [assignMenu, setAssignMenu] = useState<{ at: MenuPoint; c: CorrectionDto } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<{ kind: 'correction' | 'page' | 'case'; id: string } | null>(null);
  const [versionModal, setVersionModal] = useState<AssetItem | null>(null);
  const [stageError, setStageError] = useState<string | null>(null);
  // CS-20 — leaving Scénario with an unversioned draft pins the last saved version: offer to version first.
  const [offer, setOffer] = useState<{ stage: PageStage; choice?: HandoffChoice } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 3200);
  };

  // The Studio bar's chapter follows the planche: sync ?ch= on arrival; picking another chapter in the
  // bar leaves the Atelier for that chapter's chemin de fer.
  useEffect(() => {
    if (!chapter) return;
    if (chParam == null) setChapterId(chapter.id);
    else if (chParam !== String(chapter.number)) router.push(`/projet/${slug}?ch=${chParam}`);
  }, [chParam, chapter, setChapterId, router, slug]);

  // Review payload: files, the displayed version's image(s), the first page of corrections, members.
  useEffect(() => {
    let alive = true;
    setLoadState((s) => (s === 'ready' ? s : 'loading'));
    api
      .getReview(pageId, params)
      .then((p) => {
        if (!alive) return;
        // Open on the most advanced drawing (lettrage › encrage › nemu) unless a file was asked for.
        const dessin = p.files.filter((f) => f.surface === 'dessin');
        const best = [...dessin].sort((a, b) => kindRank(a) - kindRank(b))[0];
        if (!params.file && best && p.selected && p.selected.assetId !== best.assetId) {
          setParams({ file: best.assetId });
          return;
        }
        setPayload(p);
        setAll(p.corrections.items);
        setMorePage(1);
        setLoadState('ready');
      })
      .catch(() => alive && setLoadState('error'));
    return () => {
      alive = false;
    };
  }, [pageId, params, reloadKey]);

  // The planche's scenario document (cases + case comments) and its comments (« Général »).
  useEffect(() => {
    let alive = true;
    api
      .getEditorDocument(pageId)
      .then((d) => alive && setDoc(d))
      .catch(() => alive && setDoc(null));
    api
      .getPageDetail(pageId)
      .then((d) => alive && setPageComments(d.comments))
      .catch(() => alive && setPageComments([]));
    return () => {
      alive = false;
    };
  }, [pageId]);

  const dessinFiles = useMemo(() => (payload?.files ?? []).filter((f) => f.surface === 'dessin').sort((a, b) => kindRank(a) - kindRank(b)), [payload]);
  const dessinKey = dessinFiles.map((f) => `${f.assetId}:${f.currentVersion}`).join(',');

  // Every version of every drawing file (Versions tab, « Fichier affiché » menu). One small call per
  // file — a planche links a handful at most.
  useEffect(() => {
    if (!dessinKey) return;
    let alive = true;
    Promise.all(dessinFiles.map((f) => api.getAssetVersions(f.assetId).then((v) => [f.assetId, v] as const).catch(() => [f.assetId, []] as const))).then(
      (entries) => alive && setVersions(Object.fromEntries(entries)),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dessinKey]);

  // « Scénario · chapitre N » — the chapter's continuous scenario, read-only, fetched on first open.
  useEffect(() => {
    if (leftTab !== 'chapter' || chapterScenario !== null || !page) return;
    setChapterScenario('loading');
    api
      .listProjectAssets(slug, { chapterId: page.chapterId, kind: 'scenario' })
      .then((r) => {
        const own = r.items.find((a) => a.chapterId === page.chapterId);
        return own ? api.getAssetPreview(own.id) : null;
      })
      .then((p) => setChapterScenario(p ?? { mode: 'unavailable', downloadUrl: '', filename: '', version: 0 }))
      .catch(() => setChapterScenario({ mode: 'unavailable', downloadUrl: '', filename: '', version: 0 }));
  }, [leftTab, chapterScenario, page, slug]);

  // CS-24 — the notification deep link lands here as ?correction=<id>: select it and show it.
  useEffect(() => {
    if (deepLinkId && all.some((c) => c.id === deepLinkId)) setSelectedId(deepLinkId);
  }, [deepLinkId, all]);
  const rightRef = useRef<HTMLElement>(null);
  const stagesRef = useRef<HTMLDivElement>(null);
  // Narrow screens scroll the stage bar: keep the current stage in view.
  const currentStage = page?.stage;
  useEffect(() => {
    const box = stagesRef.current;
    const el = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (box && el && box.scrollWidth > box.clientWidth) box.scrollLeft = el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
  }, [currentStage, loadState]);
  useEffect(() => {
    if (!selectedId) return;
    rightRef.current?.querySelector(`[data-correction-id="${selectedId}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [selectedId]);

  // ── derived ─────────────────────────────────────────────────────────────────
  const sel = payload?.selected ?? null;
  const shownFile = sel ? (dessinFiles.find((f) => f.assetId === sel.assetId) ?? null) : null;
  const head = shownFile?.currentVersion ?? 0;
  const shownVersion = sel && shownFile ? sel.toVersion : 0;
  const readOnly = !!shownFile && shownVersion < head && !compare;
  const shownMeta = shownFile ? versions[shownFile.assetId]?.find((v) => v.version === shownVersion) : undefined;
  const shownLabel = shownFile ? `${fileLabel(shownFile)} v${shownVersion}` : null;

  const people = useMemo(() => {
    const map = new Map<string, Person>();
    for (const m of payload?.members ?? []) map.set(m.accountId, m);
    for (const m of workspace.members) map.set(m.accountId, { accountId: m.accountId, displayName: m.displayName, avatar: m.avatar });
    return map;
  }, [payload, workspace.members]);
  const members = useMemo(() => [...people.values()], [people]);

  // A scenario correction IS a tagged case comment: its case number comes from the document.
  const scenarioCase = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of doc?.comments ?? []) if (c.correction) m.set(c.correction.id, c.caseNo);
    return m;
  }, [doc]);
  const caseOf = useCallback(
    (c: CorrectionDto): number | null => scenarioCase.get(c.id) ?? (c.caseRef?.match(/\d+/) ? Number(c.caseRef.match(/\d+/)![0]) : null),
    [scenarioCase],
  );

  const openCorrections = all.filter((c) => c.status !== 'corrige').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const resolvedCorrections = all.filter((c) => c.status === 'corrige').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  type CommentNote = { id: string; source: 'page' | 'case'; authorId: string; authorName: string; avatar: string | null; body: string; at: string; caseNo: number | null };
  const comments: CommentNote[] = [
    ...(doc?.comments ?? [])
      .filter((c) => !c.correction)
      .map((c) => ({ id: c.id, source: 'case' as const, authorId: c.authorId, authorName: c.authorName, avatar: people.get(c.authorId)?.avatar ?? null, body: c.text, at: c.createdAt, caseNo: c.caseNo })),
    ...pageComments.map((c) => ({ id: c.id, source: 'page' as const, authorId: c.authorId, authorName: c.authorName, avatar: c.authorAvatar, body: c.body, at: c.createdAt, caseNo: null })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  // The first open correction of each case — the « Cases » list highlights that case with its first line.
  const caseCorrection = new Map<number, CorrectionDto>();
  for (const c of openCorrections) {
    const n = caseOf(c);
    if (n != null && !caseCorrection.has(n)) caseCorrection.set(n, c);
  }
  const pins = shownFile ? all.filter((c) => c.type === 'dessin' && c.assetId === shownFile.assetId && c.status !== 'corrige') : [];
  const gate = page?.openCorrectionCount ?? 0;
  const versionCount = Object.values(versions).reduce((n, v) => n + v.length, 0);

  const siblings = useMemo(
    () => (page ? workspace.pages.filter((p) => p.chapterId === page.chapterId).sort((a, b) => a.position - b.position) : []),
    [workspace.pages, page],
  );
  const num = useMemo(() => {
    const n = chapterPageNumbers(siblings)[siblings.findIndex((p) => p.id === pageId)];
    return n ? (n.from === n.to ? pad(n.from) : `${pad(n.from)}–${pad(n.to)}`) : '…'; // ponytail: '…' while the workspace still loads the page
  }, [siblings, pageId]);

  // ── the Studio bar extra: « Planche NN » + « ENCRAGE v5 ▾ » ─────────────────
  const openFileMenuRef = useRef<(el: HTMLElement) => void>(() => undefined);
  openFileMenuRef.current = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setFileMenu({ x: r.left, y: r.bottom + 6 });
  };
  const barFile = shownFile ? fileLabel(shownFile).toUpperCase() : null;
  const backHref = chapter ? `/projet/${slug}?ch=${chapter.number}` : `/projet/${slug}`;
  useEffect(() => {
    setBarExtra(
      <>
        {/* Owner 2026-12-17: back to the planches strip, same chapter (the fiches' « Retour aux planches » target). */}
        <Link href={backHref} className="ep-atelier-bar-back" aria-label="Retour aux planches">
          ‹ Retour
        </Link>
        <span className="ep-atelier-bar-planche">Planche {num}</span>
        {barFile && (
          <button type="button" className="ep-atelier-bar-file" aria-haspopup="menu" aria-label={`Fichier affiché : ${barFile}, v${shownVersion}`} onClick={(e) => openFileMenuRef.current(e.currentTarget)}>
            <Parts items={[barFile, `v${shownVersion}`]} /> <CaretDownIcon size={8} />
          </button>
        )}
      </>,
    );
  }, [setBarExtra, num, barFile, shownVersion, backHref]);
  useEffect(() => () => setBarExtra(null), [setBarExtra]);

  // ── writes ──────────────────────────────────────────────────────────────────
  const patchPage = (updated: WorkspacePage) => setWorkspace({ ...workspace, pages: workspace.pages.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)) });
  // A correction write changes the planche's open count (the Validé gate) — refetch the workspace quietly.
  const afterCorrectionWrite = () => reload();

  const viewVersion = (assetId: string, version: number | null) => {
    setSelectedId(null);
    setDraftRegion(null);
    setCompare(false);
    setParams(version == null ? { file: assetId } : { file: assetId, from: version, to: version });
  };
  const startCompare = () => {
    if (!shownFile || head < 2) return;
    setDraftRegion(null);
    setComposerOpen(false);
    setCompare(true);
    setParams({ file: shownFile.assetId, from: head - 1, to: head });
  };

  const fileAsItem = (f: ReviewFileItem): AssetItem => ({
    id: f.assetId,
    type: f.type as AssetType,
    filename: f.filename,
    currentVersion: f.currentVersion,
    size: 0,
    thumbnailUrl: null,
    previewable: false,
    linkedPages: [],
    updatedAt: new Date().toISOString(),
  });

  const fileNote = async (kind: NoteKind, description: string, assigneeId: string | null): Promise<string | null> => {
    try {
      if (kind === 'correction') {
        if (!shownFile) return 'Aucun fichier de dessin sur cette planche.';
        const created = await api.createCorrection(pageId, {
          type: 'dessin',
          assetId: shownFile.assetId,
          anchor: { region: draftRegion ?? FULL_PAGE },
          description,
          ...(selectedCase != null ? { caseRef: `Case ${selectedCase}` } : {}),
          ...(assigneeId ? { assigneeId } : {}),
        });
        setAll((list) => [...list, created]);
        setSelectedId(created.id);
        afterCorrectionWrite();
        flashToast('Correction demandée.');
      } else if (selectedCase != null && doc?.documentId) {
        const created = await api.addCaseComment(pageId, selectedCase, { text: description }, doc.asset?.id);
        setDoc((d) => (d ? { ...d, comments: [...d.comments, created] } : d));
        flashToast('Commentaire ajouté.');
      } else {
        const created = await api.addPageComment(pageId, { body: description });
        setPageComments((list) => [...list, created]);
        flashToast('Commentaire ajouté.');
      }
      setDraftRegion(null);
      setComposerOpen(false);
      return null;
    } catch (e) {
      return errMessage(e, 'Impossible d’envoyer la demande.');
    }
  };

  const writeCorrection = async (c: CorrectionDto, body: { status?: CorrectionStatus; assigneeId?: string | null }, fallback: string) => {
    setBusy({ id: c.id });
    setRowError(null);
    const prev = all;
    setAll((list) => list.map((x) => (x.id === c.id ? { ...x, ...body } : x)));
    try {
      const updated = await api.updateCorrection(c.id, body);
      setAll((list) => list.map((x) => (x.id === c.id ? updated : x)));
      if (body.status) afterCorrectionWrite();
    } catch (e) {
      setAll(prev);
      setRowError({ id: c.id, message: errMessage(e, fallback) });
    } finally {
      setBusy(null);
    }
  };
  // Studio 1D « Répondre »: the reply joins the card's thread; a refusal stays on the card, text kept.
  const reply = async (c: CorrectionDto, text: string): Promise<boolean> => {
    setBusy({ id: c.id });
    setRowError(null);
    try {
      const r = await api.replyToCorrection(c.id, { text });
      setAll((list) =>
        list.map((x) => (x.id === c.id ? { ...x, replies: [...(x.replies ?? []), r], replyCount: (x.replyCount ?? x.replies?.length ?? 0) + 1 } : x)),
      );
      return true;
    } catch (e) {
      setRowError({ id: c.id, message: errMessage(e, 'Réponse refusée.') });
      return false;
    } finally {
      setBusy(null);
    }
  };
  // « Voir les réponses précédentes »: the page before the oldest reply shown goes in front of the thread.
  const olderReplies = async (c: CorrectionDto) => {
    const oldest = c.replies?.[0];
    if (!oldest) return;
    setBusy({ id: c.id });
    setRowError(null);
    try {
      const { items } = await api.listCorrectionReplies(c.id, oldest.id);
      setAll((list) => list.map((x) => (x.id === c.id ? { ...x, replies: [...items, ...(x.replies ?? [])] } : x)));
    } catch (e) {
      setRowError({ id: c.id, message: errMessage(e, 'Les réponses précédentes n’ont pas pu être lues.') });
    } finally {
      setBusy(null);
    }
  };
  const verify = async (c: CorrectionDto) => {
    setBusy({ id: c.id });
    setRowError(null);
    try {
      const updated = await api.verifyCorrection(c.id);
      setAll((list) => list.map((x) => (x.id === c.id ? updated : x)));
    } catch (e) {
      setRowError({ id: c.id, message: errMessage(e, 'Vérification refusée.') });
    } finally {
      setBusy(null);
    }
  };
  const doDelete = async (target: { kind: 'correction' | 'page' | 'case'; id: string }) => {
    setBusy({ id: target.id });
    setRowError(null);
    try {
      if (target.kind === 'correction') {
        await api.deleteCorrection(target.id);
        setAll((list) => list.filter((x) => x.id !== target.id));
        afterCorrectionWrite();
      } else if (target.kind === 'page') {
        await api.deletePageComment(target.id);
        setPageComments((list) => list.filter((x) => x.id !== target.id));
      } else {
        await api.deleteCaseComment(pageId, target.id, doc?.asset?.id);
        setDoc((d) => (d ? { ...d, comments: d.comments.filter((x) => x.id !== target.id) } : d));
      }
    } catch (e) {
      setRowError({ id: target.id, message: errMessage(e, 'Suppression refusée.') });
    } finally {
      setBusy(null);
    }
  };
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const next = await api.listCorrections(pageId, { page: morePage + 1 });
      setAll((list) => {
        const seen = new Set(list.map((c) => c.id));
        return [...list, ...next.items.filter((c) => !seen.has(c.id))];
      });
      setMorePage((p) => p + 1);
    } catch {
      /* transient — the list still shows what loaded */
    } finally {
      setLoadingMore(false);
    }
  };

  /** One stage move. Corrections → Propre keeps the CS-5 gate (every correction resolved, scenario ones
   *  included); Validé is gated server-side by CS-26 (409 with the open count). */
  const moveStage = async (stage: PageStage): Promise<string | null> => {
    if (!page || stage === page.stage) return null;
    try {
      if (page.stage === 'corrections' && stage === 'propre') {
        await api.validateReview(pageId);
        reload();
      } else {
        patchPage(await api.updatePageStage(pageId, stage));
      }
      return null;
    } catch (e) {
      // 409 bodies carry the open count ({ message, unresolved }); ApiError carries statusCode.
      const err = e as { statusCode?: number; unresolved?: number; message?: string };
      const n = err.unresolved;
      if (n != null) return `${plural(n, 'correction')} bloque${n > 1 ? 'nt' : ''} le passage.`;
      if (err.statusCode === 403) return "Vous n'avez pas le droit de faire cela sur ce projet.";
      return errMessage(e, "L'action n'a pas abouti. Réessayez.");
    }
  };
  const needsOffer = (stage: PageStage) => !!page && page.stage === 'scenario' && stage !== 'scenario' && page.scenarioUnsaved;
  const onStageClick = async (stage: PageStage, skipOffer = false) => {
    setStageError(null);
    if (!skipOffer && needsOffer(stage)) return setOffer({ stage });
    const failure = await moveStage(stage);
    if (failure) setStageError(failure);
  };
  const handOff = async (choice: HandoffChoice, skipOffer = false): Promise<string | null> => {
    if (!page) return null;
    if (!skipOffer && needsOffer(choice.stage)) {
      setOffer({ stage: choice.stage, choice });
      return null;
    }
    const failure = await moveStage(choice.stage);
    if (failure) return failure;
    const holder = page.assignees[0]?.accountId ?? null;
    if (choice.holderId === holder && choice.dueDate === page.dueDate) return null;
    try {
      patchPage(
        await api.updatePage(pageId, {
          ...(choice.holderId !== holder ? { assigneeIds: choice.holderId ? [choice.holderId] : [] } : {}),
          ...(choice.dueDate !== page.dueDate ? { dueDate: choice.dueDate } : {}),
        }),
      );
      return null;
    } catch (e) {
      return errMessage(e, "La main n'a pas pu être passée. Réessayez.");
    }
  };

  const toggleNemu = async () => {
    setFileMenu(null);
    if (nemuUrl) return setNemuUrl(null);
    const nemu = dessinFiles.find((f) => f.kind === 'nemu' && f.assetId !== shownFile?.assetId);
    if (!nemu) return;
    try {
      const p = await api.getReview(pageId, { file: nemu.assetId, from: nemu.currentVersion, to: nemu.currentVersion });
      setNemuUrl(p.selected?.toImageUrl ?? null);
    } catch {
      /* the overlay simply stays off */
    }
  };

  // ── render states ───────────────────────────────────────────────────────────
  if (!page || !chapter) {
    return (
      <div style={{ maxWidth: 620, margin: '48px auto', padding: '0 20px', width: '100%' }}>
        <div className="ep-card" style={{ padding: '28px 24px' }}>
          <div className="ep-page-title" style={{ fontSize: 24, marginBottom: 10 }}>
            Planche introuvable
          </div>
          <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 16 }}>Cette planche n&apos;existe pas ou vous n&apos;y avez pas accès.</p>
          <Link href={`/projet/${slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
            ‹ Planches
          </Link>
        </div>
      </div>
    );
  }
  if (loadState === 'error') {
    return (
      <div style={{ maxWidth: 620, margin: '48px auto', padding: '0 20px', width: '100%' }}>
        <div className="ep-card" style={{ padding: '28px 24px' }}>
          <div className="ep-page-title" style={{ fontSize: 24, marginBottom: 10 }}>
            Atelier indisponible
          </div>
          <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 16 }}>Cette planche n&apos;a pas pu être chargée.</p>
          <Link href={`/projet/${slug}?ch=${chapter.number}`} style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
            ‹ Planches
          </Link>
        </div>
      </div>
    );
  }

  const holder = page.assignees[0] ?? null;
  const handoffMembers: HandoffMember[] = workspace.members.map((m) => ({
    accountId: m.accountId,
    displayName: m.displayName,
    avatar: m.avatar,
    role: ROLE_WORD[m.role ?? m.roles[0] ?? ''] ?? 'membre',
    held: workspace.pages.filter((p) => p.assignees[0]?.accountId === m.accountId && p.stage !== 'valide').length,
  }));
  const caption = shownLabel ? (
    <Parts lead items={[shownLabel, `${plural(openCorrections.length, 'correction')} ouverte${openCorrections.length > 1 ? 's' : ''}`]} />
  ) : null;
  const planche = (
    <>
      <span className="ep-atelier-page-num" aria-hidden="true">
        {num}
      </span>
      {caption && (
        <span className="ep-atelier-page-caption" aria-hidden="true">
          {caption}
        </span>
      )}
    </>
  );
  const renderCorrection = (c: CorrectionDto) => (
    <CorrectionCard
      key={c.id}
      c={c}
      caseNo={caseOf(c)}
      meId={meId}
      author={people.get(c.authorId) ?? { displayName: c.authorName, avatar: null }}
      assignee={c.assigneeId ? (people.get(c.assigneeId) ?? null) : null}
      selected={selectedId === c.id}
      busy={busy?.id === c.id}
      error={rowError?.id === c.id ? rowError.message : null}
      onSelect={() => setSelectedId((cur) => (cur === c.id ? null : c.id))}
      onResolve={() => void writeCorrection(c, { status: 'corrige' }, 'Changement de statut refusé.')}
      onReopen={() => void writeCorrection(c, { status: 'a_corriger' }, 'Changement de statut refusé.')}
      onVerify={() => void verify(c)}
      onAssign={(el) => {
        const r = el.getBoundingClientRect();
        setAssignMenu({ at: { x: r.left, y: r.bottom + 4 }, c });
      }}
      onDelete={() => setConfirmDel({ kind: 'correction', id: c.id })}
      onReply={(text) => reply(c, text)}
      onOlderReplies={() => void olderReplies(c)}
    />
  );
  const renderComment = (n: CommentNote) => (
    <CommentCard
      key={n.id}
      id={n.id}
      author={{ displayName: n.authorName, avatar: n.avatar }}
      where={n.caseNo != null ? `Case ${n.caseNo}` : 'Général'}
      body={n.body}
      at={n.at}
      canDelete={n.authorId === meId}
      busy={busy?.id === n.id}
      error={rowError?.id === n.id ? rowError.message : null}
      onDelete={() => setConfirmDel({ kind: n.source, id: n.id })}
    />
  );
  const versionRows = dessinFiles.flatMap((f) => (versions[f.assetId] ?? []).map((v) => ({ f, v })));

  return (
    <div className="ep-atelier">
      <h1 style={SR_ONLY}>Atelier, planche {num}</h1>

      {/* ── Left: cases | chapter scenario ── */}
      <aside className="ep-atelier-left" aria-label="Scénario de la planche" style={{ '--atelier-left': `${leftPanel.size}px` } as React.CSSProperties}>
        <Splitter {...leftPanel} edge="end" label="Redimensionner le panneau des cases" minViewport={1024} />
        <div className="ep-atelier-seg-tabs" role="tablist" aria-label="Scénario">
          <button type="button" role="tab" aria-selected={leftTab === 'cases'} onClick={() => setLeftTab('cases')}>
            <Parts items={['Cases', `planche ${num}`]} />
          </button>
          <button type="button" role="tab" aria-selected={leftTab === 'chapter'} onClick={() => setLeftTab('chapter')}>
            <Parts items={['Scénario', `chapitre ${chapter.number}`]} />
          </button>
        </div>
        {leftTab === 'cases' ? (
          <>
            <div className="ep-atelier-eyebrow">
              <span>Scénario de la planche</span>
              {page.handoff ? <Parts items={[`v${page.handoff.version}`, 'figé']} /> : doc?.asset ? <span>v{doc.asset.currentVersion}</span> : null}
            </div>
            {page.handoff?.stale && (
              <div style={{ padding: '0 18px 8px' }}>
                <HandoffBanner pageId={page.id} handoff={page.handoff} canWrite={canWrite} onAcknowledged={patchPage} />
              </div>
            )}
            <div className="ep-atelier-cases">
              {doc === null || doc.cases.length === 0 ? (
                <p className="ep-atelier-empty">Cette planche n&apos;a pas encore de cases.</p>
              ) : (
                doc.cases.map((k) => {
                  const corr = caseCorrection.get(k.no);
                  const picked = selectedCase === k.no;
                  return (
                    <button
                      key={k.no}
                      type="button"
                      className={`ep-atelier-case${corr ? ' has-correction' : ''}`}
                      aria-pressed={picked}
                      onClick={() => setSelectedCase(picked ? null : k.no)}
                    >
                      <span className="ep-atelier-case-no">C.{k.no}</span>
                      <span style={{ minWidth: 0 }}>
                        {k.description || <span style={{ color: 'var(--muted2)' }}>Case sans description</span>}
                        {k.dialogue &&
                          k.dialogue.split('\n').map((line, i) => (
                            <span key={i} className="ep-atelier-case-line">
                              {line}
                            </span>
                          ))}
                        {corr && (
                          <span className="ep-atelier-case-corr">
                            <Parts items={[firstName(corr.authorName), `« ${corr.description} »`]} />
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="ep-atelier-cases ep-atelier-chapter">
            {chapterScenario === 'loading' || chapterScenario === null ? (
              <p className="ep-atelier-empty" role="status">
                Chargement…
              </p>
            ) : chapterScenario.mode === 'html' && chapterScenario.html ? (
              // Sanitized server-side (the docx/scenario allowlist sanitizer).
              <div dangerouslySetInnerHTML={{ __html: chapterScenario.html }} />
            ) : chapterScenario.mode === 'text' && chapterScenario.text ? (
              <div style={{ whiteSpace: 'pre-wrap' }}>{chapterScenario.text}</div>
            ) : (
              <p className="ep-atelier-empty">Le scénario de ce chapitre n&apos;est pas encore écrit.</p>
            )}
          </div>
        )}
        <div className="ep-atelier-left-foot">
          <Link href={`/projet/${slug}/editeur/${page.id}`} className="ep-atelier-left-btn is-strong">
            Éditer les cases de la planche
          </Link>
          <Link href={`/projet/${slug}?tab=scenario&ch=${chapter.number}`} className="ep-atelier-left-btn">
            Ouvrir le scénario du chapitre
          </Link>
        </div>
      </aside>

      {/* ── Centre: canvas + stage bar ── */}
      <section className="ep-atelier-centre" aria-label={`Planche ${num}`}>
        {(readOnly || compare) && shownFile && (
          <div className="ep-atelier-notice" role="status">
            {compare ? (
              <>
                <span>Comparer</span>
                <OnBrandSelect aria-label="Version révisée (précédente)" value={String(sel?.fromVersion ?? 1)} onChange={(e) => setParams({ file: shownFile.assetId, from: Number(e.target.value), to: sel?.toVersion ?? head })} style={{ minWidth: 70 }}>
                  {(versions[shownFile.assetId] ?? []).map((v) => (
                    <option key={v.version} value={String(v.version)}>{`v${v.version}`}</option>
                  ))}
                </OnBrandSelect>
                <span aria-hidden="true">↔</span>
                <OnBrandSelect aria-label="Nouvelle version" value={String(sel?.toVersion ?? head)} onChange={(e) => setParams({ file: shownFile.assetId, from: sel?.fromVersion ?? 1, to: Number(e.target.value) })} style={{ minWidth: 70 }}>
                  {(versions[shownFile.assetId] ?? []).map((v) => (
                    <option key={v.version} value={String(v.version)}>{`v${v.version}`}</option>
                  ))}
                </OnBrandSelect>
              </>
            ) : (
              <Parts items={['Lecture seule', shownLabel]} />
            )}
            <button type="button" className="ep-btn-compact ep-btn-compact--secondary" style={{ marginLeft: 'auto' }} onClick={() => viewVersion(shownFile.assetId, null)}>
              {compare ? 'Fermer la comparaison' : `Revenir sur v${head}`}
            </button>
          </div>
        )}
        <div className="ep-atelier-canvas">
          {loadState === 'loading' && !payload ? (
            <div className="ep-atelier-sheet" role="status" aria-label="Chargement de la planche…" />
          ) : shownFile && sel?.toImageUrl ? (
            <DessinSurface
              fromImageUrl={compare ? sel.fromImageUrl : sel.toImageUrl}
              toImageUrl={compare ? sel.toImageUrl : null}
              fromVersion={compare ? sel.fromVersion : sel.toVersion}
              toVersion={sel.toVersion}
              corrections={pins}
              numberOf={(id) => {
                const c = pins.find((x) => x.id === id);
                return (c && caseOf(c)) ?? '•';
              }}
              selectedId={selectedId}
              onSelect={(id) => {
                setSelectedId(id);
                setRightTab('corrections');
              }}
              draftRegion={draftRegion}
              onDrawRegion={(r) => {
                setDraftRegion(r);
                if (r) setComposerOpen(true);
              }}
              interactive={!readOnly && !compare && workspace.viewer.isMember}
              overlay={compare ? undefined : planche}
              overlayImageUrl={compare ? null : nemuUrl}
            />
          ) : (
            <div className="ep-atelier-sheet">
              {planche}
              <span className="ep-atelier-sheet-empty">Aucun fichier de dessin sur cette planche.</span>
            </div>
          )}
        </div>
        <div className="ep-atelier-stagebar">
          <div ref={stagesRef} className="ep-atelier-stages" role="group" aria-label="Étape de la planche">
            {PAGE_STAGES.map((s, i) => {
              const current = s === page.stage;
              const blocked = s === 'valide' && gate > 0 && !current;
              return (
                <span key={s} style={{ display: 'contents' }}>
                  {i > 0 && <span className="ep-atelier-stage-link" data-on={current ? 'true' : undefined} aria-hidden="true" />}
                  <button
                    type="button"
                    className="ep-atelier-stage"
                    aria-current={current ? 'step' : undefined}
                    aria-disabled={!canWrite || blocked || undefined}
                    title={blocked ? `${plural(gate, 'correction')} bloque${gate > 1 ? 'nt' : ''} la validation` : undefined}
                    onClick={() => canWrite && !blocked && !current && void onStageClick(s)}
                  >
                    {STAGE_META[s].label}
                  </button>
                </span>
              );
            })}
          </div>
          <div style={{ flex: '1 1 auto', minWidth: 16 }} />
          {stageError ? (
            <span role="alert" className="ep-atelier-gate is-error">
              {stageError}
            </span>
          ) : (
            gate > 0 && (
              <span className="ep-atelier-gate">
                {plural(gate, 'correction')} bloque{gate > 1 ? 'nt' : ''} la validation
              </span>
            )
          )}
          <HandoffButton
            label={`Pl. ${num}`}
            stage={page.stage}
            holderId={holder?.accountId ?? null}
            dueDate={page.dueDate}
            openCount={gate}
            members={handoffMembers}
            disabled={!canWrite}
            onSubmit={handOff}
          />
        </div>
      </section>

      {/* ── Right: corrections | versions ── */}
      <aside ref={rightRef} className="ep-atelier-right" aria-label="Corrections et versions" style={{ '--atelier-right': `${rightPanel.size}px` } as React.CSSProperties}>
        <Splitter {...rightPanel} edge="start" label="Redimensionner le panneau des corrections" minViewport={1024} />
        <div className="ep-atelier-tabs" role="tablist" aria-label="Panneau">
          <button type="button" role="tab" aria-selected={rightTab === 'corrections'} onClick={() => setRightTab('corrections')}>
            <Parts items={['Corrections', openCorrections.length]} />
          </button>
          <button type="button" role="tab" aria-selected={rightTab === 'versions'} onClick={() => setRightTab('versions')}>
            <Parts items={['Versions', versionCount]} />
          </button>
        </div>

        {rightTab === 'corrections' ? (
          <>
            <div className="ep-atelier-right-head">
              <span>Ouvertes d&apos;abord</span>
              <div style={{ flex: 1 }} />
              <CorrigerButton
                open={composerOpen}
                setOpen={setComposerOpen}
                caseNo={selectedCase}
                hasZone={!!draftRegion}
                onWholePage={() => {
                  setSelectedCase(null);
                  setDraftRegion(null);
                }}
                canCorrection={!!shownFile}
                members={members}
                disabled={readOnly || compare || !workspace.viewer.isMember}
                onSubmit={fileNote}
              />
            </div>
            <div className="ep-atelier-list">
              {openCorrections.length + comments.length + resolvedCorrections.length === 0 && <p className="ep-atelier-empty">Aucune demande</p>}
              {openCorrections.map(renderCorrection)}
              {comments.map(renderComment)}
              {resolvedCorrections.map(renderCorrection)}
              {payload && payload.corrections.totalPages > morePage && (
                <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? 'Chargement…' : 'Charger plus'}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="ep-atelier-list is-versions">
            {versionRows.length === 0 ? (
              <p className="ep-atelier-empty">Aucune version de dessin.</p>
            ) : (
              <ul className="ep-atelier-versions">
                {versionRows.map(({ f, v }) => {
                  const shown = f.assetId === shownFile?.assetId && v.version === shownVersion;
                  return (
                    <li key={`${f.assetId}-${v.version}`} className={`ep-atelier-version${shown ? ' is-shown' : ''}${f.assetId !== shownFile?.assetId ? ' is-other' : ''}`}>
                      {v.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={v.thumbnailUrl} alt="" className="ep-atelier-version-thumb" />
                      ) : (
                        <span className="ep-atelier-version-thumb" aria-hidden="true" />
                      )}
                      <span style={{ minWidth: 0, overflow: 'hidden' }}>
                        <b>
                          {fileLabel(f)} v{v.version}
                        </b>
                        <span className="ep-atelier-version-meta">
                          <Parts items={[firstName(v.authorName), relativeTime(v.createdAt), v.status === 'proposee' && 'en attente de fusion', shown && <b style={{ color: 'var(--red-text)' }}>affichée</b>]} />
                        </span>
                      </span>
                      {shown ? (
                        <button
                          type="button"
                          className="ep-atelier-icon-btn"
                          aria-label="Fichier affiché"
                          aria-haspopup="menu"
                          onClick={(e) => openFileMenuRef.current(e.currentTarget)}
                        >
                          ⋯
                        </button>
                      ) : (
                        <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-atelier-mini" onClick={() => viewVersion(f.assetId, v.version === f.currentVersion ? null : v.version)}>
                          Sélectionner
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="ep-atelier-versions-foot">
              <button type="button" className="ep-btn-compact ep-btn-compact--dark" style={{ flex: 1 }} disabled={!shownFile || !canWrite} onClick={() => shownFile && setVersionModal(fileAsItem(shownFile))}>
                ＋ Nouvelle version
              </button>
              <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={head < 2} onClick={startCompare}>
                Comparer
              </button>
            </div>
            <div className="ep-atelier-versions-note">
              Sélectionner une ancienne version ne la restaure pas : l&apos;atelier passe en lecture seule jusqu&apos;au retour sur v{head || 1}.
            </div>
          </div>
        )}

        <div style={{ flex: 1 }} />
        <div className="ep-atelier-right-foot">
          {shownFile ? (
            <button type="button" className="ep-atelier-shown" aria-haspopup="menu" onClick={(e) => openFileMenuRef.current(e.currentTarget)}>
              <b>
                {shownLabel} <CaretDownIcon size={8} />
              </b>
              {shownMeta && (
                <span>
                  <Parts items={[firstName(shownMeta.authorName), relativeTime(shownMeta.createdAt)]} />
                </span>
              )}
            </button>
          ) : (
            <span className="ep-atelier-shown">
              <b>Aucun fichier</b>
            </span>
          )}
          <button
            type="button"
            className="ep-btn-compact ep-btn-compact--dark"
            style={{ marginLeft: 'auto', fontSize: 11, padding: '7px 10px', minHeight: 0 }}
            disabled={!shownFile || !canWrite}
            onClick={() => shownFile && setVersionModal(fileAsItem(shownFile))}
          >
            ＋ Version
          </button>
        </div>
      </aside>

      {/* ── « Fichier affiché » (from the bar, the footer and the shown version's ⋯) ── */}
      {fileMenu && (
        <ContextMenu at={fileMenu} label="Fichier affiché" onClose={() => setFileMenu(null)} width={300}>
          <MenuHead title="Fichier affiché" />
          <div style={{ padding: '6px 0' }}>
            <div className="ep-atelier-menu-section">Étape</div>
            {[...KIND_ORDER, null].map((kind) => {
              const files = dessinFiles.filter((f) => (kind ? f.kind === kind : !f.kind || !KIND_ORDER.includes(f.kind as (typeof KIND_ORDER)[number])));
              // Empty stages are listed like the redesign's « Propre · aucun fichier » (lettrage only once it exists).
              if (files.length === 0 && (kind === null || kind === 'lettrage')) return null;
              const label = kind ? ASSET_KIND_META[kind].label : fileLabel(files[0]!);
              const isShownGroup = files.some((f) => f.assetId === shownFile?.assetId);
              return (
                <div key={kind ?? 'other'}>
                  <div className="ep-atelier-menu-group">
                    <span className="ep-atelier-dot" style={{ width: 7, height: 7, background: isShownGroup ? 'var(--red)' : (KIND_DOT[kind ?? ''] ?? 'var(--muted2)') }} />
                    {label}
                    {files.length === 0 && <span className="ep-atelier-menu-none">aucun fichier</span>}
                  </div>
                  {files.flatMap((f) =>
                    (versions[f.assetId] ?? []).map((v) => {
                      const shown = f.assetId === shownFile?.assetId && v.version === shownVersion;
                      return (
                        <MenuRow
                          key={`${f.assetId}-${v.version}`}
                          strong={shown}
                          hint={shown ? 'affichée' : undefined}
                          hintRed
                          onClick={() => {
                            setFileMenu(null);
                            viewVersion(f.assetId, v.version === f.currentVersion ? null : v.version);
                          }}
                        >
                          <span style={{ paddingLeft: 14, fontSize: 12 }}>v{v.version}</span>
                          <span style={{ fontSize: 10, color: 'var(--muted2)', fontWeight: 400 }}>
                            <Parts items={[files.length > 1 && f.filename, firstName(v.authorName), relativeTime(v.createdAt), v.status === 'proposee' && 'en attente de fusion']} />
                          </span>
                        </MenuRow>
                      );
                    }),
                  )}
                </div>
              );
            })}
            {dessinFiles.some((f) => f.kind === 'nemu' && f.assetId !== shownFile?.assetId) && (
              <MenuRow sep onClick={() => void toggleNemu()} hint={nemuUrl ? <Parts items={['actif', '40 %']} /> : '40 %'} strong={!!nemuUrl}>
                Superposer le nemu
              </MenuRow>
            )}
            <MenuRow
              sep={!dessinFiles.some((f) => f.kind === 'nemu' && f.assetId !== shownFile?.assetId)}
              disabled={head < 2}
              onClick={() => {
                setFileMenu(null);
                startCompare();
              }}
            >
              Comparer deux versions
            </MenuRow>
            <MenuRow
              sep
              strong
              disabled={!shownFile || !canWrite}
              onClick={() => {
                setFileMenu(null);
                if (shownFile) setVersionModal(fileAsItem(shownFile));
              }}
            >
              ＋ Importer une nouvelle version
            </MenuRow>
            <MenuRow
              disabled={!sel?.toImageUrl}
              onClick={() => {
                setFileMenu(null);
                if (sel?.toImageUrl) window.open(sel.toImageUrl, '_blank', 'noopener');
              }}
            >
              Télécharger le fichier affiché
            </MenuRow>
            <MenuRow hint="›" onClick={() => router.push(`/projet/${slug}?tab=fichiers&ch=${chapter.number}`)}>
              Voir dans Fichiers
            </MenuRow>
          </div>
          {shownFile && (
            <MenuNote>
              L&apos;import remplace l&apos;affichage sans écraser v{head} : la planche passe en v{head + 1}.
            </MenuNote>
          )}
        </ContextMenu>
      )}

      {/* ── « Assignée à … ▾ » on a correction card ── */}
      {assignMenu && (
        <ContextMenu at={assignMenu.at} label="Assignée à" onClose={() => setAssignMenu(null)} width={220}>
          <MenuHead title="Assignée à" />
          <div style={{ padding: '6px 0' }}>
            {members.map((m) => (
              <MenuRow
                key={m.accountId}
                strong={assignMenu.c.assigneeId === m.accountId}
                onClick={() => {
                  const c = assignMenu.c;
                  setAssignMenu(null);
                  if (c.assigneeId !== m.accountId) void writeCorrection(c, { assigneeId: m.accountId }, 'Assignation refusée.');
                }}
              >
                {m.displayName}
              </MenuRow>
            ))}
            <MenuRow
              sep
              disabled={!assignMenu.c.assigneeId}
              onClick={() => {
                const c = assignMenu.c;
                setAssignMenu(null);
                void writeCorrection(c, { assigneeId: null }, 'Assignation refusée.');
              }}
            >
              Non assignée
            </MenuRow>
          </div>
        </ContextMenu>
      )}

      {confirmDel && (
        <ConfirmDialog
          title={confirmDel.kind === 'correction' ? 'Supprimer cette demande ?' : 'Supprimer ce commentaire ?'}
          confirmLabel="Supprimer"
          onConfirm={() => {
            const t = confirmDel;
            setConfirmDel(null);
            void doDelete(t);
          }}
          onCancel={() => setConfirmDel(null)}
        />
      )}

      {offer && (
        <ConfirmDialog
          title="Scénario non enregistré"
          message={`Cette planche passerait en ${STAGE_META[offer.stage].label}, rattachée à la dernière version enregistrée, sans les modifications en cours dans l’éditeur.`}
          confirmLabel="Créer une version"
          confirmIntent="success"
          confirmHref={`/projet/${slug}/editeur/${page.id}`}
          secondaryLabel="Passer sans version"
          onSecondary={() => {
            const o = offer;
            setOffer(null);
            if (o.choice) {
              void handOff(o.choice, true).then((failure) => failure && setStageError(failure));
            } else void onStageClick(o.stage, true);
          }}
          onConfirm={() => setOffer(null)}
          onCancel={() => setOffer(null)}
        />
      )}

      {versionModal && (
        <AssetVersionsModal
          slug={slug}
          canManage={workspace.viewer.canManage}
          canMerge={workspace.viewer.canMerge ?? false}
          asset={versionModal}
          onClose={() => setVersionModal(null)}
          onUpdated={() => {
            // A new version bumps the head: show it, and refresh the version lists + the planche's chips.
            setCompare(false);
            setParams({ file: versionModal.id });
            setReloadKey((k) => k + 1);
            reload();
          }}
        />
      )}

      {toast && (
        <div className="ep-atelier-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
