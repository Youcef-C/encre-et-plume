import { BadRequestException } from '@nestjs/common';
import { GENRES, TREND_FORMATS, TRENDS_LIMIT, TRENDS_LIMIT_MAX, trendPeriod, type TrendFormat, type TrendPeriod } from '@encre-et-plume/shared';

/**
 * Task 36 fix 2: whose rules the counts follow. `publisher` (GET /editeur/trends, whoever calls it, an admin included: it
 * is the publisher view): non-18+, CS-11 « espace éditeurs » opt-outs out, live credits, the radar's gates for talents.
 * `admin` (the admin endpoints only, where RolesGuard has just re-read the live role): every public work (published, not
 * taken down), 18+ and opted-out ones included; deleted accounts still out. Never read from the query string.
 */
export type TrendsScope = 'publisher' | 'admin';

/** Task 36: what a trends query asks for, validated. `genres` are the fr labels `Work.genre` stores. */
export interface TrendsQuery {
  scope: TrendsScope;
  period: TrendPeriod;
  genreIds: string[];
  genres: string[];
  format: TrendFormat | null;
  /** Rows of each ranked list. */
  limit: number;
}

const KEYS = ['window', 'from', 'to', 'genre', 'format', 'limit'];
const GENRE_FR = new Map(GENRES.map((g) => [g.id, g.fr]));

/**
 * GET /editeur/trends (and the admin exports): the period (`window` preset or `from`/`to`), the « Genre » filter (F-20
 * vocabulary ids, comma separated), the « Format » filter and the ranked lists' depth (`limit`, capped at 50). Query values
 * arrive as strings (no `transform` on the global pipe); anything else is a 400 with a French message.
 */
export function parseTrendsQuery(raw: Record<string, unknown>, now = new Date(), extraKeys: readonly string[] = []): TrendsQuery {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!KEYS.includes(k)) {
      if (extraKeys.includes(k)) continue;
      throw new BadRequestException(`Paramètre inconnu : ${k}.`);
    }
    if (typeof v !== 'string') throw new BadRequestException(`Paramètre invalide : ${k}.`);
    q[k] = v;
  }
  const period = trendPeriod({ window: q['window'], from: q['from'], to: q['to'] }, now);
  if (typeof period === 'string') throw new BadRequestException(period);
  const genreIds = [...new Set((q['genre'] ?? '').split(',').filter(Boolean))];
  const unknown = genreIds.find((id) => !GENRE_FR.has(id));
  if (unknown) throw new BadRequestException(`Genre inconnu : ${unknown}.`);
  const format = q['format'] || null;
  if (format !== null && !(TREND_FORMATS as readonly string[]).includes(format)) throw new BadRequestException('Format inconnu.');
  const limit = q['limit'] === undefined ? TRENDS_LIMIT : /^\d+$/.test(q['limit']) ? Number(q['limit']) : 0;
  if (limit < 1) throw new BadRequestException('Nombre de lignes invalide.');
  return { scope: 'publisher', period, genreIds, genres: genreIds.map((id) => GENRE_FR.get(id)!), format: format as TrendFormat | null, limit: Math.min(limit, TRENDS_LIMIT_MAX) };
}

/** The admin endpoints' scope, set by their controllers (only an admin gets past their RolesGuard). */
export const asAdmin = (q: TrendsQuery): TrendsQuery => ({ ...q, scope: 'admin' });

/** The cache key of a parsed query (scope, period, filters, rows), the same for any genre order. */
export const trendsKey = (q: TrendsQuery): string =>
  `${q.scope}:${q.period.from}:${q.period.to}:${[...q.genreIds].sort().join(',')}:${q.format ?? 'all'}:${q.limit}`;
