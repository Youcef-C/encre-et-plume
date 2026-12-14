import { Module } from '@nestjs/common';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { PrismaService } from '../prisma/prisma.service';

/** PUB-8 public news feed + article. */
@Module({ controllers: [NewsController], providers: [NewsService, PrismaService] })
export class NewsModule {}
