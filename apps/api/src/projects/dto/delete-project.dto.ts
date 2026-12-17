import { IsBoolean, IsOptional, IsString } from 'class-validator';
import type { DeleteProjectRequest } from '@encre-et-plume/shared';

/** CS-16 DELETE /projects/:slug body. SHAPE ONLY: a missing or wrong title, a missing acknowledgement, are the service's French 400s. */
export class DeleteProjectDto implements Partial<DeleteProjectRequest> {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsBoolean()
  acknowledge?: boolean;
}
