import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { REVIEW_TEXT_MAX, type CreateReviewRequest } from '@encre-et-plume/shared';

export class CreateReviewDto implements CreateReviewRequest {
  @IsInt()
  @Min(1)
  @Max(5)
  storyRating!: number;

  @IsInt()
  @Min(1)
  @Max(5)
  artRating!: number;

  // The written part is optional: ''. Trimmed in the service.
  @IsString()
  @MaxLength(REVIEW_TEXT_MAX)
  text!: string;
}

export class ListReviewsQueryDto {
  @IsOptional()
  @IsUUID()
  cursor?: string;
}
