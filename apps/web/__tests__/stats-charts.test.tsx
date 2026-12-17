import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HBarList, VBarChart, axisNumber, crossesYear, dayLabel, niceTicks, xTickIndexes } from '../components/stats/charts';

const n = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' '); // fr-FR groups with a narrow no-break space
const plural = (v: number) => `${v.toLocaleString('fr-FR')} ${v > 1 ? 'lectures' : 'lecture'}`;
const bars = [
  { key: '2026-12-11', label: '11 déc.', value: 40, previous: 10 },
  { key: '2026-12-12', label: '12 déc.', value: 214, previous: 180 },
  { key: '2026-12-13', label: '13 déc.', value: 0, previous: 30 },
];
const chart = (over: Partial<Parameters<typeof VBarChart>[0]> = {}) => (
  <VBarChart
    bars={bars}
    unit={plural}
    previousLabel="période précédente"
    summary="254 lectures sur 3 jours"
    caption="Lectures par jour"
    headers={['Jour', 'Lectures', 'Période précédente']}
    {...over}
  />
);

describe('chart kit maths (Task 36)', () => {
  it('niceTicks: 0 included, about five round steps, the top above the max', () => {
    expect(niceTicks(214)).toEqual([0, 50, 100, 150, 200, 250]);
    expect(niceTicks(98)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(12_000)).toEqual([0, 2500, 5000, 7500, 10_000, 12_500]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]); // whole numbers only: counts never read 0,5
    expect(niceTicks(1)).toEqual([0, 1]);
    expect(niceTicks(0)).toEqual([0]);
  });

  it('axisNumber: fr-FR, compact from 10 000', () => {
    expect(n(axisNumber(9500))).toBe('9 500');
    expect(n(axisNumber(12_000))).toBe('12 k');
    expect(n(axisNumber(12_500))).toBe('12,5 k');
    expect(axisNumber(0)).toBe('0');
  });

  it('xTickIndexes: the first, the last and evenly spaced ones, never two neighbours', () => {
    expect(xTickIndexes(30)).toEqual([0, 7, 15, 22, 29]);
    expect(xTickIndexes(365)).toEqual([0, 91, 182, 273, 364]);
    expect(xTickIndexes(7)).toEqual([0, 3, 6]);
    expect(xTickIndexes(3)).toEqual([0, 1, 2]);
    expect(xTickIndexes(1)).toEqual([0]);
    expect(xTickIndexes(365, 3)).toEqual([0, 182, 364]); // dates with a year are wider: three of them
  });

  it('dayLabel: the year only when the period crosses one', () => {
    expect(dayLabel('2026-01-03')).toBe('3 janv.');
    expect(dayLabel('2026-01-03', true)).toBe('3 janv. 2026');
    expect(crossesYear({ from: '2025-12-17', to: '2026-12-16', days: 365, prevFrom: '2024-12-17', prevTo: '2025-12-16' })).toBe(true);
    expect(crossesYear({ from: '2026-11-17', to: '2026-12-16', days: 30, prevFrom: '2026-10-18', prevTo: '2026-11-16' })).toBe(false);
  });
});

describe('VBarChart', () => {
  it('one named, focusable bar per day; a y-axis of nice numbers with gridlines; dates under it; a hidden table', () => {
    const { container } = render(chart());
    const group = screen.getByRole('group', { name: '254 lectures sur 3 jours' });
    const named = within(group).getAllByRole('img');
    expect(named.map((b) => n(b.getAttribute('aria-label')))).toEqual([
      '11 déc. : 40 lectures, période précédente : 10',
      '12 déc. : 214 lectures, période précédente : 180',
      '13 déc. : 0 lecture, période précédente : 30',
    ]);
    // roving tabindex: one tab stop (the most recent day), every bar focusable
    expect(named.map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '0']);
    expect([...container.querySelectorAll('.st-yaxis text')].map((t) => t.textContent)).toEqual(['0', '50', '100', '150', '200', '250']);
    expect(container.querySelectorAll('.st-grid')).toHaveLength(6);
    expect([...container.querySelectorAll('.st-xaxis text')].map((t) => t.textContent)).toEqual(['11 déc.', '12 déc.', '13 déc.']);
    // E1 (/admin/statistiques overflowed at 375px): a table ignores `width: 1px`, so the visually hidden one sits in a
    // hidden BLOCK that clips it; a bare `table.sr-only` kept its full width and widened the page.
    expect(container.querySelector('table.sr-only')).toBeNull();
    const table = within(container.querySelector('.sr-only > table') as HTMLElement);
    expect(table.getByText('Lectures par jour').tagName).toBe('CAPTION');
    expect(table.getAllByRole('row').map((r) => n(r.textContent))).toEqual(['JourLecturesPériode précédente', '11 déc.4010', '12 déc.214180', '13 déc.030']);
  });

  it('hover turns the bar red and shows a tooltip with the date and the value; leaving hides it', async () => {
    const user = userEvent.setup();
    const { container } = render(chart());
    const bar = screen.getByRole('img', { name: /^12 déc\./ });
    await user.hover(bar);
    const vals = container.querySelectorAll('.st-val');
    expect(vals[1]).toHaveAttribute('fill', 'var(--red)');
    expect(vals[0]).toHaveAttribute('fill', 'var(--ink)');
    const tip = screen.getByRole('tooltip');
    expect(n(tip.textContent)).toBe('12 déc.214 lecturesPériode précédente : 180');
    expect(tip.style.position).toBe('fixed'); // the floating-layers rule: never absolute in the flow
    await user.unhover(bar);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(vals[1]).toHaveAttribute('fill', 'var(--ink)');
  });

  it('the tooltip is centred above the top of the bar, measured from the bar, and clamped into the viewport', async () => {
    const rect = { left: 300, width: 10, top: 100, height: 168, right: 310, bottom: 268, x: 300, y: 100, toJSON: () => ({}) };
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    render(chart());
    fireEvent.mouseEnter(screen.getByRole('img', { name: /^12 déc\./ }).parentElement!);
    const tip = screen.getByRole('tooltip');
    // the bar's top: 8 px of headroom + 160 - 214/250 of 160; the tooltip (0 px tall in jsdom) 6 px above it
    expect(parseFloat(tip.style.top)).toBeCloseTo(100 + 8 + 160 - (214 / 250) * 160 - 6, 5);
    expect(tip.style.left).toBe(`${305 - 190 / 2}px`);
    spy.mockReturnValue({ ...rect, left: -50, right: -40 } as DOMRect);
    fireEvent.mouseEnter(screen.getByRole('img', { name: /^11 déc\./ }).parentElement!);
    expect(screen.getByRole('tooltip').style.left).toBe('8px');
    spy.mockRestore();
  });

  it('with no room above, the tooltip goes under the bar, never over it', async () => {
    const rect = { left: 300, width: 10, top: 0, height: 168, right: 310, bottom: 168, x: 300, y: 0, toJSON: () => ({}) };
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    const tall = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    render(chart());
    fireEvent.mouseEnter(screen.getByRole('img', { name: /^12 déc\./ }).parentElement!);
    // the bar's top is ~31 px down: 60 px of tooltip do not fit above, so it hangs under the bar's base (8 + 160) + 6
    expect(parseFloat(screen.getByRole('tooltip').style.top)).toBe(8 + 160 + 6);
    spy.mockRestore();
    tall.mockRestore();
  });

  it('a new period puts the tab stop back on its most recent day', async () => {
    const user = userEvent.setup();
    const { rerender } = render(chart());
    await user.tab();
    await user.keyboard('{Home}');
    expect(screen.getByRole('img', { name: /^11 déc\./ })).toHaveAttribute('tabindex', '0');
    const more = [...bars, { key: '2026-12-14', label: '14 déc.', value: 5, previous: 1 }, { key: '2026-12-15', label: '15 déc.', value: 6, previous: 2 }];
    rerender(chart({ bars: more.map((b, i) => ({ ...b, key: `x${i}` })) }));
    expect(screen.getAllByRole('img').map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '-1', '0']);
  });

  it('nothing to draw (all zero): the empty line instead of a bare axis, the summary and the table kept', () => {
    const { container } = render(chart({ bars: bars.map((b) => ({ ...b, value: 0, previous: 0 })), summary: '0 lecture sur 3 jours' }));
    expect(screen.getByText('Pas encore assez de données sur cette période.')).toBeInTheDocument();
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(container.querySelector('.st-yaxis')).toBeNull();
    expect(screen.getByText('0 lecture sur 3 jours')).toHaveClass('sr-only');
    expect(within(container.querySelector('.sr-only > table') as HTMLElement).getAllByRole('row')).toHaveLength(4);
  });

  it('keyboard: Tab reaches the chart, arrows move bar to bar with the tooltip, Escape hides it', async () => {
    const user = userEvent.setup();
    const { container } = render(chart());
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('img', { name: /^13 déc\./ }));
    expect(n(screen.getByRole('tooltip').textContent)).toContain('13 déc.0 lecture');
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('img', { name: /^12 déc\./ }));
    expect(container.querySelectorAll('.st-val')[1]).toHaveAttribute('fill', 'var(--red)');
    expect(screen.getByRole('img', { name: /^12 déc\./ })).toHaveAttribute('tabindex', '0');
    await user.keyboard('{Home}');
    expect(n(screen.getByRole('tooltip').textContent)).toContain('11 déc.40 lectures');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('without a previous period: no outline, no legend, names without it', () => {
    const { container } = render(chart({ bars: bars.map(({ previous: _p, ...b }) => b), previousLabel: undefined, headers: ['Jour', 'Lectures'] }));
    expect(container.querySelectorAll('.st-prev')).toHaveLength(0);
    expect(screen.getByRole('img', { name: '12 déc. : 214 lectures' })).toBeInTheDocument();
    expect(container.querySelector('.st-legend')).toBeNull();
  });

  it('respects reduced motion and draws with tokens only (light and dark)', () => {
    const css = readFileSync(join(__dirname, '../components/stats/stats.css'), 'utf8');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*transition: none/);
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe('HBarList', () => {
  const rows = [
    { key: 'seinen', name: 'Seinen', value: 900, width: 60, text: '60 %', tip: '60 %, 900 lectures' },
    { key: 'autres', name: 'Autres', value: 600, width: 40, text: '40 %', tip: '40 %, 600 lectures' },
  ];

  it('rows are focusable with a name; hover or focus turns the bar red with a tooltip; a hidden table', async () => {
    const user = userEvent.setup();
    const { container } = render(<HBarList rows={rows} caption="Part des lectures par genre" headers={['Genre', 'Part']} />);
    const row = screen.getByRole('listitem', { name: 'Seinen : 60 %, 900 lectures' });
    expect(row).toHaveAttribute('tabindex', '0');
    await user.hover(row);
    expect(row.querySelector('.st-hfill')).toHaveAttribute('fill', 'var(--red)');
    expect(n(screen.getByRole('tooltip').textContent)).toBe('Seinen60 %, 900 lectures');
    await user.unhover(row);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(screen.getByRole('listitem', { name: /^Autres/ }));
    expect(n(screen.getByRole('tooltip').textContent)).toBe('Autres40 %, 600 lectures');
    expect(within(container.querySelector('.sr-only > table') as HTMLElement).getAllByRole('row')).toHaveLength(3);
  });

  it('all zero: the empty line and the table, no bars; the tooltip of a row never covers it', () => {
    const { container, unmount } = render(<HBarList rows={rows.map((r) => ({ ...r, width: 0 }))} caption="Formats" headers={['Format', 'Part']} />);
    expect(screen.getByText('Pas encore assez de données sur cette période.')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(container.querySelector('.sr-only > table')).not.toBeNull();
    unmount();
    const rect = { left: 0, width: 300, top: 0, height: 44, right: 300, bottom: 44, x: 0, y: 0, toJSON: () => ({}) };
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    const tall = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    render(<HBarList rows={rows} caption="Part" headers={['Genre', 'Part']} />);
    fireEvent.focus(screen.getByRole('listitem', { name: /^Seinen/ }));
    expect(parseFloat(screen.getByRole('tooltip').style.top)).toBe(44 + 6); // under the row, not over it
    spy.mockRestore();
    tall.mockRestore();
  });
});
