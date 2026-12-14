import { IsIn, IsOptional } from 'class-validator';
import { TREND_WINDOWS } from '@encre-et-plume/shared';

/** GET /editeur/trends query: the window in days, as sent in the query string (400 for anything else). */
export class TrendsQueryDto {
  @IsOptional()
  @IsIn(TREND_WINDOWS.map(String))
  window?: string;
}
