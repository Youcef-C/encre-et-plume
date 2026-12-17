import { changeOf, sharesOf } from './trends.service';

describe('Task 34 trends helpers', () => {
  it('changeOf: the momentum rule, the base floored at TREND_MIN_READS, « Nouveau » only from nothing', () => {
    expect(changeOf(112, 100)).toEqual({ change: 12, isNew: false });
    expect(changeOf(80, 100)).toEqual({ change: -20, isNew: false });
    expect(changeOf(10, 1)).toEqual({ change: 90, isNew: false }); // 1 to 10 is not +900 %
    expect(changeOf(3, 0)).toEqual({ change: 30, isNew: true });
    expect(changeOf(0, 0)).toEqual({ change: 0, isNew: false }); // nothing either side is flat, not new
    expect(changeOf(0, 4)).toEqual({ change: -40, isNew: false });
  });

  it('sharesOf: whole percentages that always add to 100 (largest remainder), zeros when nothing', () => {
    expect(sharesOf([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharesOf([2, 1])).toEqual([67, 33]);
    expect(sharesOf([1, 0])).toEqual([100, 0]);
    expect(sharesOf([0, 0])).toEqual([0, 0]);
    expect(sharesOf([])).toEqual([]);
    const many = sharesOf([7, 13, 29, 3, 3, 3, 1, 1, 40]);
    expect(many.reduce((a, b) => a + b, 0)).toBe(100);
  });
});
