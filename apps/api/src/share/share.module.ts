import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ShareController } from './share.controller';
import { ShareService } from './share.service';

@Module({ controllers: [ShareController], providers: [ShareService, PrismaService] })
export class ShareModule {}
