import { IsDateString, IsIn, IsOptional, IsString, IsUUID, IsUrl, Matches, MaxLength, ValidateIf } from 'class-validator';
import { ARTICLE_BODY_HTML_MAX, ARTICLE_REJECTION_MAX, ARTICLE_TITLE_MAX, NEWS_CATEGORIES, type ArticleWriteRequest, type NewsCategory } from '@encre-et-plume/shared';

const cover = { protocols: ['https'], require_protocol: true };

export class CreateArticleDto implements ArticleWriteRequest {
  @IsString() @Matches(/\S/, { message: 'Le titre est obligatoire.' }) @MaxLength(ARTICLE_TITLE_MAX) title!: string;
  @IsIn([...NEWS_CATEGORIES]) category!: NewsCategory;
  @IsString() @Matches(/\S/, { message: "Le corps de l'article est obligatoire." }) @MaxLength(ARTICLE_BODY_HTML_MAX) body!: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUrl(cover) @MaxLength(2048) coverImage?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() contestId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() scheduledAt?: string | null;
}

export class UpdateArticleDto implements Partial<ArticleWriteRequest> {
  @IsOptional() @IsString() @Matches(/\S/, { message: 'Le titre est obligatoire.' }) @MaxLength(ARTICLE_TITLE_MAX) title?: string;
  @IsOptional() @IsIn([...NEWS_CATEGORIES]) category?: NewsCategory;
  @IsOptional() @IsString() @Matches(/\S/, { message: "Le corps de l'article est obligatoire." }) @MaxLength(ARTICLE_BODY_HTML_MAX) body?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUrl(cover) @MaxLength(2048) coverImage?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() contestId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() scheduledAt?: string | null;
}

export class PublishArticleDto {
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() scheduledAt?: string | null;
}

export class RejectArticleDto {
  @IsString() @MaxLength(ARTICLE_REJECTION_MAX) reason!: string;
}

export class PreviewArticleDto {
  @IsString() @MaxLength(ARTICLE_BODY_HTML_MAX) body!: string;
}
