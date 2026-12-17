import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type {
  CatalogResponse,
  ContractDto,
  ContractsResponse,
  CreateContractResponse,
  EditorAccessDto,
  EditorialLineDto,
  EditorVerificationRequestDto,
  EditorVitrineResponse,
  TalentsResponse,
  TalentWorksResponse,
  TrendsResponse,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { EditeurService } from './editeur.service';
import { VerificationRequestDto } from './dto/verification-request.dto';
import { ShortlistAddDto, TalentsQueryDto } from './dto/talents-query.dto';
import { TalentsService } from './talents.service';
import { ContractsService } from './contracts.service';
import { TrendsService } from './trends.service';
import { ContestsService } from '../contests/contests.service';
import { parseTrendsQuery } from './trends-query';
import { CreateContractDto, UpdateContractStatusDto } from './dto/contracts.dto';
import { rightsAllowWhere } from '../projects/rights';
import { ScoutAddDto, SetVitrineDto } from './dto/vitrine.dto';
import { SetEditorialLineDto } from './dto/editorial-line.dto';

/** PE-1. The class default is verified editors only (RolesGuard: role editor AND verified, from the DB; an admin passes too),
 *  so a new route here is gated unless it opts out. Only the two routes an UNVERIFIED editor (or a member) must reach
 *  to ask for verification opt out, with an empty `@Roles()`; the service re-checks role from the DB. */
@Controller('editeur')
@UseGuards(SessionGuard, RolesGuard)
@Roles('editor')
export class EditeurController {
  constructor(
    private readonly service: EditeurService,
    private readonly talents: TalentsService,
    private readonly contracts: ContractsService,
    private readonly trends: TrendsService,
    private readonly contests: ContestsService,
  ) {}

  /** PE-1 / P22 « Votre vitrine »: the editor's own slots in the « Sélection éditeur » rail. Verified editors only. */
  @Get('vitrine')
  vitrine(@Req() req: AuthRequest): Promise<EditorVitrineResponse> {
    return this.service.vitrine(req.accountId);
  }

  @Put('vitrine')
  setVitrine(@Req() req: AuthRequest, @Body() dto: SetVitrineDto): Promise<EditorVitrineResponse> {
    return this.service.setVitrine(req.accountId, dto.workIds);
  }

  /** Task 24 « À repérer »: the publisher's own picks (paginated), the work page's toggle state, add and remove. Verified
   *  editors and admins (class default). */
  @Get('reperees')
  scoutedList(@Req() req: AuthRequest, @Query('page') page?: string): Promise<CatalogResponse> {
    return this.service.scouted(req.accountId, page);
  }

  @Get('reperees/:workId')
  async scoutState(@Req() req: AuthRequest, @Param('workId', ParseUUIDPipe) workId: string): Promise<{ scouted: boolean }> {
    return { scouted: await this.service.isScouted(req.accountId, workId) };
  }

  @Post('reperees')
  async scout(@Req() req: AuthRequest, @Body() dto: ScoutAddDto): Promise<{ scouted: true }> {
    await this.service.scout(req.accountId, dto.workId);
    return { scouted: true };
  }

  @Delete('reperees/:workId')
  @HttpCode(204)
  async unscout(@Req() req: AuthRequest, @Param('workId', ParseUUIDPipe) workId: string): Promise<void> {
    await this.service.unscout(req.accountId, workId);
  }

  /** PE-5 / Task 34: rising genres, accelerating titles and the statistics around them (the viewer for the radar's block rule).
   *  Task 36: period (`window` preset or `from`/`to`), « Genre » / « Format » filters and `limit` (parseTrendsQuery).
   *  Fix 2: always the `publisher` scope, an admin calling it included: it is the publisher view (the admin page reads GET
   *  /admin/stats/trends, in the `admin` scope). Class default applies: verified editors only. */
  @Get('trends')
  trendsDashboard(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<TrendsResponse> {
    return this.trends.trends(parseTrendsQuery(raw), req.accountId);
  }

  @Get('access')
  @Roles() // session-only: an unverified editor or a member (Task 26) reads its own status
  access(@Req() req: AuthRequest): Promise<EditorAccessDto> {
    return this.service.access(req.accountId);
  }

  @Post('verification-request')
  @Roles() // session-only: an unverified editor or a member (Task 26) files the request
  request(@Req() req: AuthRequest, @Body() dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    return this.service.request(req.accountId, dto);
  }

  /** PE-2: the talent radar. Class default applies: verified editors only. */
  @Get('talents')
  talentRadar(
    @Req() req: AuthRequest,
    @Query() q: TalentsQueryDto,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<TalentsResponse> {
    return this.talents.list(req.accountId, q, page, pageSize);
  }

  /** Task 33: the viewer's own editorial line, read by the radar's « ligne éditoriale » score. Class default applies. */
  @Get('editorial-line')
  editorialLine(@Req() req: AuthRequest): Promise<EditorialLineDto> {
    return this.talents.editorialLine(req.accountId);
  }

  @Put('editorial-line')
  setEditorialLine(@Req() req: AuthRequest, @Body() dto: SetEditorialLineDto): Promise<EditorialLineDto> {
    return this.talents.setEditorialLine(req.accountId, dto.tags);
  }

  /** PE-3: the editor's private shortlist, same row shape and sorts as the radar. */
  @Get('shortlist')
  shortlist(
    @Req() req: AuthRequest,
    @Query() q: TalentsQueryDto,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<TalentsResponse> {
    return this.talents.list(req.accountId, q, page, pageSize, { shortlistOnly: true });
  }

  @Post('shortlist')
  async addShortlist(@Req() req: AuthRequest, @Body() dto: ShortlistAddDto): Promise<{ shortlisted: true }> {
    await this.talents.addToShortlist(req.accountId, dto.talentId);
    return { shortlisted: true };
  }

  @Delete('shortlist/:talentId')
  @HttpCode(204)
  async removeShortlist(@Req() req: AuthRequest, @Param('talentId', ParseUUIDPipe) talentId: string): Promise<void> {
    await this.talents.removeFromShortlist(req.accountId, talentId);
  }

  /** CS-11: the public works of a radar-eligible talent a proposal may bind (18+ dropped for a viewer who fails DR-10). */
  @Get('talents/:id/works')
  async talentWorks(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<TalentWorksResponse> {
    await this.talents.assertEligible(req.accountId, id);
    const { works } = await this.contests.submissionOptions(id, { accountId: req.accountId, identityDegraded: req.identityDegraded ?? false }, rightsAllowWhere('espace_editeurs'));
    return { items: works };
  }

  /** PE-4: propose a contract to a radar-eligible talent. Class default applies (verified editors only). */
  @Post('contracts')
  propose(@Req() req: AuthRequest, @Body() dto: CreateContractDto): Promise<CreateContractResponse> {
    return this.contracts.propose(req.accountId, dto);
  }

  /** PE-4: the editor's own proposals with their status and history. */
  @Get('contracts')
  contractsList(@Req() req: AuthRequest, @Query('page') page?: string): Promise<ContractsResponse> {
    return this.contracts.list('editor', req.accountId, page);
  }

  /** PE-4: the editor's moves (negotiation, or declined = withdraw). Signing is the talent's (403 here). */
  @Patch('contracts/:id')
  moveContract(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateContractStatusDto): Promise<ContractDto> {
    return this.contracts.transition(id, req.accountId, 'editor', dto.status);
  }
}
