import { IsIn, IsOptional, IsUUID } from 'class-validator';
import type { PartnerAvailability, TalentSort } from '@encre-et-plume/shared';
import {
  GENRES,
  PARTNER_AVAILABILITY_KEYS,
  PARTNER_LOCATION_TOKENS,
  TALENT_SORTS,
} from '@encre-et-plume/shared';

/** GET /editeur/talents query: every filter is constrained to its allowed options (400 otherwise). */
export class TalentsQueryDto {
  @IsOptional()
  @IsIn(GENRES.map((g) => g.id))
  genre?: string;

  /** A continent name, an ISO country code or a French région (same tokens as GET /partners). */
  @IsOptional()
  @IsIn(PARTNER_LOCATION_TOKENS)
  region?: string;

  @IsOptional()
  @IsIn([...PARTNER_AVAILABILITY_KEYS])
  dispoSignature?: PartnerAvailability;

  @IsOptional()
  @IsIn([...TALENT_SORTS])
  sort?: TalentSort;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  // page / pageSize are parsed leniently + clamped in the service (the global pipe does not transform).
}

/** POST /editeur/shortlist body. */
export class ShortlistAddDto {
  @IsUUID()
  talentId!: string;
}
