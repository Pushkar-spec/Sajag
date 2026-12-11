/**
 * A trip shared by two or three drivers (Patil, 12 Dec): each driver's part of the trip is
 * learned into their own profile, never mixed (A → B → A).
 */
import { describe, expect, it } from 'vitest';
import { Engine } from '../../engine/Engine';
import { createProfile, mergeTrip, type TripLearning } from '../../personalization/baselineEngine';
import { median } from '../../lib/math';
import type { CalibrationProfile, FaceFeatures } from '../../types';
import { MIN_SEGMENT_MS } from '../IntelligenceHub';

const ALL_ON = {
  personalizedBaseline: true,
  fatigueTrendPrediction: true,
  contextAwareRisk: true,
  adaptiveAlertDelivery: true,
};
const cal = (earOpen: number): CalibrationProfile => ({
  createdAt: '2026-12-12T00:00:00Z',
  earOpen,
  earClosedThreshold: 0.7 * earOpen,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
});
const face = (t: number, ear: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear: ear + 0.004 * Math.sin(t / 900),
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});

/** Drives `from`..`to` ms at 50 km/h with open eyes of size `ear` (blinks every 4 s). */
function drive(e: Engine, from: number, to: number, ear: number) {
  for (let t = from; t < to; t += 1000 / 15) {
    if (Math.floor(t / 1000) !== Math.floor((t - 1000 / 15) / 1000))
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: 50, accuracyM: 5, heading: 0 });
    e.handleFace(face(t, t % 4000 < 200 ? 0.5 * ear : ear));
  }
}

const earOf = (l: TripLearning | null) => median(l?.samples.open_eye_ear ?? []);

describe('drivers changing during one trip', () => {
  const A = createProfile('Asha', 'A', new Date('2026-12-01'));
  const B = createProfile('Bala', 'B', new Date('2026-12-01'));

  function trip() {
    const e = new Engine({
      profile: cal(0.3),
      wallClock: (t) => new Date(Date.UTC(2026, 11, 12, 6) + t),
      tripId: 'shared',
      newId: (() => {
        let n = 0;
        return () => `id${++n}`;
      })(),
      intelligence: { flags: ALL_ON, baseline: A, driverConfirmed: true },
    });
    return e;
  }

  it('A then B: A learns only A, B learns only B', () => {
    const e = trip();
    drive(e, 0, 5 * 60_000, 0.3);
    const a = e.switchDriver(B);
    e.setCalibration(cal(0.2), { newDriver: true });
    drive(e, 5 * 60_000, 10 * 60_000, 0.2);
    const end = e.finishIntelligence()!;
    expect(a?.eligible).toBe(true);
    // One blink every 4 s = 15 blinks a minute.
    expect(a?.blinksPerMin).toBeCloseTo(15, 0);
    expect(earOf(a)).toBeCloseTo(0.3, 2);
    expect(Math.min(...a!.samples.open_eye_ear!)).toBeGreaterThan(0.25);
    expect(end.record.profileId).toBe('B');
    expect(earOf(end.learning)).toBeCloseTo(0.2, 2);
    expect(Math.max(...end.learning!.samples.open_eye_ear!)).toBeLessThan(0.25);
  });

  it('A → B → A: both of A’s parts go to A, B’s part to B; profiles stay separate', () => {
    const e = trip();
    drive(e, 0, 4 * 60_000, 0.3);
    const a1 = e.switchDriver(B);
    e.setCalibration(cal(0.2), { newDriver: true });
    drive(e, 4 * 60_000, 8 * 60_000, 0.2);
    let a = mergeTrip(A, a1!);
    const b1 = e.switchDriver(a);
    e.setCalibration(cal(0.3), { newDriver: true });
    drive(e, 8 * 60_000, 12 * 60_000, 0.3);
    const end = e.finishIntelligence()!;
    a = mergeTrip(a, end.learning!);
    const b = mergeTrip(B, b1!);
    expect(end.record.profileId).toBe('A');
    expect(median(a.samples.open_eye_ear!)).toBeCloseTo(0.3, 2);
    expect(median(b.samples.open_eye_ear!)).toBeCloseTo(0.2, 2);
    expect(Math.max(...b.samples.open_eye_ear!)).toBeLessThan(0.25);
    expect(Math.min(...a.samples.open_eye_ear!)).toBeGreaterThan(0.25);
  });

  it('a very short turn at the wheel is not learned (too little to go on)', () => {
    const e = trip();
    drive(e, 0, 5 * 60_000, 0.3);
    e.switchDriver(B);
    drive(e, 5 * 60_000, 5 * 60_000 + MIN_SEGMENT_MS / 2, 0.2);
    expect(e.switchDriver(A)).toBeNull();
  });
});
