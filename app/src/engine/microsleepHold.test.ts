import { describe, expect, it } from 'vitest';
import { addFrame, createCalibrationBuffer, finishCalibration } from '../calibration/calibrator';
import type { FaceFeatures } from '../types';
import { Engine } from './Engine';

const frame = (t: number, ear: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear,
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});

/** Eyes open at 50 km/h, then closed from 60 s for `closeMs`; returns F sampled every second. */
function fatigueTimeline(closeMs: number): Map<number, number> {
  const b = createCalibrationBuffer();
  for (let t = 0; t <= 10_000; t += 66) addFrame(b, frame(t, 0.3));
  const c = finishCalibration(b);
  if (!c.ok) throw new Error('calibration failed');
  const e = new Engine({ profile: c.profile, wallClock: (t) => new Date(Date.UTC(2026, 11, 11, 6) + t) });
  const out = new Map<number, number>();
  for (let t = 0; t <= 150_000; t += 66) {
    if (t % 1000 < 66) {
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: 50, accuracyM: 5, heading: 0 });
    }
    const closed = t >= 60_000 && t < 60_000 + closeMs;
    e.handleFace(frame(t, closed ? 0.1 : 0.3));
    if (t % 1000 < 66) out.set(Math.floor(t / 1000), e.snapshot().fatigue);
  }
  return out;
}

describe('microsleep score hold', () => {
  it('holds F at 90 for about 10 s after the eyes reopen, then drops', () => {
    const F = fatigueTimeline(5000); // eyes reopen at 65 s
    expect(F.get(63)).toBeGreaterThanOrEqual(90);
    expect(F.get(73)).toBeGreaterThanOrEqual(90);
    expect(F.get(77)).toBeLessThan(50);
  });

  it('keeps F at 90 for the whole of a long closure', () => {
    const F = fatigueTimeline(20_000); // detected at 62 s, eyes shut until 80 s
    for (let s = 63; s <= 79; s++) expect(F.get(s)).toBeGreaterThanOrEqual(90);
  });
});
