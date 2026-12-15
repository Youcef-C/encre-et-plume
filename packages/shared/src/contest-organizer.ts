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
  /** AD-9: percent (0 to 100) of the ranking given to the public vote; ignored unless publicVoting. Default 0 = jury only. */
  publicWeight?: number;
  /** PE-6: « présenté par » the editor's verified house (ignored on a platform contest, which carries the Encre & Plume banner). */
  branded?: boolean;
  /** PE-6 « Lier un article existant »: an article the caller wrote becomes this contest's announcement. Write-only. */
  articleId?: string | null;
}
export type ContestBriefRequest = ContestBrief;

/** `pending`: an editor's contest submitted for the staff's approval (AD-9), still invisible to the public. */
export type OrganizerContestState = 'draft' | 'pending' | 'live' | 'closed' | 'results';

export interface OrganizerContestDto extends ContestBrief {
  id: string;
  publicWeight: number;
  state: OrganizerContestState;
  /** AD-9: when the editor submitted it for approval (null for a draft or a platform contest). */
  submittedAt: string | null;
  /** AD-9: the staff's reason for the last refusal (shown on the draft until it is submitted again). */
  rejectionReason: string | null;
  /** PE-6: the house name the contest is presented by, null when not branded. */
  branding: string | null;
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
  participant: { id: string; name: string; slug: string | null; avatar: string | null };
  submission: { type: 'work' | 'illustration'; id: string; title: string; href: string; image: string | null };
  /** Public votes received (0 when the contest has no public voting). */
  publicVotes: number;
  accepted: boolean;
  rank: number | null;
  scores: Record<string, number> | null;
  /** AD-9: this reviewer's own scores (`scores` is the jury mean, computed on read until the results freeze it). */
  myScores: Record<string, number> | null;
  comments: { id: string; body: string; visibleToApplicant: boolean; createdAt: string }[];
  createdAt: string;
}

export interface OrganizerEntriesResponse {
  items: OrganizerEntryDto[];
  nextCursor: string | null;
}

export interface DecideEntryRequest {
  accepted?: boolean;
  /** This reviewer's scores; the jury mean is derived. */
  scores?: Record<string, number>;
  /** AD-9: required when someone other than the organizer disqualifies an entry. */
  reason?: string;
}
export interface CommentEntryRequest {
  body: string;
  visibleToApplicant: boolean;
}
export interface RankingRequest {
  /** Only the entries listed change; `rank: null` clears one. Everything else keeps its rank. */
  ranks: { entryId: string; rank: number | null }[];
}

// ── AD-9: contest administration and judging ──

/**
 * The contest's lifecycle moves a staff member can make: `publish` a platform draft, `approve` or `reject` an
 * editor's pending contest (AD-9 « Approuver »), `close`, `publish_results`.
 */
export const CONTEST_STATUS_ACTIONS = ['publish', 'approve', 'reject', 'close', 'publish_results'] as const;
export type ContestStatusAction = (typeof CONTEST_STATUS_ACTIONS)[number];
export const CONTEST_REJECTION_MAX = 500;
export interface ContestStatusRequest {
  status: ContestStatusAction;
  /** Required with `reject`: told to the editor and kept on the draft. */
  reason?: string;
  /** Required with `approve`: the submission the staff member reviewed (a stale page cannot approve another one). */
  submittedAt?: string;
}
/** GET /admin/contests/counts: the approval queue's size (the console's « Concours » badge). */
export interface AdminContestCounts {
  pending: number;
}

export interface AdminContestDto extends OrganizerContestDto {
  /** The editor's name, null for a platform contest. */
  owner: string | null;
}
export interface AdminContestsResponse {
  items: AdminContestDto[];
  nextCursor: string | null;
}

export interface ContestReviewerDto {
  accountId: string;
  name: string;
  slug: string | null;
  /** Entries this person scored, out of `ContestReviewersResponse.entryCount`. Null for a plain juror: progress is for the owner and staff. */
  scored: number | null;
}
export interface ContestReviewersResponse {
  items: ContestReviewerDto[];
  entryCount: number;
  /** The owning editor, a reviewer by default (staff are too, and are not listed). */
  owner: { name: string; scored: number | null } | null;
  /** True when the caller may appoint or remove reviewers. */
  canManage: boolean;
}
export interface AddReviewerRequest {
  accountId: string;
}

/** GET judging/entries/:entryId/scores (organizer and staff): what each juror gave, and the mean. */
export interface EntryScoresResponse {
  reviewers: { accountId: string; name: string; scores: Record<string, number> }[];
  mean: Record<string, number>;
}

/** Staff add an existing public work or illustration of a named creator as an entry. */
export interface AddEntryRequest {
  creatorId: string;
  workId?: string;
  illustrationId?: string;
}

/** Changes the public vote while the contest is live (audited). */
export interface ContestVotingRequest {
  publicVoting: boolean;
  publicWeight: number;
}

export interface ContestRankingItem {
  entryId: string;
  participant: { id: string; name: string };
  title: string;
  /** Jury mean as a percentage of the maximum, 0 when nobody scored it. */
  juryScore: number;
  publicVotes: number;
  /** Jury and public vote blended per the contest's weighting, 0 to 100. */
  score: number;
  /** The rank already designated (a winner), null otherwise. */
  rank: number | null;
}
export interface ContestRankingResponse {
  items: ContestRankingItem[];
  publicWeight: number;
  publicVoting: boolean;
  winnerCount: number;
  /** More entries exist than the leaderboard returns (it keeps the best scores). */
  truncated: boolean;
}
