import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import {
  PROJECT_EXPORT_FORMATS,
  PROJECT_IMPORT_MAX_FILES,
  type CreateProjectExportRequest,
  type ImportProjectRequest,
  type ProjectExportFormat,
  type ProjectJobItem,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ProjectJobsService } from './project-jobs.service';
import { ProjectImportService } from './project-import.service';

export class CreateProjectExportDto implements CreateProjectExportRequest {
  @IsIn(PROJECT_EXPORT_FORMATS)
  format!: ProjectExportFormat;

  @IsOptional()
  @IsUUID()
  chapterId?: string;
}

class ImportFileDto {
  @IsUUID()
  mediaId!: string;

  @IsString()
  @MaxLength(255)
  filename!: string;
}

export class ImportProjectDto implements ImportProjectRequest {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PROJECT_IMPORT_MAX_FILES)
  @ValidateNested({ each: true })
  @Type(() => ImportFileDto)
  files!: ImportFileDto[];

  @IsUUID()
  idempotencyKey!: string;
}

/** CS-9 / 5F « Exporter » and CS-12 « Dupliquer »: queue a job, then poll it (members only; the job is the asker's). */
@Controller()
@UseGuards(SessionGuard)
export class ProjectJobsController {
  constructor(
    private readonly jobs: ProjectJobsService,
    private readonly imports: ProjectImportService,
  ) {}

  /** CS-12 « Importer »: a new manga project from uploaded planche images; answers the `import` job. */
  @Post('projects/import')
  importProject(@Req() req: AuthRequest, @Body() dto: ImportProjectDto): Promise<ProjectJobItem> {
    return this.imports.importProject(req.accountId, dto);
  }

  @Post('projects/:slug/exports')
  requestExport(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() dto: CreateProjectExportDto): Promise<ProjectJobItem> {
    return this.jobs.requestExport(req.accountId, slug, dto);
  }

  /** CS-12 « Dupliquer » — leadership only; the copy is built by the worker like an export. */
  @Post('projects/:slug/duplicate')
  duplicate(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ProjectJobItem> {
    return this.jobs.requestDuplicate(req.accountId, slug);
  }

  @Get('project-jobs/:id')
  get(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string): Promise<ProjectJobItem> {
    return this.jobs.get(req.accountId, id);
  }
}
