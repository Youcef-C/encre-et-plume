import { HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { CSV_EXPORT_MAX_ROWS } from '@encre-et-plume/shared';
import type { RedisService } from '../redis/redis.service';
import { clientOf, type ActionLogService } from '../action-log/action-log.service';
import type { AuthRequest } from '../auth/guards/session.guard';

type Cell = string | number | boolean | Date | null | undefined;

const EXPORT_LIMIT = 10;
const EXPORT_WINDOW_SECS = 600;
const CHUNK = 1000;

/** One CSV field (`;` separated, Excel-FR friendly). Text starting with a formula character is neutralised. */
export function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  // A number stays a number for Excel: French Excel wants the comma decimal (no formula guard).
  if (typeof v === 'number') return String(v).replace('.', ',');
  if (typeof v === 'boolean') return v ? 'Oui' : 'Non';
  if (v instanceof Date) {
    // Intl may emit "16/12/26 15:30" or "16/12/2026, 15:30" depending on ICU: normalise to dd/mm/yyyy HH:mm.
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'Europe/Paris',
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(v).map((x) => [x.type, x.value]),
    );
    return `${p['day']}/${p['month']}/${p['year']} ${p['hour']}:${p['minute']}`;
  }
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const line = (cells: Cell[]): string => cells.map(csvCell).join(';') + '\r\n';

export async function runAdminExport(
  deps: { redis: RedisService; actionLog: ActionLogService },
  req: AuthRequest,
  res: Response,
  x: {
    list: string;
    filename: string;
    filters: Record<string, unknown>;
    /** A row count, or (Task 36) the read that yields it, run only once the rate limit let the export through. */
    total: number | (() => Promise<number>);
    header: string[];
    fetchChunk: (skip: number, take: number) => Promise<Cell[][]>;
    maxRows?: number;
  },
): Promise<void> {
  const cap = x.maxRows ?? CSV_EXPORT_MAX_ROWS;
  // Same rule as AuthController.rateLimit: never honored in production.
  if (!(process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production')) {
    const key = `rl:admin-export:${req.realAccountId ?? req.accountId}`; // Task 25: the signed-in admin's budget in « Voir en tant que »
    let count: number;
    try {
      count = await deps.redis.incrOrThrow(key); // fail closed
    } catch {
      throw new HttpException('Service temporairement indisponible. Réessayez plus tard.', 429);
    }
    if (count === 1) await deps.redis.expire(key, EXPORT_WINDOW_SECS);
    if (count > EXPORT_LIMIT) throw new HttpException('Trop d’exports. Réessayez dans quelques minutes.', 429);
  }

  const total = typeof x.total === 'number' ? x.total : await x.total();
  const rows = Math.min(total, cap);
  await deps.actionLog.recordOrFail({
    actorId: req.accountId,
    action: 'admin_export',
    metadata: { list: x.list, filters: x.filters as never, rows },
    ...clientOf(req),
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${x.filename}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.write('﻿' + line(x.header));
  let written = 0;
  while (written < rows) {
    const take = Math.min(CHUNK, rows - written);
    const chunk = await x.fetchChunk(written, take);
    for (const r of chunk) res.write(line(r));
    written += chunk.length;
    if (chunk.length < take) break;
  }
  if (total > cap) res.write('Export limité à 100 000 lignes.\r\n');
  res.end();
}
