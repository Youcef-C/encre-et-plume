'use client';

// /projet/[slug] — the Studio's tab content. The shell (bar, tabs, workspace fetch, current chapter)
// is <StudioProject> in the route layout; this picks the panel for `?tab=`.
import { useSearchParams } from 'next/navigation';
import { studioTabFrom, useStudioProject } from '../studio/StudioProject';
import PlanchesTab from '../studio/PlanchesTab';
import NovelChaptersTab from '../studio/NovelChaptersTab';
import InfosTab from '../studio/InfosTab';
import FichiersTab from '../studio/FichiersTab';
import GroupeTab from '../studio/GroupeTab';
import RelaisTab from '../studio/RelaisTab';
import ScenarioTab from '../studio/ScenarioTab';
import ChapterRail from '../studio/ChapterRail';

export default function ProjectWorkspaceClient() {
  const search = useSearchParams();
  const tab = studioTabFrom(search.get('tab'));
  const { workspace } = useStudioProject();

  // The chapter list sits on the left of every tab (owner 2026-12-14) — not for a novel, whose
  // « Chapitres » tab already is the chapter list.
  return (
    <div className="ep-studio-split">
      {!workspace.novel && <ChapterRail showScenarioCard={tab !== 'scenario'} />}
      <div className="ep-studio-split-main">
        {tab === 'planches' && (workspace.novel ? <NovelChaptersTab /> : <PlanchesTab />)}
        {/* 6B « Illustrations » has no frame — the project's files are the nearest equivalent. */}
        {tab === 'illustrations' && <FichiersTab />}
        {tab === 'infos' && <InfosTab />}
        {tab === 'fichiers' && <FichiersTab />}
        {tab === 'groupe' && <GroupeTab />}
        {tab === 'relais' && <RelaisTab />}
        {tab === 'scenario' && <ScenarioTab />}
      </div>
    </div>
  );
}
