// PE-6: the organizer side of contests (brief, entries management). Labels live in the web app.

export const CONTEST_CONTENT_TYPES = ['manga', 'roman', 'illustration'] as const;
export type ContestContentType = (typeof CONTEST_CONTENT_TYPES)[number];
export const CONTEST_LEVELS = ['debutant', 'intermediaire', 'confirme', 'expert', 'ouvert'] as const;
export type ContestLevel = (typeof CONTEST_LEVELS)[number];
/** Format / longueur: works reuse the DR-2 longueur facet (+ complete story), illustrations their own two. */
export const CONTEST_LENGTH_TYPES = ['oneshot', 'court', 'long', 'complete', 'illustration-seule', 'serie'] as const;
export type ContestLengthType = (typeof CONTEST_LENGTH_TYPES)[number];
export const CONTEST_PARTICIPATIONS = ['solo', 'teams'] as const;
export type ContestParticipation = (typeof CONTEST_PARTICIPATIONS)[number];

export const CONTEST_SCORE_SCALE_DEFAULT = 10;
export const CONTEST_PAGE_SIZE = 20;

export interface ContestBrief {
  title: string;
  theme: string;
  description: string | null;
  rules: string | null;
  contentTypes: ContestContentType[];
  lengthTypes: ContestLengthType[];
  genres: string[];
  level: ContestLevel;
  participation: ContestParticipation;
  maxTeamSize: number | null;
  startAt: string | null;
  deadline: string;
  resultsAt: string | null;
  winnerCount: number;
  /** One line per reward, « 1re place : … ». */
  prizes: string[];
  judgingCriteria: string[];
  scoreScale: number;
  publicVoting: boolean;
}
export type ContestBriefRequest = ContestBrief;

export type OrganizerContestState = 'draft' | 'live' | 'closed' | 'results';

export interface OrganizerContestDto extends ContestBrief {
  id: string;
  state: OrganizerContestState;
  publishedAt: string | null;
  resultsPublishedAt: string | null;
  entryCount: number;
}

export interface OrganizerContestsResponse {
  items: OrganizerContestDto[];
  nextCursor: string | null;
}

export interface OrganizerEntryDto {
  id: string;
  participant: { id: string; name: string; slug: string | null };
  submission: { type: 'work' | 'illustration'; id: string; title: string; href: string };
  accepted: boolean;
  rank: number | null;
  scores: Record<string, number> | null;
  comments: { id: string; body: string; visibleToApplicant: boolean; createdAt: string }[];
  createdAt: string;
}

export interface OrganizerEntriesResponse {
  items: OrganizerEntryDto[];
  nextCursor: string | null;
}

export interface DecideEntryRequest {
  accepted?: boolean;
  scores?: Record<string, number>;
}
export interface CommentEntryRequest {
  body: string;
  visibleToApplicant: boolean;
}
export interface RankingRequest {
  /** Only the entries listed change; `rank: null` clears one. Everything else keeps its rank. */
  ranks: { entryId: string; rank: number | null }[];
}
