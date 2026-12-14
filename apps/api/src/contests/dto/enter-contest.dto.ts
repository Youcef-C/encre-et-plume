import { IsOptional, IsUUID } from 'class-validator';
import type { EnterContestRequest } from '@encre-et-plume/shared';

/** Exactly one of the two; the service enforces it. */
export class EnterContestDto implements EnterContestRequest {
  @IsOptional()
  @IsUUID()
  workId?: string;

  @IsOptional()
  @IsUUID()
  illustrationId?: string;
}
