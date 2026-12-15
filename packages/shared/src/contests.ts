// PUB-7: contest participation contracts. Notification copy and labels live in the web app.

export type ContestStatus = 'active' | 'closed';

export interface ContestListItem {
  id: string;
  title: string;
  description: string | null;
  theme: string | null;
  deadline: string | null;
  entryCount: number;
  status: ContestStatus;
}

export interface ContestDetail extends ContestListItem {
  rules: string | null;
  prizes: string[];
  publicVoting: boolean;
  /** Ranking, scores and winners are public from here on. */
  resultsPublished: boolean;
  /** The caller's own entry, when signed in and entered. */
  myEntryId: string | null;
  /** AD-9: the caller is appointed to this contest's jury (shows the « Jury » link). */
  isJuror: boolean;
  /** PE-6: « Présenté par … »: the editor's house when branded, « Encre & Plume » for a platform contest, else null. */
  presentedBy: string | null;
}

export interface ContestListResponse {
  items: ContestListItem[];
  nextCursor: string | null;
}

export interface ContestEntryItem {
  id: string;
  /** F-14 (owner 2026-12-15): an erased participant's entry stays, « Utilisateur supprimé » with no slug or avatar. */
  participant: { id: string; name: string; slug: string | null; avatar: string | null };
  submission: { type: 'work' | 'illustration'; id: string; title: string; image: string | null; href: string; likes: number };
  /** Null unless the contest has public voting. */
  votes: number | null;
  hasVoted: boolean;
  /** The viewer acts for this entry: their own, or (owner 2026-12-15) the entry of an erased participant whose work they
   *  co-author (no vote on it, its feedback readable). */
  isOwn: boolean;
  /** AD-9 (owner 2026-12-15): the viewer may withdraw this entry (their own, one staff added for them included), until
   *  the results are published. */
  canWithdraw: boolean;
  /** Null until results are published. */
  rank: number | null;
}

export interface ContestEntriesResponse {
  items: ContestEntryItem[];
  nextCursor: string | null;
}

export interface EnterContestRequest {
  workId?: string;
  illustrationId?: string;
}

export interface ContestEntryCreated {
  id: string;
  contestId: string;
  createdAt: string;
}

/** What the caller may enter: their published works and illustrations. */
export interface ContestSubmissionOptions {
  works: { id: string; title: string; image: string | null }[];
  illustrations: { id: string; title: string; image: string | null }[];
}

export interface ContestEntryFeedback {
  comments: { id: string; body: string; createdAt: string }[];
  resultsPublished: boolean;
  /** Both null until results are published. */
  rank: number | null;
  scores: Record<string, number> | null;
}
