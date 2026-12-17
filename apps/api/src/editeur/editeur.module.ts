import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { EditeurController } from './editeur.controller';
import { EditeurService } from './editeur.service';
import { TalentsService } from './talents.service';
import { EditorAccountsAdminController } from './editor-accounts-admin.controller';
import { EditorAccountsAdminService } from './editor-accounts-admin.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { MessagingModule } from '../messaging/messaging.module';
import { TrendsService } from './trends.service';
import { ContractsService } from './contracts.service';
import { MyContractsController } from './my-contracts.controller';
import { ContestOrganizerController } from './contest-organizer.controller';
import { ContestOrganizerService } from './contest-organizer.service';
import { ContestJudgingController } from './contest-judging.controller';
import { ContestJudgingService } from './contest-judging.service';
import { ContestsService } from '../contests/contests.service';
import { AdminContestsController } from './admin-contests.controller';
import { BlocksModule } from '../blocks/blocks.module';
import { AgeGateService } from '../age-gate/age-gate.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { S3StorageService } from '../media/s3-storage.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MediaModule } from '../media/media.module';
import { PublisherHouseService } from './publisher-house.service';
import { PublisherHouseAdminController, PublisherHouseController } from './publisher-house.controller';
import { AdminTrendsController } from './admin-trends.controller';

/** PE-1 editor space access (verification request); AD-3 adds the admin queue that decides on them; PE-4 the
 *  contract proposals (MessagingModule: a proposal is also posted in the pair's MC-9 conversation); Task 35 « Ma maison »
 *  (MediaModule: the house logo is a `house_logo` upload); Task 36 the admin « Statistiques » CSV exports of the trends. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), NotificationsModule, MessagingModule, BlocksModule, MediaModule],
  controllers: [EditeurController, EditorAccountsAdminController, MyContractsController, ContestOrganizerController, ContestJudgingController, AdminContestsController, PublisherHouseController, PublisherHouseAdminController, AdminTrendsController],
  providers: [PublisherHouseService, EditeurService, TalentsService, TrendsService, ContractsService, ContestOrganizerService, ContestJudgingService, ContestsService, AgeGateService, EditorAccountsAdminService, PrismaService, RedisService, S3StorageService, SessionGuard, RolesGuard], // S3StorageService: the media CDN prefix for contest rich text
  exports: [EditorAccountsAdminService, ContestJudgingService],
})
export class EditeurModule {}
