'use client';

// The Studio shell for one project (/projet/[slug]/*): fetches the workspace ONCE for every Studio route
// (planches, scénario, relais, fichiers, groupe, infos, tout le tome, atelier), owns the current chapter
// (`?ch=<number>`), and draws the Studio bar + tab row around the route.
import Parts from '../Parts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ProjectWorkspaceResponse, WorkspaceChapter, WorkspacePage } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { getProjectWorkspace } from '../../lib/api';
import ExportMenu from './ExportMenu';
import StudioBar from './StudioBar';
import { fmt, novelHref, stateOf } from './novel-kit';
import './studio.css';
import { useReadOnly } from '../../lib/viewAs';

export const STUDIO_TABS = [
  { key: 'planches', label: 'Planches' },
  { key: 'scenario', label: 'Scénario du chapitre' },
  { key: 'relais', label: 'Relais' },
  { key: 'fichiers', label: 'Fichiers' },
  { key: 'groupe', label: 'Groupe' },
  { key: 'infos', label: 'Infos' },
] as const;
/** 6A/6B — a novel's tab row: the chapter is the unit of work (« Chapitres » keeps the `planches` key so
 *  its views — chemin de fer, table, éditeur — stay inside the default tab), « Illustrations » replaces
 *  « Scénario du chapitre ». */
export const NOVEL_TABS = [
  { key: 'planches', label: 'Chapitres' },
  { key: 'illustrations', label: 'Illustrations' },
  { key: 'relais', label: 'Relais' },
  { key: 'fichiers', label: 'Fichiers' },
  { key: 'groupe', label: 'Groupe' },
  { key: 'infos', label: 'Infos' },
] as const;
export type StudioTab = (typeof STUDIO_TABS)[number]['key'] | 'illustrations';

/** Old CS-2 `?tab=` values keep working: the board and the chapters list are now the Planches tab. */
export function studioTabFrom(param: string | null): StudioTab {
  if (param === 'illustrations' || (param && STUDIO_TABS.some((t) => t.key === param))) return param as StudioTab;
  return 'planches';
}

interface StudioProjectCtx {
  slug: string;
  workspace: ProjectWorkspaceResponse;
  /** Refetch the workspace in place (no skeleton flash). */
  reload: () => void;
  /** Replace the workspace locally after an optimistic write. */
  setWorkspace: (w: ProjectWorkspaceResponse) => void;
  chapter: WorkspaceChapter | null;
  /** `number` lets a caller select a chapter it just created, before the reloaded workspace lists it. */
  setChapterId: (id: string, number?: number) => void;
  /** The current chapter's planches, in reading order. */
  chapterPages: WorkspacePage[];
  /** Put screen-specific controls in the Studio bar after « Tout le tome » (the Atelier's planche and
   *  file pickers). Pass null on unmount. */
  setBarExtra: (node: React.ReactNode) => void;
}

const Ctx = createContext<StudioProjectCtx | null>(null);

export function useStudioProject(): StudioProjectCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStudioProject outside <StudioProject>');
  return v;
}

/** Optional variant for components that also render outside the Studio (tests, legacy routes). */
export function useMaybeStudioProject(): StudioProjectCtx | null {
  return useContext(Ctx);
}

/** The chapter the Studio opens on: the first one still in production, else the last. */
function defaultChapter(w: ProjectWorkspaceResponse): WorkspaceChapter | null {
  const sorted = [...w.chapters].sort((a, b) => a.number - b.number);
  if (w.novel) return sorted.find((c) => stateOf(c).stage !== 'valide') ?? sorted[sorted.length - 1] ?? null;
  const inProgress = sorted.find((c) => {
    const pages = w.pages.filter((p) => p.chapterId === c.id);
    return pages.length === 0 || pages.some((p) => p.stage !== 'valide');
  });
  return inProgress ?? sorted[sorted.length - 1] ?? null;
}

/** The highlighted tab; `'none'` = the tab row shows with nothing selected (5F Publier); null = no tab row. */
function activeTab(pathname: string, slug: string, tabParam: string | null): StudioTab | 'none' | null {
  const rest = pathname.slice(`/projet/${slug}`.length);
  if (rest.startsWith('/revision')) return null; // Atelier: no tab row
  if (rest.startsWith('/publier')) return 'none';
  if (rest.startsWith('/editeur')) return 'scenario';
  if (rest.startsWith('/groupe')) return 'groupe';
  if (rest.startsWith('/arrangement')) return 'planches';
  return studioTabFrom(tabParam);
}

export default function StudioProject({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const slug = Array.isArray(params.slug) ? params.slug[0]! : (params.slug as string);
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const search = useSearchParams();
  const { account, loading: sessionLoading } = useSession();

  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'ready'; data: ProjectWorkspaceResponse } | { kind: 'error' }
  >({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [barExtra, setBarExtra] = useState<React.ReactNode>(null);

  useEffect(() => {
    if (sessionLoading) return;
    if (!account) {
      router.replace(`/connexion?next=/projet/${slug}`);
      return;
    }
    let alive = true;
    if (reloadKey === 0) setState({ kind: 'loading' });
    getProjectWorkspace(slug)
      .then((data) => alive && setState({ kind: 'ready', data }))
      .catch(() => alive && setState({ kind: 'error' }));
    return () => {
      alive = false;
    };
  }, [slug, account, sessionLoading, router, reloadKey]);

  // Task 25: while an admin views the site as a member, the whole Studio reads as theirs but locked (the API refuses the writes anyway).
  const { readOnly } = useReadOnly();
  const workspace = useMemo(() => {
    if (state.kind !== 'ready') return null;
    if (!readOnly) return state.data;
    return { ...state.data, viewer: { ...state.data.viewer, canWrite: false, canManage: false, canMerge: false, isLeader: false } };
  }, [state, readOnly]);
  const chParam = search.get('ch');
  const chapter = useMemo(() => {
    if (!workspace) return null;
    const byNumber = chParam ? workspace.chapters.find((c) => String(c.number) === chParam) : undefined;
    return byNumber ?? defaultChapter(workspace);
  }, [workspace, chParam]);

  const setChapterId = useCallback(
    (id: string, number?: number) => {
      const n = workspace?.chapters.find((x) => x.id === id)?.number ?? number;
      if (n === undefined) return;
      // Task 28 — the Cases editor's document is one planche of one chapter: picking another chapter there
      // (the rail beside it, the bar) opens that chapter's first planche, or its scenario when it has none.
      const editing = pathname.match(/^\/projet\/[^/]+\/editeur\/([^/]+)/)?.[1];
      const editedPage = editing ? workspace?.pages.find((p) => p.id === editing) : undefined;
      if (editedPage && editedPage.chapterId !== id) {
        const first = workspace!.pages.filter((p) => p.chapterId === id).sort((a, b) => a.position - b.position)[0];
        router.push(first ? `/projet/${slug}/editeur/${first.id}?ch=${n}` : `/projet/${slug}?tab=scenario&ch=${n}`);
        return;
      }
      const qs = new URLSearchParams(search.toString());
      qs.set('ch', String(n));
      router.replace(`${pathname}?${qs.toString()}`, { scroll: false });
    },
    [workspace, search, pathname, router, slug],
  );

  const chapterPages = useMemo(
    () =>
      workspace && chapter
        ? workspace.pages.filter((p) => p.chapterId === chapter.id).sort((a, b) => a.position - b.position)
        : [],
    [workspace, chapter],
  );

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const setWorkspace = useCallback((w: ProjectWorkspaceResponse) => setState({ kind: 'ready', data: w }), []);

  if (sessionLoading || !account || state.kind === 'loading') {
    return (
      <div className="ep-studio">
        <div className="ep-studio-bar" aria-hidden="true" />
        <div role="status" aria-label="Chargement…" className="ep-skeleton-delayed" style={{ padding: '24px 28px' }}>
          <div aria-hidden="true" style={{ height: 360, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
        </div>
      </div>
    );
  }

  if (state.kind === 'error' || !workspace) {
    return (
      <div className="ep-studio">
        <StudioBar kind="projects" />
        <div style={{ maxWidth: 620, margin: '48px auto', padding: '0 20px', width: '100%' }}>
          <div style={{ background: 'var(--surface)', borderRadius: 4, padding: '28px 24px' }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 24, textTransform: 'uppercase', marginBottom: 10 }}>
              Projet introuvable
            </div>
            <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 16 }}>
              Ce projet n&apos;existe pas ou vous n&apos;y avez pas accès.
            </p>
            <Link href="/projets" style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
              ‹ Projets
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const tab = activeTab(pathname, slug, search.get('tab'));
  const novel = !!workspace.novel;
  const tabs = novel ? NOVEL_TABS : STUDIO_TABS;
  const validated = chapterPages.filter((p) => p.stage === 'valide').length;
  const corrections = chapterPages.reduce((n, p) => n + p.openCorrectionCount, 0);
  const novelStates = novel ? workspace.chapters.map(stateOf) : [];
  const novelValidated = novelStates.filter((m) => m.stage === 'valide').length;
  const chQs = chapter ? `ch=${chapter.number}` : '';
  const hrefFor = (t: StudioTab) =>
    t === 'planches' ? `/projet/${slug}${chQs ? `?${chQs}` : ''}` : `/projet/${slug}?tab=${t}${chQs ? `&${chQs}` : ''}`;

  return (
    <Ctx.Provider value={{ slug, workspace, reload, setWorkspace, chapter, setChapterId, chapterPages, setBarExtra }}>
      <div className="ep-studio">
        <StudioBar
          kind="project"
          slug={slug}
          title={workspace.title}
          chapters={[...workspace.chapters].sort((a, b) => a.number - b.number)}
          chapterId={chapter?.id ?? null}
          onChapterChange={setChapterId}
          members={workspace.members}
          tomeActive={novel ? search.get('view') === 'table' : pathname.startsWith(`/projet/${slug}/arrangement`)}
          tome={novel ? { label: 'Tout le manuscrit', href: novelHref(slug, chapter?.number, 'table') } : undefined}
          extra={barExtra}
          exporter={<ExportMenu variant="bar" />}
        />
        {tab && (
          <nav className="ep-studio-tabs" aria-label="Sections du projet">
            {tabs.map((t) => (
              <Link key={t.key} href={hrefFor(t.key)} className="ep-studio-tab" aria-current={tab === t.key ? 'page' : undefined}>
                {t.label}
              </Link>
            ))}
            {novel ? (
              <span className="ep-studio-tabs-summary">
                <Parts
                  peers
                  items={[
                    <><b>{workspace.chapters.length}</b> chapitre{workspace.chapters.length > 1 ? 's' : ''}</>,
                    <><b>{fmt(novelStates.reduce((n, m) => n + m.signes, 0))}</b> signes</>,
                    <><b>{novelValidated}</b> validé{novelValidated > 1 ? 's' : ''}</>,
                  ]}
                />
              </span>
            ) : chapter && (
              <span className="ep-studio-tabs-summary">
                <Parts
                  peers
                  items={[
                    <><b>{chapterPages.length}</b> planche{chapterPages.length > 1 ? 's' : ''}</>,
                    <><b>{validated}</b> validée{validated > 1 ? 's' : ''}</>,
                    <><b>{corrections}</b> correction{corrections > 1 ? 's' : ''}</>,
                  ]}
                />
              </span>
            )}
          </nav>
        )}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{children}</div>
      </div>
    </Ctx.Provider>
  );
}
