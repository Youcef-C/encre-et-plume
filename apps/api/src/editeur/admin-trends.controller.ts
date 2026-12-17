import { BadRequestException, Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CSV_EXPORT_MAX_ROWS, TREND_EXPORT_LISTS, type TrendExportList, type TrendsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { runAdminExport } from '../admin-list/csv-export';
import { TrendsService } from './trends.service';
import { asAdmin, parseTrendsQuery, type TrendsQuery } from './trends-query';

type Cell = string | number | boolean | null;
const dayCell = (iso: string) => iso.split('-').reverse().join('/'); // a UTC day, not an instant: never shifted to Paris time
const ROLE: Record<string, string> = { dessinateur: 'Dessin', scenariste: 'Scénario' };

/** Each export: its file name, French header and rows, read by the same TrendsService method as the page. */
const EXPORTS: Record<TrendExportList, { filename: string; header: string[]; rows: (s: TrendsService, q: TrendsQuery, viewer: string) => Promise<Cell[][]> }> = {
  daily: {
    filename: 'tendances-lectures-par-jour',
    header: ['Jour', 'Lectures', 'Lectures sur la période précédente'],
    rows: async (s, q) => (await s.daily(q)).map((d) => [dayCell(d.day), d.reads, d.previous]),
  },
  genres: {
    filename: 'tendances-genres-en-hausse',
    header: ['Genre', 'Lectures', 'Évolution (%)', 'Nouveau'],
    rows: async (s, q) => (await s.lists(q)).risingGenres.map((g) => [g.genre, g.reads, g.isNew ? null : g.momentum, g.isNew]),
  },
  titles: {
    filename: 'tendances-titres-en-acceleration',
    header: ['Titre', 'Genre', 'Lectures', 'Accélération (%)', 'Nouveau'],
    rows: async (s, q) => (await s.lists(q)).acceleratingTitles.map((t) => [t.title, t.genre, t.reads, t.isNew ? null : t.acceleration, t.isNew]),
  },
  talents: {
    filename: 'tendances-nouveaux-talents',
    header: ['Artiste', 'Profil', 'Rôle', 'Ville', 'Nouveaux abonnements'],
    rows: async (s, q, viewer) => (await s.newTalents(q, viewer)).map((t) => [t.name, `/${t.slug}`, ROLE[t.role] ?? t.role, t.city, t.followersGained]),
  },
  rated: {
    filename: 'tendances-mieux-notees',
    header: ['Œuvre', 'Genre', 'Note moyenne', 'Avis'],
    rows: async (s, q) => (await s.topRated(q)).map((w) => [w.title, w.genre, Math.round(w.average * 10) / 10, w.reviews]),
  },
  regions: {
    filename: 'tendances-regions',
    header: ['Région', 'Artistes'],
    rows: async (s, q) => (await s.regions(q)).map((r) => [r.region, r.creators]),
  },
};

/**
 * Task 36: the admin « Statistiques » page's Tendances part (GET /admin/stats/trends) and its CSV exports. Admin only, like
 * GET /admin/stats: RolesGuard re-reads the live role, so only an admin reaches these handlers, and they always count in
 * the `admin` scope (fix 2: every public work, 18+ and opted-out ones included), never a scope from the query. Same query
 * as the page (period, filters); the exports go through the shared helper (BOM, `;`, formula guard, rate limit,
 * `admin_export` logged first), a ranked list with its whole ranking, not the rows on screen.
 *
 * ponytail: one statement read whole into memory (CSV_EXPORT_MAX_ROWS + 1 rows at most, the extra row trips the helper's
 * « Export limité » line); page it with a keyset when a list ever gets that long.
 */
@Controller('admin/stats/trends')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminTrendsController {
  constructor(
    private readonly trends: TrendsService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  trendsDashboard(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<TrendsResponse> {
    return this.trends.trends(asAdmin(parseTrendsQuery(raw)), req.accountId);
  }

  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const list = raw['list'];
    if (typeof list !== 'string' || !(TREND_EXPORT_LISTS as readonly string[]).includes(list)) throw new BadRequestException('Liste inconnue.');
    const x = EXPORTS[list as TrendExportList];
    const q = { ...asAdmin(parseTrendsQuery(raw, new Date(), ['list'])), limit: CSV_EXPORT_MAX_ROWS + 1 };
    let rows: Cell[][] = [];
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: `trends_${list}`,
      filename: x.filename,
      filters: { from: q.period.from, to: q.period.to, ...(q.genreIds.length ? { genre: q.genreIds } : {}), ...(q.format ? { format: q.format } : {}) },
      // Read only once the rate limit let the export through.
      total: async () => (rows = await x.rows(this.trends, q, req.accountId)).length,
      header: x.header,
      fetchChunk: async (skip, take) => rows.slice(skip, skip + take),
    });
  }
}
