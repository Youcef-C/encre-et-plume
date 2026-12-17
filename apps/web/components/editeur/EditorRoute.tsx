'use client';

// /projet/[slug]/editeur/[pageId] is hosted by the `editeur/` LAYOUT, not the [pageId] page: App Router
// remounts a page whenever its dynamic param changes, which threw the whole editor away (skeleton
// flash) on every planche switch. A layout survives the param change, so EditorClient stays mounted and
// keeps the current planche on screen until the next one has loaded.
// Task 28 (owner) — the Cases editor sits beside the chapter rail, laid out exactly as the Scénario tab
// (ProjectWorkspaceClient): same component, same split, so the same collapse and narrow-screen strip.
import { useParams, useSearchParams } from 'next/navigation';
import ChapterRail from '../studio/ChapterRail';
import { useStudioProject } from '../studio/StudioProject';
import EditorClient from './EditorClient';

export default function EditorRoute() {
  const params = useParams<{ slug: string; pageId: string }>();
  const asset = useSearchParams().get('asset');
  const { workspace } = useStudioProject();
  if (!params?.slug || !params?.pageId) return null;
  return (
    <div className="ep-studio-split">
      {!workspace.novel && <ChapterRail showScenarioCard={false} />}
      <div className="ep-studio-split-main">
        <EditorClient slug={params.slug} pageId={params.pageId} assetId={asset} />
      </div>
    </div>
  );
}
