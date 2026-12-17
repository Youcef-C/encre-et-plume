import { IsBoolean, IsOptional, IsString } from 'class-validator';
import type { DeleteProjectRequest } from '@encre-et-plume/shared';

/**
 * CS-16 DELETE /projects/:slug body. SHAPE ONLY, in French: a missing or wrong title and a missing acknowledgement are
 * the service's 400s, answered after its 404 (stranger) and 403 (not the leader). A bodiless DELETE arrives undefined.
 */
export class DeleteProjectDto implements Partial<DeleteProjectRequest> {
  @IsOptional()
  @IsString({ message: 'Le titre saisi est invalide.' })
  title?: string;

  @IsOptional()
  @IsBoolean({ message: 'La confirmation du lectorat est invalide.' })
  acknowledge?: boolean;
}
