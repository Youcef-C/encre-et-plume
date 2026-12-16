import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import {
  ADMIN_BULK_MAX,
  ADMIN_BULK_REASON_MAX,
  ADMIN_BULK_REASON_MIN,
  BULK_USER_ACTIONS,
  BULK_USER_ROLES,
  SANCTION_LEVELS,
  SUSPENSION_DURATIONS,
  type BulkUserAction,
  type BulkUsersRequest,
} from '@encre-et-plume/shared';

/** POST /admin/users/bulk. `role` never includes admin: granting admin stays a one-person, confirmed action. */
export class BulkUsersDto implements BulkUsersRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_BULK_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];

  @IsIn(BULK_USER_ACTIONS)
  action!: BulkUserAction;

  @ValidateIf((d: BulkUsersDto) => d.action === 'role')
  @IsIn(BULK_USER_ROLES)
  role?: BulkUsersRequest['role'];

  @ValidateIf((d: BulkUsersDto) => d.action !== 'role' || d.reason !== undefined)
  @IsString()
  @MinLength(ADMIN_BULK_REASON_MIN)
  @MaxLength(ADMIN_BULK_REASON_MAX)
  reason?: string;

  @ValidateIf((d: BulkUsersDto) => d.action === 'suspend')
  @IsInt()
  @IsIn(SUSPENSION_DURATIONS)
  durationHours?: number;

  @ValidateIf((d: BulkUsersDto) => d.action === 'lift')
  @IsIn(SANCTION_LEVELS)
  liftType?: BulkUsersRequest['liftType'];
}
