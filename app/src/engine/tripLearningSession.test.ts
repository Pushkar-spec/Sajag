// @vitest-environment jsdom
/**
 * Patil, 12 Dec: "store users metrics and update along with trips". Until this fix the Home
 * screen started every trip with driverConfirmed = false, so the face-recognised driver's trips
 * were all excluded ("driver_not_confirmed") and the profile never learned anything.
 * Runs the real DriveSession recognition (identifyDriver) and trip-end saving.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DriveSession } from './DriveSession';
import * as T from '../config/thresholds';
import { deleteBaseline, listBaselines } from '../personalization/baselineRepository';
import { limitsFromProfile } from '../personalization/liveNorms';
import type { CalibrationProfile, FaceFeatures } from '../types';

HTMLMediaElement.prototype.play = () => Promise.resolve();
HTMLMediaElement.prototype.pause = () => undefined;

const cal: CalibrationProfile = {
  createdAt: '2026-12-12T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  neutralRollDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
};
const code = () => {
  const c = new Array<number>(128).fill(0);
  c[0] = 1;
  return c;
};
/** A blink of 200 ms every 4 s (15 a minute). */
const face = (t: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear: t % 4000 < 200 ? 0.12 : 0.3 + 0.004 * Math.sin(t / 900),
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** One trip exactly as the app starts it from Home (driverConfirmed false), `minutes` long. */
async function trip(minutes: number) {
  const s: any = new DriveSession({
    source: { kind: 'live', start: async () => undefined, stop: () => undefined } as any,
    language: 'en',
    ownerName: 'Patil',
    onView: () => undefined,
    intelligence: {
      flags: {
        personalizedBaseline: true,
        fatigueTrendPrediction: true,
        contextAwareRisk: true,
        adaptiveAlertDelivery: true,
      },
      baselineProfileId: null,
      driverConfirmed: false, // what Home passes
      l1Voice: true,
      l1Haptic: true,
    },
  });
  s.profiles = await listBaselines();
  s.calCodes = Array.from({ length: T.FACE_ID_MIN_CODES }, code);
  s.identifyDriver([], cal);
  s.freshCal = cal;
  s.tripCal = cal;
  s.startEngine(cal);
  s.update({ phase: 'driving' });
  for (let t = 0; t < minutes * 60_000; t += 1000 / 15) {
    if (t % 1000 < 1000 / 15)
      s.engine.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: 40, accuracyM: 5, heading: 0 });
    s.engine.handleFace(face(t));
  }
  const live = s.engine.snapshot().personal;
  await s.finishIntelligence();
  s.alerts.dispose();
  return { profiles: await listBaselines(), live };
}

describe("trips update the recognised driver's profile", () => {
  it('each trip is learned (even a 2-minute one) and after 2 trips the live limits are learned', async () => {
    for (const p of await listBaselines()) await deleteBaseline(p.profileId);
    const first = await trip(2);
    expect(first.profiles).toHaveLength(1);
    const p1 = first.profiles[0];
    expect(p1.driverLocalId).toBe('Patil');
    expect(p1.excludedTripCount).toBe(0);
    expect(p1.eligibleTripCount).toBe(1);
    expect(p1.blinkRateTrips).toHaveLength(1);
    expect(p1.blinkRateTrips![0]).toBeCloseTo(15, 0);
    expect(p1.tripCenters?.blink_duration_ms).toHaveLength(1);
    // Live during the trip: blink rate and length were measured.
    expect(first.live.blinkRate).toBeCloseTo(15, 0);
    expect(first.live.blinkMs).toBeGreaterThan(100);
    expect(limitsFromProfile(p1).blinkRate.source).toBe('default');

    const second = await trip(3);
    expect(second.profiles).toHaveLength(1); // recognised, not a new driver
    const p2 = second.profiles[0];
    expect(p2.eligibleTripCount).toBe(2);
    expect(p2.blinkRateTrips).toHaveLength(2);
    const l = limitsFromProfile(p2);
    expect(l.blinkRate.source).toBe('learned');
    expect(l.blinkRate.mean).toBeCloseTo(15, 0);
    expect(l.blinkMs.source).toBe('learned');
  });
});
