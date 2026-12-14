import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { NewsArticle, NewsFeedResponse } from '@encre-et-plume/shared';
import { NewsService } from './news.service';

/** PUB-8: public, unauthenticated reads. Authoring is AD-8. */
@Controller('news')
export class NewsController {
  constructor(private readonly service: NewsService) {}

  @Get()
  list(
    @Query('category') category?: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<NewsFeedResponse> {
    return this.service.list({ category, cursor, limit: limit ? Math.trunc(Number(limit)) || undefined : undefined });
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<NewsArticle> {
    return this.service.get(id);
  }
}
