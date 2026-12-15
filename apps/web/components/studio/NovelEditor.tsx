'use client';

// Studio · Chapitres (romans) › Éditeur — redesign 6A « Éditeur · romans ». The chapter's manuscript in
// the SAME editor as the chapter scenario (2B): one chapter-scoped document (the `scenario` asset of the
// chapter — for a novel it IS the manuscript), its versions and comments, live presence. This screen
// adds only the novel chrome: the chapters rail, the page header, the illustration tools and the dark
// chapter bar (statut · la main · Passer la main).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import type { Editor } from '@tiptap/react';
import type { AssetItem, ChapterScenarioResponse, NovelStage, WorkspaceChapter } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { createChapter, getChapterScenario, listProjectAssets, updateManuscriptChapter } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { useScrollLock } from '../../lib/useScrollLock';
import { EditorLoaded, EditorSkeleton, type NovelChrome } from '../editeur/EditorClient';
import { ILLUSTRATION_PICK_EVENT, insertIllustration, replaceIllustration, type IllustrationAttrs } from '../editor/richtext/novel-schema';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import Parts from '../Parts';
import { CaretDownIcon, XIcon } from '../icons';
import { MenuHead, MenuRow } from './ContextMenu';
import { useStudioProject } from './StudioProject';
import { fmt, firstName, novelHref, pad, since, stateOf } from './novel-kit';
import './romans.css';

/** « Statut · Écriture en cours » — what the stage means for the person holding the chapter. */
const STATUS: Record<NovelStage, string> = {
  plan: 'Plan',
  brouillon: 'Écriture en cours',
  relecture: 'Relecture en cours',
  corrections: 'Corrections à traiter',
  valide: 'Validé',
};

export default function NovelEditor() {
  const { slug, chapter } = useStudioProject();
  const { account } = useSession();
  if (!account) return <EditorSkeleton />;
  if (!chapter) return <Notice>Créez un chapitre pour écrire le manuscrit.</Notice>;
  return <Manuscript key={`${chapter.id}:${account.id}`} slug={slug} chapter={chapter} account={account} />;
}

function Manuscript({
  slug,
  chapter,
  account,
}: {
  slug: string;
  chapter: WorkspaceChapter;
  account: { id: string; displayName: string; role: string; avatar?: string | null };
}) {
  const feed = useFetchState<ChapterScenarioResponse>(() => getChapterScenario(chapter.id), [chapter.id]);
  const [signes, setSignes] = useState<number | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [picker, setPicker] = useState<{ pos: number | null } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const { reload } = useStudioProject();

  // The chemin de fer counts signes from the STORED draft: refresh the workspace once the editor has
  // flushed its last compaction on the way out (EditorLoaded compacts on unmount).
  useEffect(() => () => void setTimeout(reload, 800), [reload]);

  // « Remplacer » on an illustration block (a plain-DOM node view) asks for the picker through a DOM event.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onPick = (e: Event) => setPicker({ pos: (e as CustomEvent<{ pos: number }>).detail.pos });
    el.addEventListener(ILLUSTRATION_PICK_EVENT, onPick);
    return () => el.removeEventListener(ILLUSTRATION_PICK_EVENT, onPick);
  }, [feed.state]);

  const novel: NovelChrome = {
    chapterNumber: chapter.number,
    chapterTitle: chapter.title ?? 'Sans titre',
    rail: <Rail slug={slug} current={chapter} liveSignes={signes} />,
    bar: (live) => <ChapterBar chapter={chapter} openComments={live.openComments} editor={editor} />,
    onSignes: setSignes,
    onEditor: setEditor,
    onInsertIllustration: () => setPicker({ pos: null }),
  };

  if (feed.state === 'loading') return <EditorSkeleton />;
  if (feed.state === 'error' || !feed.data) return <Notice>Le manuscrit de ce chapitre est indisponible.</Notice>;
  // A member without « Écriture » opening a chapter nobody has written yet: nothing to show or join.
  if (!feed.data.asset) return <Notice>Ce chapitre n’a pas encore été commencé.</Notice>;

  return (
    <div ref={wrapRef} className="ep-romans-editor">
      <EditorLoaded slug={slug} target={{ kind: 'chapter', chapterId: chapter.id }} initial={feed.data} account={account} novel={novel} />
      {picker && editor && (
        <IllustrationPicker
          slug={slug}
          replacing={picker.pos != null}
          onClose={() => setPicker(null)}
          onPick={(attrs) => {
            if (picker.pos == null) insertIllustration(editor, attrs);
            else replaceIllustration(editor, picker.pos, attrs);
            setPicker(null);
          }}
        />
      )}
    </div>
  );
}

/** The left rail: the manuscript's chapters (signes · étape), « ＋ Nouveau chapitre », the manuscript total. */
function Rail({ slug, current, liveSignes }: { slug: string; current: WorkspaceChapter; liveSignes: number | null }) {
  const { workspace, setChapterId, reload } = useStudioProject();
  const [busy, setBusy] = useState(false);
  const chapters = useMemo(() => [...workspace.chapters].sort((a, b) => a.number - b.number), [workspace.chapters]);
  const signesOf = (c: WorkspaceChapter) => (c.id === current.id && liveSignes != null ? liveSignes : stateOf(c).signes);
  const total = chapters.reduce((n, c) => n + signesOf(c), 0);
  const target = workspace.targetChars ?? null;

  return (
    <>
      <div className="ep-ed-eyebrow ep-novel-rail-head">Chapitres</div>
      <nav className="ep-novel-rail-list" aria-label="Chapitres du manuscrit">
        {chapters.map((c) => {
          const m = stateOf(c);
          const n = signesOf(c);
          const status = m.stage === 'valide' ? 'validé' : m.stage === 'plan' && n === 0 ? null : 'en cours';
          return (
            <button key={c.id} type="button" className="ep-novel-rail-item" aria-current={c.id === current.id ? 'page' : undefined} onClick={() => setChapterId(c.id)}>
              <span className="ep-novel-rail-line">
                <span>{pad(c.number)}</span>
                <span className="ep-novel-rail-title">{c.title ?? 'Sans titre'}</span>
              </span>
              <span className="ep-novel-rail-sub">
                <Parts items={[`${fmt(n)} signe${n === 1 ? '' : 's'}`, status]} />
              </span>
            </button>
          );
        })}
      </nav>
      {workspace.viewer.canWrite && (
        <button
          type="button"
          className="ep-novel-rail-new"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const created = await createChapter(slug, {});
              reload();
              setChapterId(created.id, created.number);
            } finally {
              setBusy(false);
            }
          }}
        >
          ＋ Nouveau chapitre
        </button>
      )}
      <div style={{ flex: 1 }} />
      <div className="ep-novel-rail-total">
        <b>Manuscrit</b>
        <span>
          {fmt(total)} signes{target ? ` sur ${fmt(target)} visés` : ''}
        </span>
        {target ? (
          <span className="ep-novel-rail-bar">
            <span style={{ width: `${Math.min(100, Math.round((total / target) * 100))}%` }} />
          </span>
        ) : null}
      </div>
    </>
  );
}

/** « CHAPITRE 4 · Statut · Écriture en cours · La main est à Théo depuis 3 j · 1 commentaire ouvert ·
 *  Demander une illustration · Passer la main ▾ ». */
function ChapterBar({ chapter, openComments, editor }: { chapter: WorkspaceChapter; openComments: number; editor: Editor | null }) {
  const { workspace, reload } = useStudioProject();
  const m = stateOf(chapter);
  const holder = m.holderId ? [...(workspace.credits ?? []), ...workspace.members].find((p) => p.accountId === m.holderId) : undefined;
  const canWrite = workspace.viewer.canWrite;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, (restore) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, { width: 268 });

  const handTo = useCallback(
    async (holderId: string | null) => {
      setOpen(false);
      setBusy(true);
      setError(null);
      try {
        await updateManuscriptChapter(chapter.id, { holderId });
        reload();
      } catch (e) {
        setError((e as { message?: string })?.message ?? 'Impossible de passer la main.');
      } finally {
        setBusy(false);
      }
    },
    [chapter.id, reload],
  );

  return (
    <div className="ep-ed-bar">
      <span className="ep-ed-bar-title">Chapitre {chapter.number}</span>
      <span className="ep-ed-bar-chip">
        <Parts items={['Statut', STATUS[m.stage]]} />
      </span>
      <span className="ep-ed-bar-muted">
        {holder ? (
          <>
            La main est à <b>{firstName(holder.displayName)}</b>
            {m.heldSince ? ` depuis ${since(m.heldSince)}` : ''}
          </>
        ) : (
          'Sans main'
        )}
      </span>
      {error && (
        <span role="alert" className="ep-ed-bar-muted" style={{ color: 'var(--red-text)' }}>
          {error}
        </span>
      )}
      <div style={{ flex: '1 1 auto', minWidth: 12 }} />
      {openComments > 0 && (
        <span className="ep-ed-bar-muted">
          {openComments} commentaire{openComments > 1 ? 's ouverts' : ' ouvert'}
        </span>
      )}
      <button
        type="button"
        className="ep-ed-bar-ghost ep-romans-bar-ghost"
        disabled={!canWrite || !editor}
        title="Place un emplacement d'illustration à fournir après ce paragraphe"
        onClick={() => editor && insertIllustration(editor, { assetId: null, title: null, credit: null })}
      >
        Demander une illustration
      </button>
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
          <div ref={panelRef} role="menu" aria-label={`Passer la main, ch. ${pad(chapter.number)}`} style={anchoredPanelStyle(pos, 268)}>
            <MenuHead title={<Parts items={['Passer la main', `ch. ${pad(chapter.number)}`]} />} />
            <div style={{ padding: '6px 0' }}>
              {workspace.members.map((p) => {
                const isHolder = m.holderId === p.accountId;
                return (
                  <MenuRow key={p.accountId} strong={isHolder} hint={isHolder ? 'a la main' : undefined} onClick={() => (isHolder ? setOpen(false) : void handTo(p.accountId))}>
                    <span aria-hidden="true" className="ep-planches-dot-avatar" />
                    {p.displayName}
                  </MenuRow>
                );
              })}
              <MenuRow sep disabled={!m.holderId} onClick={() => void handTo(null)}>
                Laisser sans main
              </MenuRow>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** « Insérer une illustration » / « Remplacer » — the project's image files (Fichiers). */
function IllustrationPicker({
  slug,
  replacing,
  onClose,
  onPick,
}: {
  slug: string;
  replacing: boolean;
  onClose: () => void;
  onPick: (attrs: IllustrationAttrs) => void;
}) {
  useScrollLock();
  const [items, setItems] = useState<AssetItem[] | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { chapter } = useStudioProject();

  useEffect(() => {
    closeRef.current?.focus();
    let alive = true;
    Promise.all([listProjectAssets(slug, { type: 'dessin' }), listProjectAssets(slug, { type: 'ref' })])
      .then(([a, b]) => alive && setItems([...a.items, ...b.items]))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [slug]);

  if (typeof document === 'undefined') return null;
  const title = replacing ? "Remplacer l'illustration" : 'Insérer une illustration';
  return createPortal(
    <div
      className="ep-romans-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="ep-romans-dialog"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="ep-romans-dialog-head">
          <span>{title}</span>
          <button ref={closeRef} type="button" aria-label="Fermer" className="ep-ed-icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }}>
            <XIcon size={14} />
          </button>
        </div>
        <div className="ep-romans-dialog-body">
          {items === null ? (
            <p className="ep-ed-empty">Chargement…</p>
          ) : items.length === 0 ? (
            <p className="ep-ed-empty">
              Aucune image dans les fichiers du projet.{' '}
              <Link href={`/projet/${slug}?tab=fichiers${chapter ? `&ch=${chapter.number}` : ''}`}>Importer dans Fichiers</Link>
            </p>
          ) : (
            <ul className="ep-romans-picks">
              {items.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    className="ep-romans-pick"
                    onClick={() => onPick({ assetId: a.id, title: a.filename.replace(/\.[a-z0-9]+$/i, ''), credit: a.uploadedBy ?? null })}
                  >
                    <span className="ep-romans-pick-thumb" style={a.thumbnailUrl ? { backgroundImage: `url(${a.thumbnailUrl})` } : undefined} aria-hidden="true" />
                    <span className="ep-romans-pick-name">{a.filename}</span>
                    {a.uploadedBy && <span className="ep-romans-pick-by">{a.uploadedBy}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  const { slug, chapter } = useStudioProject();
  return (
    <div role="status" style={{ padding: 28, fontSize: 13, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {children}
      <Link href={novelHref(slug, chapter?.number)} style={{ fontWeight: 700, color: 'var(--ink)' }}>
        ‹ Chemin de fer
      </Link>
    </div>
  );
}
