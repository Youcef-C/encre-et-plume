import type { OrganizerContestDto } from '@encre-et-plume/shared';
import * as api from './api';

export type ContestScope = 'editeur' | 'admin' | 'jury';
/** One contest screen, three backends: the editor's own routes, the staff console, or the judging routes (appointed reviewers). */
export const contestBackend = (scope: ContestScope) => {
  const judging = scope !== 'editeur';
  return {
    get: (id: string): Promise<OrganizerContestDto> => (scope === 'admin' ? api.getAdminContest(id) : judging ? api.getJudgingContest(id) : api.getMyContest(id)),
    entries: judging ? api.getJudgingEntries : api.getOrganizerContestEntries,
    decide: judging ? api.decideJudgingEntry : api.decideContestEntry,
    comment: judging ? api.commentJudgingEntry : api.commentContestEntry,
    rank: judging ? api.rankJudgingEntries : api.rankContestEntries,
    create: scope === 'admin' ? api.createAdminContest : api.createContest,
    update: scope === 'admin' ? api.updateAdminContest : api.updateContest,
  };
};
