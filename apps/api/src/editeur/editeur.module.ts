import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { EditeurController } from './editeur.controller';
import { EditeurService } from './editeur.service';
import { TalentsService } from './talents.service';
import { EditorAccountsAdminController } from './editor-accounts-admin.controller';
import { EditorAccountsAdminService } from './editor-accounts-admin.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

/** PE-1 editor space access (verification request); AD-3 adds the admin queue that decides on them. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), NotificationsModule],
  controllers: [EditeurController, EditorAccountsAdminController],
  providers: [EditeurService, TalentsService, EditorAccountsAdminService, PrismaService, RedisService, SessionGuard, RolesGuard],
})
export class EditeurModule {}
