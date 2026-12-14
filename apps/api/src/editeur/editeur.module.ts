import { Module } from '@nestjs/common';
import { EditeurController } from './editeur.controller';
import { EditeurService } from './editeur.service';
import { PrismaService } from '../prisma/prisma.service';

/** PE-1 editor space access: verification request. */
@Module({ controllers: [EditeurController], providers: [EditeurService, PrismaService] })
export class EditeurModule {}
