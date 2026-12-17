import { ArrayMaxSize, IsArray, IsString } from 'class-validator';
import { EDITORIAL_LINE_MAX, type SetEditorialLineRequest } from '@encre-et-plume/shared';

const NOT_A_LIST = 'La ligne éditoriale est une liste de genres et étiquettes.';

/** Task 33: the complete new editorial line. The service checks each value against the F-20 vocabulary. */
export class SetEditorialLineDto implements SetEditorialLineRequest {
  @IsArray({ message: NOT_A_LIST })
  @ArrayMaxSize(EDITORIAL_LINE_MAX, { message: `${EDITORIAL_LINE_MAX} genres ou étiquettes au maximum.` })
  @IsString({ each: true, message: NOT_A_LIST })
  tags!: string[];
}
