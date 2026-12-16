import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { ADMIN_BULK_MAX, ADMIN_LIST_SIZES, type AdminBulkResult, type AdminListSize, type SortDir } from '@encre-et-plume/shared';

export interface AdminListSpec<S extends string, F extends string> {
  sorts: readonly S[];
  defaultSort: S;
  defaultDir: SortDir;
  filters: readonly F[];
}

export interface AdminListQuery<S extends string, F extends string> {
  q?: string;
  sort: S;
  dir: SortDir;
  page: number;
  size: AdminListSize;
  filters: Partial<Record<F, string[]>>;
  ids?: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESERVED = ['q', 'sort', 'dir', 'page', 'size', 'ids'];

const bad = (m: string): never => {
  throw new BadRequestException(m);
};
const str = (v: unknown, k: string): string => (typeof v === 'string' ? v : bad(`Paramètre invalide : ${k}`));

export function parseAdminListQuery<S extends string, F extends string>(
  raw: Record<string, unknown>,
  spec: AdminListSpec<S, F>,
): AdminListQuery<S, F> {
  for (const k of Object.keys(raw)) {
    if (!RESERVED.includes(k) && !(spec.filters as readonly string[]).includes(k)) bad(`Paramètre inconnu : ${k}`);
  }
  const out: AdminListQuery<S, F> = { sort: spec.defaultSort, dir: spec.defaultDir, page: 1, size: 25, filters: {} };
  if (raw['q'] !== undefined) {
    const q = str(raw['q'], 'q').trim();
    if (q.length > 100) bad('Recherche trop longue (100 caractères maximum).');
    if (q) out.q = q;
  }
  if (raw['sort'] !== undefined) {
    const s = str(raw['sort'], 'sort');
    if (!(spec.sorts as readonly string[]).includes(s)) bad('Tri invalide.');
    out.sort = s as S;
  }
  if (raw['dir'] !== undefined) {
    const d = str(raw['dir'], 'dir');
    if (d !== 'asc' && d !== 'desc') bad('Ordre invalide.');
    out.dir = d as SortDir;
  }
  if (raw['page'] !== undefined) {
    const p = str(raw['page'], 'page');
    if (!/^\d+$/.test(p) || +p < 1 || +p > 100_000) bad('Page invalide.');
    out.page = +p;
  }
  if (raw['size'] !== undefined) {
    const n = Number(str(raw['size'], 'size'));
    if (!(ADMIN_LIST_SIZES as readonly number[]).includes(n)) bad('Taille de page invalide.');
    out.size = n as AdminListSize;
  }
  if (raw['ids'] !== undefined) {
    const ids = str(raw['ids'], 'ids').split(',').filter(Boolean);
    if (ids.length > ADMIN_BULK_MAX || ids.some((i) => !UUID.test(i))) bad('Identifiants invalides.');
    out.ids = ids;
  }
  for (const f of spec.filters) {
    if (raw[f] === undefined) continue;
    const vals = str(raw[f], f).split(',').filter(Boolean);
    if (vals.length) out.filters[f] = vals;
  }
  return out;
}

export const pageArgs = (q: { page: number; size: number }): { skip: number; take: number } => ({
  skip: (q.page - 1) * q.size,
  take: q.size,
});

/** A multi-value filter checked against its allowed values (400 otherwise); undefined when absent. */
export function oneOf<T extends string>(vals: string[] | undefined, allowed: readonly T[], key: string): T[] | undefined {
  if (!vals) return undefined;
  if (vals.some((v) => !(allowed as readonly string[]).includes(v))) bad(`Filtre invalide : ${key}`);
  return vals as T[];
}

/** A yes/no filter (« yes » and « no » together cancel out). */
export function yesNo(vals: string[] | undefined, key: string): boolean | undefined {
  const v = oneOf(vals, ['yes', 'no'] as const, key);
  return !v || v.length !== 1 ? undefined : v[0] === 'yes';
}

const PARIS = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
/** The instant of a wall-clock time in Europe/Paris (DST-correct: the offset is re-read at the candidate). */
function parisInstant(y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number): Date {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(PARIS.formatToParts(new Date(t)).map((x) => [x.type, +x.value]));
    return Date.UTC(p['year']!, p['month']! - 1, p['day']!, p['hour']!, p['minute']!, p['second']!) - Math.floor(t / 1000) * 1000;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t);
}

/** `xFrom` / `xTo` (YYYY-MM-DD, Europe/Paris days) as a Prisma date range, the end day included. */
export function dateRange(f: Record<string, string[] | undefined>, key: string): { gte?: Date; lte?: Date } | undefined {
  const day = (k: string, end: boolean): Date | undefined => {
    const v = f[k]?.[0];
    if (v === undefined) return undefined;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    const [y, mo, d] = m ? [+m[1]!, +m[2]!, +m[3]!] : [0, 0, 0];
    const cal = new Date(Date.UTC(y, mo - 1, d));
    if (!m || cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d) bad(`Date invalide : ${k}`);
    return end ? parisInstant(y, mo, d, 23, 59, 59, 999) : parisInstant(y, mo, d, 0, 0, 0, 0);
  };
  const gte = day(`${key}From`, false);
  const lte = day(`${key}To`, true);
  return gte || lte ? { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) } : undefined;
}

const bulkLog = new Logger('AdminBulk');

/** Bulk = the existing per-item path in a loop; one failure never stops the others. */
export async function runBulk(ids: string[], one: (id: string) => Promise<unknown>): Promise<AdminBulkResult> {
  if (ids.length === 0 || ids.length > ADMIN_BULK_MAX || ids.some((i) => !UUID.test(i))) bad('Identifiants invalides.');
  const out: AdminBulkResult = { done: 0, failed: [] };
  for (const id of ids) {
    try {
      await one(id);
      out.done++;
    } catch (e) {
      // Expected refusals (409, 404, 400...) carry a French message; anything else is a bug, logged, never shown.
      if (e instanceof HttpException) out.failed.push({ id, reason: e.message });
      else {
        bulkLog.error(`bulk item ${id} failed`, e instanceof Error ? e.stack : String(e));
        out.failed.push({ id, reason: 'Erreur inattendue. Réessayez plus tard.' });
      }
    }
  }
  return out;
}

/** What the `admin_export` log line records of the query: search, filters and the size of a selection. */
export const exportFilters = (q: { q?: string; filters: object; ids?: string[] }): Record<string, unknown> => ({
  ...(q.q ? { q: q.q } : {}),
  ...q.filters,
  ...(q.ids ? { selection: q.ids.length } : {}),
});
