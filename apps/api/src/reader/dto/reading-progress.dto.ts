import { IsIn, IsInt, IsNotEmpty, IsString, Min } from 'class-validator';
import { READING_DIRECTIONS, type ReadingDirection } from '@encre-et-plume/shared';

/** PUT /me/reading-progress body — DR-4. */
export class ReadingProgressDto {
  @IsString()
  @IsNotEmpty()
  workSlug!: string;

  @IsInt()
  @Min(1)
  chapterNumber!: number;

  @IsInt()
  @Min(1)
  page!: number;
}

/** PUT /me/reading-progress/:workSlug/direction body — DR-4. */
export class ReadingDirectionDto {
  @IsIn(READING_DIRECTIONS)
  direction!: ReadingDirection;
}
