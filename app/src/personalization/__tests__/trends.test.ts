import { describe, expect, it } from 'vitest';
import { createProfile, mergeTrip } from '../baselineEngine';
import { linearFit, seriesOf, trendOf } from '../trends';

describe('driver profile trends', () => {
  it('least-squares line: exact on a straight line, flat on constant values', () => {
    expect(linearFit([10, 12, 14, 16])).toEqual({ slope: 2, intercept: 10 });
    expect(linearFit([5, 5, 5])!.slope).toBe(0);
    expect(linearFit([7])).toBeNull();
  });

  it('average and last always; the trend line only from 3 trips', () => {
    expect(trendOf([12, 14])).toMatchObject({ mean: 13, last: 14, slope: null });
    const t = trendOf([12, 14, 19])!;
    expect(t.slope).toBeCloseTo(3.5, 6);
    expect(trendOf([])).toBeNull();
  });

  it('every learned trip adds one point per metric (blink rate and trip centres)', () => {
    let p = createProfile('Patil', 'A', new Date('2026-12-01'));
    for (let d = 1; d <= 4; d++)
      p = mergeTrip(p, {
        eligible: true,
        samples: { blink_duration_ms: Array.from({ length: 40 }, () => 200 + 10 * d) },
        mountGravity: [0, 1, 0],
        now: new Date(Date.UTC(2026, 11, d)),
        blinksPerMin: 12 + d,
      });
    expect(seriesOf(p, 'blink_rate')).toEqual([13, 14, 15, 16]);
    expect(seriesOf(p, 'blink_duration_ms')).toEqual([210, 220, 230, 240]);
    expect(trendOf(seriesOf(p, 'blink_rate'))!.slope).toBeCloseTo(1, 6);
  });
});
