import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { CONVERSATION_TYPES, type ConversationType } from '@encre-et-plume/shared';

// The global ValidationPipe does not transform: numbers arrive as strings (same pattern as ActionLogQueryDto).
const PAGE = /^[1-9]\d{0,5}$/; // page >= 1, bounded: a huge value would overflow Prisma's skip

export class OversightListQueryDto {
  @IsOptional()
  @IsUUID()
  participantId?: string;

  @IsOptional()
  @IsIn(CONVERSATION_TYPES)
  type?: ConversationType;

  @IsOptional()
  @Matches(PAGE)
  page?: string;

  @IsOptional()
  @Matches(/^([1-9]|[1-4]\d|50)$/) // 1..50
  limit?: string;
}

export class OversightThreadQueryDto {
  @IsOptional()
  @Matches(PAGE)
  page?: string;

  @IsOptional()
  @Matches(/^([1-9]|[1-9]\d|100)$/) // 1..100
  limit?: string;
}

const num = (v?: string) => (v ? Number(v) : undefined);
export const toListQuery = (q: OversightListQueryDto) => ({ participantId: q.participantId, type: q.type, page: num(q.page), limit: num(q.limit) });
export const toThreadQuery = (q: OversightThreadQueryDto) => ({ page: num(q.page), limit: num(q.limit) });
