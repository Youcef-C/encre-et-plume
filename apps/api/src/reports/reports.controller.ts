import { Body, Controller, HttpCode, HttpException, Post, Req, UseGuards } from '@nestjs/common';
import type { CreateReportResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RedisService } from '../redis/redis.service';
import { ReportsService } from './reports.service';
import { CreateReportDto } from './dto/create-report.dto';

const RL_LIMIT = 20; // reports per account per hour
const RL_WINDOW_SECS = 3600;

/** PUB-6: authenticated members only; the reporter is always the session account. */
@Controller('reports')
@UseGuards(SessionGuard)
export class ReportsController {
  constructor(
    private readonly service: ReportsService,
    private readonly redis: RedisService,
  ) {}

  @Post()
  @HttpCode(201)
  async create(@Req() req: AuthRequest, @Body() dto: CreateReportDto): Promise<CreateReportResponse> {
    await this.rateLimit(`report:${req.accountId}`);
    return this.service.create(req.accountId, dto);
  }

  // Same shape as SupportController.rateLimit (fail-closed, e2e escape hatch never in prod).
  private async rateLimit(key: string): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(`rl:${key}`);
    } catch {
      throw new HttpException(
        { statusCode: 429, message: 'Service temporairement indisponible. Réessayez plus tard.', error: 'RATE_LIMIT_UNAVAILABLE' },
        429,
      );
    }
    if (count === 1) await this.redis.expire(`rl:${key}`, RL_WINDOW_SECS);
    if (count > RL_LIMIT) {
      throw new HttpException(
        { statusCode: 429, message: 'Trop de signalements envoyés. Réessayez plus tard.', error: 'RATE_LIMITED' },
        429,
      );
    }
  }
}
