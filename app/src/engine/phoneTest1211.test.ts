/**
 * Phone test 11 Dec: a long eye closure must always be heard, and the trip must not open with a
 * false "You seem tired" cue.
 */
import { describe, expect, it } from 'vitest';
import { addFrame, createCalibrationBuffer, finishCalibration } from '../calibration/calibrator';
import type { LadderAction } from '../alerts/ladder';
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

/** 90 s trip at `speed` with a normal blink every 4 s (one at t = 0) and optional closures. */
function trip(speed: number | null, closures: [number, number][]): LadderAction[] {
  const b = createCalibrationBuffer();
  for (let t = 0; t <= 10_000; t += 66) addFrame(b, frame(t, 0.3));
  const c = finishCalibration(b);
  if (!c.ok) throw new Error('calibration failed');
  const actions: LadderAction[] = [];
  const e = new Engine({
    profile: c.profile,
    wallClock: (t) => new Date(Date.UTC(2026, 11, 11, 6) + t),
    onAction: (a) => actions.push(a),
  });
  for (let t = 0; t <= 90_000; t += 66) {
    if (t % 1000 < 66) {
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: speed, accuracyM: 5, heading: 0 });
    }
    const closed = closures.some(([s, d]) => t >= s && t < s + d) || t % 4000 < 150;
    e.handleFace(frame(t, closed ? 0.1 : 0.3));
  }
  return actions;
}
const raises = (a: LadderAction[]) => a.filter((x) => x.kind === 'raise');

describe('phone test 11 Dec', () => {
  it('a blink in the first frames does not raise a cue', () => {
    expect(raises(trip(50, []))).toEqual([]);
  });

  it('the first long eye closure at speed sounds the alarm (L2)', () => {
    expect(raises(trip(50, [[60_000, 3500]]))[0]).toMatchObject({ level: 2, reason: 'microsleep' });
  });

  it('with no GPS speed (indoors) the first long eye closure also sounds the alarm', () => {
    expect(raises(trip(null, [[60_000, 3500]]))[0]).toMatchObject({ level: 2, reason: 'microsleep' });
  });

  it('parked keeps the no-siren rule (L1, which plays the wake cue)', () => {
    const r = raises(trip(0, [[60_000, 3500]]));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ level: 1 });
  });
});
