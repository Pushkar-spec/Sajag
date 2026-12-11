/**
 * Patil, 12 Dec: the demo speed slider must be able to show harsh braking and a sudden
 * acceleration on a parked phone (no motion sensor). Runs the real Engine.
 */
import { describe, expect, it } from 'vitest';
import { addFrame, createCalibrationBuffer, finishCalibration } from '../calibration/calibrator';
import type { LadderAction } from '../alerts/ladder';
import type { WarningAction } from '../alerts/warningModes';
import type { FaceFeatures } from '../types';
import { Engine } from './Engine';

const frame = (t: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear: t % 4000 < 150 ? 0.1 : 0.3,
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});

/** 40 s: steady `a` km/h, at 20 s the slider is dragged to `b` in 500 ms (a value every 50 ms). */
function slide(a: number, b: number) {
  const buf = createCalibrationBuffer();
  for (let t = 0; t <= 10_000; t += 66) addFrame(buf, frame(t));
  const c = finishCalibration(buf);
  if (!c.ok) throw new Error('calibration failed');
  const actions: (LadderAction | WarningAction)[] = [];
  const e = new Engine({
    profile: c.profile,
    wallClock: (t) => new Date(Date.UTC(2026, 11, 12, 6) + t),
    onAction: (x) => actions.push(x),
  });
  const speedAt = (t: number) =>
    t < 20_000 ? a : t >= 20_500 ? b : Math.round(a + ((b - a) * (t - 20_000)) / 500);
  for (let t = 0; t <= 40_000; t += 50) {
    const sliding = t >= 20_000 && t <= 20_500;
    if (sliding || t % 1000 === 0)
      e.handleGeo({
        kind: 'geo',
        t,
        lat: NaN,
        lon: NaN,
        speedKmh: speedAt(t),
        accuracyM: 5,
        heading: 0,
        simulated: true,
      });
    if (t % 100 === 0) e.handleFace(frame(t));
  }
  return { e, actions };
}
const warned = (a: (LadderAction | WarningAction)[]) =>
  a.filter((x) => x.kind === 'warn' && x.mode !== 'none').map((x) => (x as { reason: string }).reason);

describe('demo speed slider', () => {
  it('a fast drag from 70 to 0 km/h is harsh braking: 2 beeps and the driving score rises', () => {
    const { e, actions } = slide(70, 0);
    expect(warned(actions)).toContain('harsh_brake');
    expect(actions.some((x) => x.kind === 'beeps' && x.count === 2)).toBe(true);
    expect(e.snapshot().driving).toBeGreaterThan(0);
  });

  it('a fast drag from 20 to 90 km/h is a sudden acceleration', () => {
    expect(warned(slide(20, 90).actions)).toContain('rapid_accel');
  });
});
