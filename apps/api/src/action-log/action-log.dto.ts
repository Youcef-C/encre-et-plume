import { IsIn, IsISO8601, IsOptional, Matches } from 'class-validator';
import { ACTION_TYPES, type ActionLogQuery, type ActionType } from '@encre-et-plume/shared';

// The global ValidationPipe does not transform: numbers arrive as strings.
export class ActionLogQueryDto {
  @IsOptional()
  @Matches(/^[1-9]\d{0,5}$/) // page >= 1, bounded: a huge value would overflow Prisma's skip
  page?: string;

  @IsOptional()
  @Matches(/^([1-9]|[1-4]\d|50)$/) // 1..50
  limit?: string;

  @IsOptional()
  @IsIn(ACTION_TYPES)
  action?: ActionType;

  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

export const toQuery = (q: ActionLogQueryDto): ActionLogQuery => ({
  page: q.page ? Number(q.page) : undefined,
  limit: q.limit ? Number(q.limit) : undefined,
  action: q.action,
  from: q.from,
  to: q.to,
});
