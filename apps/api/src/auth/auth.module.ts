import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from './jwt-secret';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailVerificationService } from './email-verification.service';
import { PasswordResetService } from './password-reset.service';
import { EmailVerifiedGuard } from './guards/email-verified.guard';
import { SessionGuard } from './guards/session.guard';
import { ViewAsGuard } from './guards/view-as.guard';
import { ViewAsService } from './view-as.service';
import { ViewAsController } from './view-as.controller';
import { SlugService } from '../slug/slug.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailModule } from '../email/email.module';
import { LegalModule } from '../legal/legal.module';
import { AnalyticsModule } from '../analytics/analytics.module';

@Module({
  imports: [
    JwtModule.register({
      secret: getJwtSecret(),
      signOptions: { expiresIn: '7d' },
    }),
    EmailModule,
    LegalModule,
    AnalyticsModule, // F-23: exports AnalyticsService — signup emits its `signup` event through it
  ],
  controllers: [AuthController, ViewAsController],
  providers: [
    AuthService,
    EmailVerificationService,
    PasswordResetService,
    EmailVerifiedGuard,
    SessionGuard,
    ViewAsService,
    // Task 25: global, so the « Voir en tant que » mode refuses every write on every route, guarded or not.
    { provide: APP_GUARD, useClass: ViewAsGuard },
    SlugService,
    PrismaService,
    RedisService,
  ],
  exports: [AuthService, EmailVerifiedGuard, SessionGuard, JwtModule], // SecurityModule imports AuthModule; controllers cannot be exported
})
export class AuthModule {}
