import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type {
  ArchiveProjectResponse,
  CreateProjectResponse,
  DeleteProjectResponse,
  MessageDto,
  MyProjectsResponse,
  ProjectChatPage,
  ProjectDeletionPreview,
  ProjectWorkspaceResponse,
  RelayJournalResponse,
  UpdateProjectInfoResponse,
  WorkspacePage,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { PrivateMessagesGuard } from '../auth/guards/view-as.guard';
import { ProjectsService } from './projects.service';
import { PagesService } from './pages.service';
import { ProjectChatService } from './project-chat.service';
import { ProjectDeletionService } from './project-deletion.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectInfoDto } from './dto/update-project-info.dto';
import { DeleteProjectDto } from './dto/delete-project.dto';
import { CreatePageDto } from './dto/page.dto';
import { SendProjectMessageDto } from './dto/send-project-message.dto';
import { parseMyProjectsQuery } from './parse-my-projects-query';

/**
 * CS-1 seam: authenticated GET /projects/mine feeds MC-3's invite project picker (no params →
 * legacy behavior). CS-12 extends the same route: `?scope=all&q=&status=&page=` yields the
 * "Mes projets" dashboard listing (projects + illustration collections). CS-1 adds POST /projects
 * (the "Nouveau projet" wizard). CS-2 adds the workspace read/write (`GET`/`PATCH /projects/:slug`)
 * and card creation (`POST /projects/:slug/pages`).
 */
@Controller('projects')
@UseGuards(SessionGuard)
export class ProjectsController {
  constructor(
    private readonly service: ProjectsService,
    private readonly pages: PagesService,
    private readonly chat: ProjectChatService,
    private readonly deletion: ProjectDeletionService,
  ) {}

  // NOTE: '/mine' is declared BEFORE ':slug' so the literal route wins over the param route.
  @Get('mine')
  mine(@Req() req: AuthRequest, @Query() query: Record<string, unknown>): Promise<MyProjectsResponse> {
    return this.service.getMine(req.accountId, parseMyProjectsQuery(query));
  }

  @Post()
  create(@Req() req: AuthRequest, @Body() dto: CreateProjectDto): Promise<CreateProjectResponse> {
    return this.service.create(req.accountId, dto);
  }

  @Get(':slug')
  workspace(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ProjectWorkspaceResponse> {
    return this.service.getWorkspace(req.accountId, slug);
  }

  @Patch(':slug')
  updateInfo(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Body() dto: UpdateProjectInfoDto,
  ): Promise<UpdateProjectInfoResponse> {
    return this.service.updateInfo(req.accountId, slug, dto);
  }

  // Studio 3A « Archiver » / « Restaurer » — leadership only (gate in the service).
  @Post(':slug/archive')
  archive(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ArchiveProjectResponse> {
    return this.service.setArchived(req.accountId, slug, true);
  }

  @Delete(':slug/archive')
  restore(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ArchiveProjectResponse> {
    return this.service.setArchived(req.accountId, slug, false);
  }

  // CS-16 « Supprimer le projet » — leader-only (gate in the service). No restore (owner, 2026-12-15).
  // The body carries the typed title and the readers acknowledgement: re-checked in the service. A bodiless DELETE
  // (Express 5 leaves req.body undefined, the pipe hands it back) is an empty confirmation, never a crash.
  @Delete(':slug')
  remove(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() body: DeleteProjectDto = {}): Promise<DeleteProjectResponse> {
    return this.deletion.remove(req.accountId, slug, { title: body.title as string, acknowledge: body.acknowledge });
  }

  // CS-16: what deleting now does (chapters taken offline, calls closed, people notified, purge date), leader-only.
  @Get(':slug/deletion')
  deletionPreview(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ProjectDeletionPreview> {
    return this.deletion.preview(req.accountId, slug);
  }

  @Post(':slug/pages')
  createPage(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Body() dto: CreatePageDto,
  ): Promise<WorkspacePage> {
    return this.pages.createPage(req.accountId, slug, dto);
  }

  // Studio 2C « Journal du relais » — members only, newest first, cursor-paginated (gate in the service).
  @Get(':slug/relay')
  relay(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Query('chapterId') chapterId?: string,
    @Query('cursor') cursor?: string,
  ): Promise<RelayJournalResponse> {
    return this.pages.listRelay(req.accountId, slug, { chapterId, cursor });
  }

  // CS-8 « Discussion » — the project's team thread. Member-only (the gate lives in the service);
  // the thread itself is MC-9's conversation reached through `Conversation.projectId`.
  @Get(':slug/messages')
  @UseGuards(PrivateMessagesGuard) // Task 25: never in « Voir en tant que » (AD-11)
  messages(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<ProjectChatPage> {
    const parsed = Number(limit);
    return this.chat.list(req.accountId, slug, {
      cursor,
      limit: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
    });
  }

  @Post(':slug/messages')
  sendMessage(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Body() dto: SendProjectMessageDto,
  ): Promise<MessageDto> {
    return this.chat.send(req.accountId, slug, dto);
  }
}
