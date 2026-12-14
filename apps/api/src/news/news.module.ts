import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { ArticlesAdminController } from './articles-admin.controller';
import { ArticlesAdminService } from './articles-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

/** PUB-8 public news feed + article; AD-8 article authoring (staff and verified editors). */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } })],
  controllers: [NewsController, ArticlesAdminController],
  providers: [NewsService, ArticlesAdminService, PrismaService, RedisService, SessionGuard, RolesGuard],
})
export class NewsModule {}
