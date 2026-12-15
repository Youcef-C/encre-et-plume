import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { BAN_CONTEXTS, BAN_REASON_MAX, type BanContext, type BanRequest, type UnbanRequest } from '@encre-et-plume/shared';

export class BanDto implements BanRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(BAN_REASON_MAX)
  reason!: string;

  @IsOptional()
  @IsIn(BAN_CONTEXTS)
  sourceContext?: BanContext;

  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @IsOptional()
  @IsBoolean()
  confirmAdmin?: boolean;
}

export class UnbanDto implements UnbanRequest {
  @IsOptional()
  @IsString()
  @MaxLength(BAN_REASON_MAX)
  reason?: string;
}
