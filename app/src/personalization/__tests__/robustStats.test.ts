import { describe, expect, it } from 'vitest';
import { mad, median, quantile, robustZ, thin } from '../robustStats';

describe('robust statistics', () => {
  it('empty input is unknown (null), never zero', () => {
    expect(median([])).toBeNull();
    expect(mad([])).toBeNull();
    expect(quantile([], 0.9)).toBeNull();
    expect(median([NaN, Infinity])).toBeNull();
  });
  it('singleton and constant arrays', () => {
    expect(median([5])).toBe(5);
    expect(mad([5])).toBe(0);
    expect(mad([2, 2, 2, 2])).toBe(0);
    expect(quantile([1, 2, 3, 4, 5], 0.1)).toBeCloseTo(1.4, 9);
  });
  it('median and MAD resist outliers', () => {
    const v = [10, 11, 9, 10, 12, 8, 10, 1000, -500];
    expect(median(v)).toBe(10);
    expect(mad(v)).toBe(1);
  });
  it('robust z uses an epsilon floor and clips', () => {
    expect(robustZ(12, 10, 1, 0.01, 4)).toBeCloseTo(2 / 1.4826, 6);
    // Constant baseline (MAD 0) does not explode: the epsilon floor applies, then the clip.
    expect(robustZ(10.005, 10, 0, 0.01, 4)).toBeCloseTo(0.5, 6);
    expect(robustZ(100, 10, 0, 0.01, 4)).toBe(4);
    expect(robustZ(-100, 10, 0, 0.01, 4)).toBe(-4);
  });
  it('thin keeps order and the cap', () => {
    expect(thin([1, 2, 3], 5)).toEqual([1, 2, 3]);
    const t = thin(
      Array.from({ length: 100 }, (_, i) => i),
      10,
    );
    expect(t).toHaveLength(10);
    expect([...t].sort((a, b) => a - b)).toEqual(t);
  });
});
