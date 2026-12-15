import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { USER_ROLES, type UserRole } from '@encre-et-plume/shared';

export class UpdateRoleDto {
  @IsIn(USER_ROLES)
  role!: UserRole;

  // AD-1: optional note stored on the RoleChangeAudit row.
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
