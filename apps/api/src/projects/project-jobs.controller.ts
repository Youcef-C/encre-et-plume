import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PROJECT_EXPORT_FORMATS, type CreateProjectExportRequest, type ProjectExportFormat, type ProjectJobItem } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ProjectJobsService } from './project-jobs.service';

class CreateProjectExportDto implements CreateProjectExportRequest {
  @IsIn(PROJECT_EXPORT_FORMATS)
  format!: ProjectExportFormat;

  @IsOptional()
  @IsString()
  chapterId?: string;
}

/** CS-9 / 5F « Exporter »: queue an export, then poll it (members only; the job is the asker's). */
@Controller()
@UseGuards(SessionGuard)
export class ProjectJobsController {
  constructor(private readonly jobs: ProjectJobsService) {}

  @Post('projects/:slug/exports')
  requestExport(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() dto: CreateProjectExportDto): Promise<ProjectJobItem> {
    return this.jobs.requestExport(req.accountId, slug, dto);
  }

  @Get('project-jobs/:id')
  get(@Req() req: AuthRequest, @Param('id') id: string): Promise<ProjectJobItem> {
    return this.jobs.get(req.accountId, id);
  }
}
