import { IsIn, IsNumberString, Matches, IsOptional, IsString } from 'class-validator';
import { USER_ROLES, type UserRole } from '@encre-et-plume/shared';

// The global ValidationPipe does not transform, so `page` arrives as a string.
export class ListUsersQueryDto {
  @IsOptional()
  @IsIn(USER_ROLES)
  role?: UserRole;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsNumberString()
  @Matches(/^\d{1,6}$/) // bounded: a huge value would overflow Prisma's skip
  page?: string;
}
