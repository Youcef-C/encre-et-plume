'use client';

// Task 36: the statistics pages' chart kit (Tendances and the admin « Statistiques »), plain SVG on the tokens, no chart
// library. A vertical bar chart (a daily series, an optional dashed outline for the previous period) with a y-axis of
// « nice » numbers, gridlines and a few dates; a horizontal bar list (shares). Hover and keyboard focus turn a bar red and
// show a tooltip anchored by the shared useAnchoredPopover (fixed, top layer, clamped, gone on scroll). Every chart keeps a
// visually hidden data table, the text alternative.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { TrendPeriod } from '@encre-et-plume/shared';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import '../espace-editeur/espace-editeur.css'; // `.ed-row`, the bar list's row
import './stats.css';

const nf = new Intl.NumberFormat('fr-FR');
const nfCompact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (n: number) => nf.format(n);
/** A UTC day as read: « 12 déc. », with the year (« 3 janv. 2026 ») when the period crosses one. */
export const dayLabel = (day: string, year = false) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
/** The period spans two calendar years (every 12-month period does): its dates need the year. */
export const crossesYear = (p: TrendPeriod) => p.from.slice(0, 4) !== p.to.slice(0, 4);
const EMPTY = 'Pas encore assez de données sur cette période.';

/** An axis number: plain up to 9 999, compact from 10 000 (« 12 k », « 12,5 k »). */
export const axisNumber = (n: number) => (n >= 10_000 ? nfCompact.format(n) : nf.format(n));

/** 0 up to a round top above `max`, in steps of 1, 2, 2.5 or 5 times a power of ten (whole numbers only): about five
 *  intervals, so 214 gives 0, 50 … 250. */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0];
  const raw = max / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw && Number.isInteger(s)) ?? 10 * mag);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

/** The bars that get a date under the axis: the first, the last and evenly spaced ones, never two neighbours (five dates
 *  of about 40 px fit a 375 px screen; under 9 bars, three; the caller asks three for dates with a year). */
export function xTickIndexes(n: number, max = 5): number[] {
  const k = n <= max ? n : n < 9 ? 3 : max;
  if (k === n) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1)));
}

const TIP_W = 190;
const tipStyle = (pos: { top: number; left: number }) => ({
  ...anchoredPanelStyle(pos, TIP_W),
  padding: '7px 10px',
  fontSize: 12,
  lineHeight: 1.4,
  color: 'var(--ink)',
  pointerEvents: 'none' as const,
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 2,
});

/** The tooltip state of one chart: the hovered or focused item, the viewport point the tooltip sits above, and where the
 *  item ends (a tooltip with no room above goes under that, never over the bar it describes). */
function useTip() {
  const [active, setActive] = useState<number | null>(null);
  const [point, setPoint] = useState<{ x: number; y: number; bottom: number } | null>(null);
  const pop = useAnchoredPopover(active !== null, () => setActive(null), { width: TIP_W, placement: 'above', point });
  return {
    active,
    pop,
    show: (i: number, x: number, y: number, bottom: number) => {
      setPoint({ x, y, bottom });
      setActive(i);
    },
    hide: () => setActive(null),
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface VBar {
  key: string;
  /** The date as read (« 12 déc. »). */
  label: string;
  value: number;
  /** The same day one period earlier (drawn as a dashed outline). */
  previous?: number;
}

const PAD = 8; // room for the top tick's label
const X_AXIS = 22;
const AXIS_W = 44;

/** A vertical bar per day, the previous period outlined behind it. The plot is fluid: x in percent, y in pixels. */
export function VBarChart({
  bars,
  unit,
  previousLabel,
  summary,
  caption,
  headers,
  height = 160,
}: {
  bars: VBar[];
  /** The value with its unit (« 214 lectures »). */
  unit: (n: number) => string;
  /** Names the previous-period figure (« période précédente ») in the bar's name, the tooltip and the legend. */
  previousLabel?: string;
  /** The chart's text summary (its group label). */
  summary: string;
  /** The hidden table's caption and column heads. */
  caption: string;
  headers: string[];
  height?: number;
}) {
  const H = height;
  const n = bars.length;
  const ticks = niceTicks(Math.max(0, ...bars.flatMap((b) => [b.value, b.previous ?? 0])));
  const top = ticks[ticks.length - 1] || 1;
  const hOf = (v: number) => (v ? Math.max(2, (v / top) * H) : 0);
  const yOf = (v: number) => PAD + H - (v / top) * H;
  const slot = 100 / n;
  const pct = (v: number) => `${v.toFixed(4)}%`;
  const tip = useTip();
  // The roving tab stop, remembered for these bars only: a new period puts it back on its most recent day.
  const id = `${bars[0]?.key}:${n}`;
  const [stop, setStop] = useState({ id, i: n - 1 });
  const tab = stop.id === id ? stop.i : n - 1;
  const hits = useRef<(SVGRectElement | null)[]>([]);
  const withPrev = bars.some((b) => b.previous !== undefined);
  const name = (b: VBar) => `${b.label} : ${unit(b.value)}${b.previous !== undefined && previousLabel ? `, ${previousLabel} : ${fmt(b.previous)}` : ''}`;
  const show = (i: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const b = bars[i]!;
    tip.show(i, r.left + r.width / 2, r.top + PAD + H - hOf(Math.max(b.value, b.previous ?? 0)), r.top + PAD + H);
  };
  const move = (e: KeyboardEvent, i: number) => {
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key];
    if (next === undefined || next < 0 || next >= n) return;
    e.preventDefault();
    hits.current[next]?.focus();
  };
  const xTicks = xTickIndexes(n, bars.some((b) => b.label.length > 8) ? 3 : 5);
  const a = tip.active === null ? null : bars[tip.active];
  // A table ignores `width: 1px` (it is never narrower than its content), so the hidden one sits in a hidden block that
  // clips it: a bare `table.sr-only` kept its full width and widened the page on a phone.
  const table = (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bars.map((b) => (
            <tr key={b.key}>
              <th scope="row">{b.label}</th>
              <td>{fmt(b.value)}</td>
              {withPrev && <td>{b.previous === undefined ? '' : fmt(b.previous)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  // Nothing to draw: say so rather than a bare axis reading « 0 »; the summary and the table stay for screen readers.
  if (bars.every((b) => !b.value && !b.previous)) {
    return (
      <div>
        <p className="st-none">{EMPTY}</p>
        <p className="sr-only">{summary}</p>
        {table}
      </div>
    );
  }

  return (
    <div className="st-vchart">
      <div className="st-vplot" role="group" aria-label={summary}>
        <svg className="st-yaxis" width={AXIS_W} height={PAD + H + X_AXIS} aria-hidden="true">
          {ticks.map((t) => (
            <text key={t} x={AXIS_W - 8} y={yOf(t)} textAnchor="end" dominantBaseline="middle">
              {axisNumber(t)}
            </text>
          ))}
        </svg>
        <svg className="st-plot" width="100%" height={PAD + H + X_AXIS}>
          <g aria-hidden="true">
            {ticks.map((t) => (
              <line key={t} className="st-grid" x1="0" x2="100%" y1={yOf(t)} y2={yOf(t)} />
            ))}
          </g>
          {bars.map((b, i) => (
            <g key={b.key} onMouseEnter={(e) => show(i, e.currentTarget.lastElementChild!)} onMouseLeave={tip.hide}>
              {!!b.previous && <rect className="st-prev" x={pct(i * slot + slot * 0.05)} width={pct(slot * 0.9)} y={PAD + H - hOf(b.previous)} height={hOf(b.previous)} />}
              <rect className="st-val" x={pct(i * slot + slot * 0.2)} width={pct(slot * 0.6)} y={PAD + H - hOf(b.value)} height={hOf(b.value)} fill={tip.active === i ? 'var(--red)' : 'var(--ink)'} />
              <rect
                ref={(el) => {
                  hits.current[i] = el;
                }}
                className="st-hit"
                role="img"
                aria-label={name(b)}
                tabIndex={i === Math.min(tab, n - 1) ? 0 : -1}
                x={pct(i * slot)}
                width={pct(slot)}
                y={0}
                height={PAD + H}
                fill="transparent"
                onFocus={(e) => {
                  setStop({ id, i });
                  show(i, e.currentTarget);
                }}
                onBlur={tip.hide}
                onKeyDown={(e) => move(e, i)}
              />
            </g>
          ))}
          <g className="st-xaxis" aria-hidden="true">
            {xTicks.map((i, k) => {
              const [x, anchor] = k === 0 ? [i * slot, 'start' as const] : k === xTicks.length - 1 ? [(i + 1) * slot, 'end' as const] : [(i + 0.5) * slot, 'middle' as const];
              return (
                <text key={i} x={pct(x)} y={PAD + H + 16} textAnchor={anchor}>
                  {bars[i]!.label}
                </text>
              );
            })}
          </g>
        </svg>
      </div>
      {withPrev && previousLabel && (
        <div className="st-legend" aria-hidden="true">
          <span>
            <span className="st-swatch" style={{ background: 'var(--ink)' }} />
            Cette période
          </span>
          <span>
            <span className="st-swatch st-swatch-prev" />
            {cap(previousLabel)}
          </span>
        </div>
      )}
      {a && (
        <div ref={tip.pop.panelRef} role="tooltip" style={tipStyle(tip.pop.pos)}>
          <b>{a.label}</b>
          <span>{unit(a.value)}</span>
          {a.previous !== undefined && previousLabel && <span style={{ color: 'var(--muted2)' }}>{`${cap(previousLabel)} : ${fmt(a.previous)}`}</span>}
        </div>
      )}
      {table}
    </div>
  );
}

export interface HBar {
  key: string;
  name: string;
  /** Bar length, 0 to 100. */
  width: number;
  /** The figures shown at the end of the row. */
  text: ReactNode;
  /** The same figures as words, for the row's name and the tooltip (« 60 %, 900 lectures »). */
  tip: string;
}

/** One row per item: its name, a bar, its figures. Rows are focusable; hover or focus turns the bar red with a tooltip. */
export function HBarList({ rows, caption, headers }: { rows: HBar[]; caption: string; headers: [string, string] }) {
  const tip = useTip();
  const show = (i: number, li: HTMLElement) => {
    const track = li.querySelector('svg')!.getBoundingClientRect();
    const row = li.getBoundingClientRect();
    tip.show(i, track.left + Math.max(8, (track.width * rows[i]!.width) / 100), row.top, row.bottom);
  };
  const a = tip.active === null ? null : rows[tip.active];
  const table = (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{headers[0]}</th>
            <th scope="col">{headers[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.name}</th>
              <td>{r.tip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  if (rows.every((r) => !r.width)) {
    return (
      <>
        <p className="st-none">{EMPTY}</p>
        {table}
      </>
    );
  }
  return (
    <>
      <ul className="st-hlist">
        {rows.map((r, i) => (
          <li
            key={r.key}
            className="ed-row st-hrow"
            tabIndex={0}
            aria-label={`${r.name} : ${r.tip}`}
            onMouseEnter={(e) => show(i, e.currentTarget)}
            onMouseLeave={tip.hide}
            onFocus={(e) => show(i, e.currentTarget)}
            onBlur={tip.hide}
          >
            <span className="st-hname">{r.name}</span>
            <svg className="st-htrack" width="100%" height="8" aria-hidden="true">
              <rect width="100%" height="8" className="st-hbg" />
              <rect className="st-hfill" width={`${r.width}%`} height="8" fill={tip.active === i ? 'var(--red)' : 'var(--ink)'} />
            </svg>
            <span className="st-hval">{r.text}</span>
          </li>
        ))}
      </ul>
      {a && (
        <div ref={tip.pop.panelRef} role="tooltip" style={tipStyle(tip.pop.pos)}>
          <b>{a.name}</b>
          <span>{a.tip}</span>
        </div>
      )}
      {table}
    </>
  );
}
