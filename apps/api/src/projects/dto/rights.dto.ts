import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsInt, IsOptional, IsString, IsUUID, Min, ValidateNested } from 'class-validator';
import type { RightsClauses, RightsConsentRequest, RightsOwnershipModel, UpdateRightsRequest } from '@encre-et-plume/shared';

// Shape only (the global ValidationPipe whitelists): vocabulary, membership and the publication rule answer in
// French from RightsService, the trust boundary.

export class RightsClausesDto implements RightsClauses {
  @IsBoolean() publication!: boolean;
  @IsBoolean() promotion!: boolean;
  @IsBoolean() concours!: boolean;
  @IsBoolean() espace_editeurs!: boolean;
}

export class UpdateRightsDto implements UpdateRightsRequest {
  @IsString()
  ownershipModel!: RightsOwnershipModel;

  @IsOptional()
  @IsUUID()
  soleOwnerId?: string | null;

  @IsDefined()
  @ValidateNested()
  @Type(() => RightsClausesDto)
  clauses!: RightsClausesDto;

  @IsOptional()
  @IsString()
  notes?: string | null;
}

export class RightsConsentDto implements RightsConsentRequest {
  @IsInt()
  @Min(1)
  version!: number;
}
