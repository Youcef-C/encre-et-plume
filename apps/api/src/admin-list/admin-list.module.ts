import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { AccountsModule } from '../accounts/accounts.module';
import { EditeurModule } from '../editeur/editeur.module';
import { PaymentsModule } from '../payments/payments.module';
import { ReportsModule } from '../reports/reports.module';
import { SupportModule } from '../support/support.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminOverviewController } from './admin-overview.controller';
import { AdminOverviewService } from './admin-overview.service';

@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), AccountsModule, EditeurModule, PaymentsModule, ReportsModule, SupportModule],
  controllers: [AdminOverviewController],
  providers: [AdminOverviewService, PrismaService, RedisService, SessionGuard, RolesGuard],
})
export class AdminListModule {}
