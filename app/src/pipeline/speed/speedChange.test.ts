import { describe, expect, it } from 'vitest';
import { createSpeedChangeState, stepSpeedChange } from './speedChange';

let n = 0;
const id = () => `e${n++}`;
/** Feeds (t, kmh) readings; returns the event types. */
function run(readings: [number, number | null][]) {
  const s = createSpeedChangeState();
  return readings.flatMap(([t, v]) => stepSpeedChange(s, t, v, id)).map((e) => e.type);
}
/** A slider drag from `a` to `b` km/h over `ms`, sending a value every 50 ms, after 3 s at `a`. */
function drag(a: number, b: number, ms: number): [number, number][] {
  const out: [number, number][] = [];
  for (let t = 0; t <= 3000; t += 1000) out.push([t, a]);
  for (let t = 50; t <= ms; t += 50) out.push([3000 + t, Math.round(a + ((b - a) * t) / ms)]);
  for (let t = 1000; t <= 4000; t += 1000) out.push([3000 + ms + t, b]);
  return out;
}

describe('harsh braking / rapid acceleration from speed change (Patil, 12 Dec)', () => {
  it('a fast drag down is one harsh brake; a fast drag up is one rapid acceleration', () => {
    expect(run(drag(80, 0, 600))).toEqual(['harsh_brake']);
    expect(run(drag(0, 60, 600))).toEqual(['rapid_accel']);
  });

  it('GPS at 1 Hz: 50 → 30 km/h in 1 s (0.57 g) is a harsh brake; 50 → 45 is not', () => {
    expect(
      run([
        [0, 50],
        [1000, 50],
        [2000, 30],
        [3000, 30],
      ]),
    ).toEqual(['harsh_brake']);
    expect(
      run([
        [0, 50],
        [1000, 50],
        [2000, 45],
        [3000, 40],
      ]),
    ).toEqual([]);
  });

  it('a slow change is nothing; an unknown speed in between breaks the window', () => {
    expect(run(drag(80, 0, 20_000))).toEqual([]);
    expect(
      run([
        [0, 50],
        [1000, null],
        [2000, 10],
      ]),
    ).toEqual([]);
  });
});
