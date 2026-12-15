import { describe, it, expect } from 'vitest';
import { layoutScale, paginateBlocks, type BlockMetrics, type PageGeometry } from '../components/editor/richtext/pagination';

// Geometry with round numbers so the arithmetic is easy to eyeball.
//   pageH 1000, gap 20 → slot 1020 ; padY 50 → usable content 900, page-k content region
//   [k*1020+50 , k*1020+950].
const geo: PageGeometry = { pageH: 1000, gap: 20, padY: 50 };

describe('paginateBlocks', () => {
  it('leaves short content on a single page (no spacers)', () => {
    const blocks: BlockMetrics[] = [
      { pos: 1, top: 50, height: 100 },
      { pos: 5, top: 150, height: 100 },
    ];
    expect(paginateBlocks(blocks, geo)).toEqual({ spacers: [], pageCount: 1 });
  });

  it('pushes an overflowing block to the top of the next page with the right spacer height', () => {
    const blocks: BlockMetrics[] = [
      { pos: 1, top: 50, height: 800 }, // fits page 0 (bottom 850 ≤ 950)
      { pos: 11, top: 850, height: 200 }, // would end at 1050 > 950 → new page
    ];
    const res = paginateBlocks(blocks, geo);
    // page-1 content top = 1*1020 + 50 = 1070 ; block naturally at 850 → spacer 220
    expect(res.spacers).toEqual([{ pos: 11, height: 220 }]);
    expect(res.pageCount).toBe(2);
  });

  it('never pushes the first block even when it alone overflows a page (documented limit)', () => {
    const blocks: BlockMetrics[] = [
      { pos: 1, top: 50, height: 100 },
      { pos: 5, top: 150, height: 1000 }, // taller than one usable page (900) → cannot help by paging
    ];
    const res = paginateBlocks(blocks, geo);
    expect(res.spacers).toEqual([]);
    // content bottom 1150 spills past one slot (1020) → draw enough frames to cover it
    expect(res.pageCount).toBe(2);
  });

  it('accumulates multiple breaks across several pages', () => {
    const blocks: BlockMetrics[] = [
      { pos: 1, top: 50, height: 500 },
      { pos: 11, top: 550, height: 500 },
      { pos: 21, top: 1050, height: 500 },
      { pos: 31, top: 1550, height: 500 },
    ];
    const res = paginateBlocks(blocks, geo);
    expect(res.spacers).toEqual([
      { pos: 11, height: 520 },
      { pos: 21, height: 520 },
      { pos: 31, height: 520 },
    ]);
    expect(res.pageCount).toBe(4);
  });

  it('handles an empty block list', () => {
    expect(paginateBlocks([], geo)).toEqual({ spacers: [], pageCount: 1 });
  });

  // Every line counts — including blank ones: a blank line that overflows the page boundary is pushed
  // onto a new page just like real content (so pressing Enter at the bottom of a filled page adds a
  // page). No special-casing of blank lines.
  it('pushes ANY overflowing block (blank or not) onto a new page', () => {
    const blocks: BlockMetrics[] = [
      { pos: 1, top: 50, height: 850 }, // fills page 0 (ends 900 ≤ 950)
      { pos: 11, top: 900, height: 100 }, // next line would end 1000 > 950 → new page
    ];
    const res = paginateBlocks(blocks, geo);
    expect(res.spacers).toEqual([{ pos: 11, height: 170 }]); // page-1 top 1070 − 900
    expect(res.pageCount).toBe(2);
  });
});

describe('layoutScale (CSS zoom awareness)', () => {
  it('is exactly 1 with zoom off, even for fractional widths', () => {
    expect(layoutScale(351.5, 351.5)).toBe(1);
    expect(layoutScale(460, 460)).toBe(1);
  });
  it('is rect ÷ layout when zoomed', () => {
    expect(layoutScale(690, 460)).toBe(1.5);
    expect(layoutScale(230, 460)).toBe(0.5);
  });
  it('falls back to 1 when nothing is laid out', () => {
    expect(layoutScale(0, 460)).toBe(1);
    expect(layoutScale(460, 0)).toBe(1);
    expect(layoutScale(Number.NaN, 460)).toBe(1);
  });
});
