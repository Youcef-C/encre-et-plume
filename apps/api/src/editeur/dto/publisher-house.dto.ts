import { IsIn, IsOptional, IsString, IsUrl, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  EDITOR_DECISION_REASON_MAX,
  HOUSE_DESCRIPTION_MAX,
  HOUSE_NAME_DECISIONS,
  HOUSE_NAME_MAX,
  HOUSE_WEBSITE_MAX,
  type HouseNameChangeRequest,
  type HouseNameDecision,
  type HouseNameDecisionRequest,
  type UpdatePublisherHouseRequest,
} from '@encre-et-plume/shared';

/** Task 35 `PUT /editeur/house`: absent = unchanged, null = cleared (IsOptional lets null through). */
export class UpdatePublisherHouseDto implements UpdatePublisherHouseRequest {
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'Le site doit commencer par https://' })
  @MaxLength(HOUSE_WEBSITE_MAX)
  website?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(HOUSE_DESCRIPTION_MAX)
  description?: string | null;

  @IsOptional()
  @IsUUID()
  logoMediaId?: string | null;
}

export class HouseNameChangeDto implements HouseNameChangeRequest {
  @IsString()
  @Matches(/\S/, { message: 'Indiquez le nouveau nom.' })
  @MaxLength(HOUSE_NAME_MAX)
  name!: string;
}

export class HouseNameDecisionDto implements HouseNameDecisionRequest {
  @IsIn(HOUSE_NAME_DECISIONS)
  decision!: HouseNameDecision;

  @IsString()
  @MaxLength(HOUSE_NAME_MAX)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(EDITOR_DECISION_REASON_MAX)
  reason?: string;
}
