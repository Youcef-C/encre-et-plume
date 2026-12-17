// DR-15: date maths of the release calendar, all in the viewer's local time zone.

const DAY = 86_400_000;

export const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const dayStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Monday of d's week. */
export const weekStart = (d: Date): Date => addDays(d, -((d.getDay() + 6) % 7));
export const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export type CalendarView = 'semaine' | 'mois';

/** The shown period: a week (Monday to Monday) or the month grid (whole weeks, at most 6, so within the API's 6-week cap). */
export function periodRange(view: CalendarView, anchor: Date): { start: Date; end: Date; days: number } {
  if (view === 'semaine') {
    const start = weekStart(anchor);
    return { start, end: addDays(start, 7), days: 7 };
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = weekStart(first);
  const monthDays = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil(((first.getDay() + 6) % 7 + monthDays) / 7);
  return { start, end: addDays(start, weeks * 7), days: weeks * 7 };
}

/** Previous / next period (`dir` -1 or 1). */
export function shiftAnchor(view: CalendarView, anchor: Date, dir: -1 | 1): Date {
  return view === 'semaine' ? addDays(anchor, 7 * dir) : new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1);
}

/** « dans N j » style countdown label for a release that has not happened yet. */
export const daysUntil = (releaseAt: string, now: Date = new Date()): number => Math.max(Math.ceil((new Date(releaseAt).getTime() - now.getTime()) / DAY), 0);

export interface ContestBand { id: string; title: string; startAt: string; endsAt: string; col: number; span: number; lane: number; fromPrev: boolean; toNext: boolean }

/** The contests that touch the 7 days from `weekStart`, as bands over the columns (1-based `col`, `span`) stacked in lanes when they overlap. */
export function weekBands(weekStart: Date, contests: { id: string; title: string; startAt: string; endsAt: string }[]): ContestBand[] {
  const idx = (iso: string) => Math.round((dayStart(new Date(iso)).getTime() - weekStart.getTime()) / DAY);
  const laneEnds: number[] = [];
  const out: ContestBand[] = [];
  for (const c of [...contests].sort((x, y) => x.startAt.localeCompare(y.startAt))) {
    const s = idx(c.startAt);
    const e = idx(c.endsAt);
    if (e < 0 || s > 6) continue;
    const a = Math.max(0, s);
    const b = Math.min(6, e);
    let lane = laneEnds.findIndex((end) => end < a);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = b;
    out.push({ ...c, col: a + 1, span: b - a + 1, lane, fromPrev: s < 0, toNext: e > 6 });
  }
  return out;
}
