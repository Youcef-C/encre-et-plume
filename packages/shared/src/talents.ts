import type { CreatorRole } from './onboarding.js';

// PE-2: GET /editeur/talents, the talent radar.
export const TALENT_SORTS = ['growth', 'abonnes', 'works'] as const;
export type TalentSort = (typeof TALENT_SORTS)[number];
export const TALENTS_PAGE_SIZE = 20;
export const TALENTS_MAX_PAGE_SIZE = 50;
/** Growth only counts once the current audience reaches this size; below it growth reads 0 (1 to 2 followers is not 100 %). */
export const TALENT_MIN_AUDIENCE_FOR_GROWTH = 5;

export interface TalentDto {
  creatorId: string;
  slug: string;
  name: string;
  avatar: string | null;
  role: CreatorRole;
  city: string | null;
  abonnes: number;
  /** Follower growth over the trailing 30 days, in % (never negative: followers now >= followers older than 30 days). Reads 0 below TALENT_MIN_AUDIENCE_FOR_GROWTH followers; with none 30 days ago it reads 100. */
  growth30d: number;
  /** Published, non-18+ works marked complete, current credits only. */
  completedWorks: number;
  /** 0 to 100, share of the editor's declared editorial-line tags the creator covers; null when the editor declared none. */
  editorialCompatibility: number | null;
  /** In the calling editor's private shortlist (PE-3). */
  shortlisted: boolean;
}

export interface TalentsResponse {
  items: TalentDto[];
  total: number;
  page: number;
  pageSize: number;
}
