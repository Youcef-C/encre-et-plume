// Studio 6A/6B « romans » — the read side of a novel's chapters: signes, open comments, « depuis ».
// Dependency-free (like relay.ts): ProjectsService.getWorkspace and NovelChaptersService both call it,
// and importing either service from here would re-open the projects require cycle.
import { isNovelProject, manuscriptSignes, type NovelChapterState, type NovelStage } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

export type ManuscriptChapterRow = { id: string; stage: string; holderId: string | null; targetChars: number };
type CommentVersions = { currentVersion: number; scenarioDoc: { comments: { version: number | null }[] } | null };

/** The chapter's manuscript = its OLDEST chapter-scoped `scenario` file — the same rule as
 *  ScenarioDocumentsService.findChapterScenario, so the editor and the chemin de fer read one document. */
export const MANUSCRIPT_WHERE = (chapterId: string) => ({ chapterId, kind: 'scenario' });

/** CS-26 for prose: a comment filed against an older version was answered by a newer one. A comment
 *  with no recorded version (pre-CS-5 rows) stays open — never silently unblock « Validé ». */
export const openCommentCount = (a: CommentVersions | null): number =>
  a?.scenarioDoc?.comments.filter((c) => c.version === null || c.version === a.currentVersion).length ?? 0;

/**
 * Every given chapter's NovelChapterState in TWO queries whatever the chapter count: the manuscripts
 * (draft JSON + comment versions) and one GROUP BY over the chapter-level relay journal.
 */
export async function loadManuscripts(
  prisma: Pick<PrismaService, 'asset' | 'relayEvent'>,
  projectId: string,
  chapters: ManuscriptChapterRow[],
): Promise<Map<string, NovelChapterState>> {
  const out = new Map<string, NovelChapterState>();
  if (chapters.length === 0) return out;
  const ids = chapters.map((c) => c.id);
  const [assets, relay] = await Promise.all([
    prisma.asset.findMany({
      where: { chapterId: { in: ids }, kind: 'scenario' },
      orderBy: { createdAt: 'asc' },
      select: { chapterId: true, currentVersion: true, scenarioDoc: { select: { contentJson: true, comments: { select: { version: true } } } } },
    }),
    prisma.relayEvent.groupBy({
      by: ['chapterId', 'kind'],
      where: { projectId, chapterId: { in: ids }, pageId: null, kind: { in: ['handoff', 'take', 'stage'] } },
      _max: { createdAt: true },
    }),
  ]);

  const manuscript = new Map<string, (typeof assets)[number]>();
  for (const a of assets) if (a.chapterId && !manuscript.has(a.chapterId)) manuscript.set(a.chapterId, a);
  const latest = (chapterId: string, kinds: string[]): string | null => {
    let best: Date | null = null;
    for (const r of relay) {
      const at = r._max.createdAt;
      if (r.chapterId === chapterId && kinds.includes(r.kind) && at && (!best || at > best)) best = at;
    }
    return best ? best.toISOString() : null;
  };

  for (const c of chapters) {
    const m = manuscript.get(c.id) ?? null;
    out.set(c.id, {
      stage: c.stage as NovelStage,
      holderId: c.holderId,
      targetChars: c.targetChars,
      signes: m?.scenarioDoc ? manuscriptSignes(m.scenarioDoc.contentJson) : 0,
      openComments: openCommentCount(m),
      heldSince: latest(c.id, ['handoff', 'take']),
      stageSince: latest(c.id, ['stage']),
    });
  }
  return out;
}

/** getWorkspace's novel half: the flag, and every chapter's state — no query at all on a manga project. */
export async function workspaceManuscripts(
  prisma: Pick<PrismaService, 'asset' | 'relayEvent'>,
  project: { id: string; kind: string },
  work: { format: string; chapters: ManuscriptChapterRow[] },
): Promise<{ novel: boolean; byChapter: Map<string, NovelChapterState> | null }> {
  const novel = isNovelProject(project.kind, work.format);
  return { novel, byChapter: novel ? await loadManuscripts(prisma, project.id, work.chapters) : null };
}
