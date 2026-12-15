'use client';

// Studio · Scénario du chapitre — redesign 2B in « Scénario · chapitre N » mode: the chapter's
// CONTINUOUS scenario (one text for the whole chapter, before any découpage), in the same editor as
// the planche cases. The document is a chapter-scoped scenario asset, created on first open by a
// member holding « Écriture ».
import type { ChapterScenarioResponse, WorkspaceChapter } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { getChapterScenario } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { EditorLoaded, EditorSkeleton } from '../editeur/EditorClient';
import { useStudioProject } from './StudioProject';

export default function ScenarioTab() {
  const { slug, chapter } = useStudioProject();
  const { account } = useSession();
  if (!account) return <EditorSkeleton />;
  if (!chapter) return <Notice>Créez un chapitre pour écrire son scénario.</Notice>;
  return <ChapterScenario key={`${chapter.id}:${account.id}`} slug={slug} chapter={chapter} account={account} />;
}

function ChapterScenario({
  slug,
  chapter,
  account,
}: {
  slug: string;
  chapter: WorkspaceChapter;
  account: { id: string; displayName: string; role: string; avatar?: string | null };
}) {
  const feed = useFetchState<ChapterScenarioResponse>(() => getChapterScenario(chapter.id), [chapter.id]);
  if (feed.state === 'loading') return <EditorSkeleton />;
  if (feed.state === 'error' || !feed.data) return <Notice>Le scénario de ce chapitre est indisponible.</Notice>;
  // A reader without « Écriture » opening a chapter nobody has written yet: nothing to show or join.
  if (!feed.data.asset) return <Notice>Le scénario de ce chapitre n’a pas encore été commencé.</Notice>;
  return <EditorLoaded slug={slug} target={{ kind: 'chapter', chapterId: chapter.id }} initial={feed.data} account={account} />;
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" style={{ padding: 28, fontSize: 13, color: 'var(--muted)' }}>
      {children}
    </div>
  );
}
