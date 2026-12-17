import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { OVERSIGHT_MOTIVES, type OversightMotive } from '@encre-et-plume/shared';

// The global ValidationPipe does not transform: numbers arrive as strings (same pattern as ActionLogQueryDto).
const PAGE = /^[1-9]\d{0,5}$/; // page >= 1, bounded: a huge value would overflow Prisma's skip

/** The purpose of a read (required by the service on every logged read). */
class PurposeDto {
  @IsOptional()
  @IsIn(OVERSIGHT_MOTIVES)
  motive?: OversightMotive;

  @IsOptional()
  @IsUUID()
  reportId?: string;
}

export class OversightThreadQueryDto extends PurposeDto {
  @IsOptional()
  @Matches(PAGE)
  page?: string;

  @IsOptional()
  @Matches(/^([1-9]|[1-9]\d|100)$/) // 1..100
  limit?: string;
}

const num = (v?: string) => (v ? Number(v) : undefined);
export const toThreadQuery = (q: OversightThreadQueryDto) => ({ page: num(q.page), limit: num(q.limit), motive: q.motive, reportId: q.reportId });
