// @vitest-environment jsdom
/**
 * Patil's phone test (12 Dec): drivers hand over during one trip, and back again. Runs the real
 * DriveSession switching and saving code (camera and face network replaced by ready-made face
 * codes) and checks what each driver's stored profile holds afterwards.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DriveSession } from './DriveSession';
import { createProfile } from '../personalization/baselineEngine';
import { deleteBaseline, listBaselines, saveBaseline } from '../personalization/baselineRepository';
import { faceIdDistance } from '../pipeline/face/FaceIdModel';
import { toSaved } from '../personalization/driverId';
import { median } from '../lib/math';
import type { CalibrationProfile, FaceFeatures, PersonalBaselineProfile } from '../types';

// jsdom has no media playback: alerts may try to speak during the drive.
HTMLMediaElement.prototype.play = () => Promise.resolve();
HTMLMediaElement.prototype.pause = () => undefined;

const cal = (earOpen: number): CalibrationProfile => ({
  createdAt: '2026-12-12T00:00:00Z',
  earOpen,
  earClosedThreshold: 0.7 * earOpen,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  neutralRollDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
});
/** Face code of person x, with same-person noise. */
const code = (x: number, noise = 0) => {
  const c = new Array<number>(128).fill(0);
  c[0] = x;
  c[1] = noise;
  return c;
};
const face = (t: number, ear: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear: t % 4000 < 200 ? 0.5 * ear : ear + 0.004 * Math.sin(t / 900),
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});
const stored = (name: string, id: string, c: number[], earOpen: number): PersonalBaselineProfile => ({
  ...createProfile(name, id, new Date('2026-12-01')),
  faceDescriptor: { version: 1, v: c, n: 5 },
  savedCalibration: toSaved(cal(earOpen)),
});

/** A phone with only this driver stored. */
async function phoneWith(p: PersonalBaselineProfile) {
  for (const x of await listBaselines()) await deleteBaseline(x.profileId);
  await saveBaseline(p);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A live session already driving with `first` at the wheel (calibration done). */
async function startTrip(first: PersonalBaselineProfile | 'new', firstCode: number[], earOpen: number) {
  const s: any = new DriveSession({
    source: { kind: 'live', start: async () => undefined, stop: () => undefined } as any,
    language: 'en',
    onView: () => undefined,
    intelligence: {
      flags: {
        personalizedBaseline: true,
        fatigueTrendPrediction: true,
        contextAwareRisk: true,
        adaptiveAlertDelivery: true,
      },
      baselineProfileId: null,
      driverConfirmed: true,
      l1Voice: true,
      l1Haptic: true,
    },
  });
  s.profiles = await listBaselines();
  if (first === 'new') {
    // Calibration did not recognise the face: a new profile, as identifyDriver makes it.
    const p = createProfile(`Driver ${s.profiles.length + 1}`, 'NEW', new Date('2026-12-12'));
    s.profiles.push(p);
    s.baseline = p;
    s.freshCal = cal(earOpen);
    s.saved = toSaved(cal(earOpen));
  } else {
    s.baseline = s.profiles.find((p: PersonalBaselineProfile) => p.profileId === first.profileId);
    s.saved = s.baseline.savedCalibration;
  }
  s.tripCal = cal(earOpen);
  s.tripCode = { version: 1, v: firstCode, n: 1 };
  s.startEngine(cal(earOpen));
  s.update({ phase: 'driving' });

  let t = 0;
  return {
    s,
    /** Drives with `who` at the wheel; the background check runs every 12 s as in the app. */
    drive(minutes: number, ear: number, who: number[]) {
      const end = t + minutes * 60_000;
      for (; t < end; t += 1000 / 15) {
        if (Math.floor(t / 1000) !== Math.floor((t - 1000 / 15) / 1000))
          s.engine.handleGeo({
            kind: 'geo',
            t,
            lat: 12.97,
            lon: 77.59,
            speedKmh: 50,
            accuracyM: 5,
            heading: 0,
          });
        const f = face(t, ear);
        s.engine.handleFace(f);
        s.recentFrames.push(f);
        while (s.recentFrames[0].t < t - 10_000) s.recentFrames.shift();
        if (t % 12_000 < 1000 / 15) s.checkDriver({ code: who, signature: null });
      }
    },
    /** Another person sits down: the two quick checks that confirm a change. */
    async handOver(who: number[]) {
      s.checkDriver({ code: who, signature: null });
      s.checkDriver({ code: who, signature: null });
      await new Promise((r) => setTimeout(r, 50));
    },
    async end() {
      await s.finishIntelligence();
      s.alerts.dispose();
      return listBaselines();
    },
  };
}

const ears = (p: PersonalBaselineProfile) => p.samples.open_eye_ear ?? [];

describe('drivers changing during one trip: each driver keeps their own data', () => {
  it('stored driver → new driver → stored driver again', async () => {
    const A = stored('Patil', 'A', code(0), 0.3);
    await phoneWith(A);
    const trip = await startTrip(A, code(0, 0.1), 0.3);
    trip.drive(4, 0.3, code(0, 0.1));
    await trip.handOver(code(0.8, 0.05)); // a new person sits down
    expect(trip.s.view.driver.how).toBe('new');
    trip.drive(4, 0.2, code(0.8, 0.1));
    await trip.handOver(code(0.02, 0.35)); // Patil again, noisy code (0.35 from his stored one)
    expect(trip.s.baseline.profileId).toBe('A');
    trip.drive(4, 0.3, code(0, 0.2));
    const all = await trip.end();

    expect(all.map((p) => p.driverLocalId)).toEqual(['Patil', 'Driver 2']);
    const [a, b] = all;
    // Driving statistics: only each driver's own minutes at the wheel.
    expect(median(ears(a))).toBeCloseTo(0.3, 2);
    expect(Math.min(...ears(a))).toBeGreaterThan(0.25);
    expect(median(ears(b))).toBeCloseTo(0.2, 2);
    expect(Math.max(...ears(b))).toBeLessThan(0.25);
    // Face codes and saved calibrations stay with their owner.
    expect(faceIdDistance(a.faceDescriptor!.v, code(0))).toBeLessThan(0.3);
    expect(faceIdDistance(b.faceDescriptor!.v, code(0.8))).toBeLessThan(0.15);
    expect(a.savedCalibration!.earOpen).toBeCloseTo(0.3, 2);
    expect(b.savedCalibration!.earOpen).toBeLessThan(0.25);
  });

  it('new driver → stored driver → new driver again: no duplicate profile', async () => {
    const A = stored('Asha', 'A', code(-1), 0.32);
    await phoneWith(A);
    const trip = await startTrip('new', code(2, 0.05), 0.22);
    trip.drive(3, 0.22, code(2, 0.1));
    await trip.handOver(code(-1, 0.3)); // Asha takes over
    expect(trip.s.baseline.profileId).toBe('A');
    trip.drive(3, 0.32, code(-1, 0.2));
    await trip.handOver(code(2, 0.3)); // the new driver comes back
    expect(trip.s.baseline.profileId).toBe('NEW');
    trip.drive(3, 0.22, code(2, 0.1));
    const all = await trip.end();

    expect(all.map((p) => p.profileId).sort()).toEqual(['A', 'NEW']);
    const a = all.find((p) => p.profileId === 'A')!;
    const n = all.find((p) => p.profileId === 'NEW')!;
    expect(median(ears(a))).toBeCloseTo(0.32, 2);
    expect(Math.min(...ears(a))).toBeGreaterThan(0.27);
    expect(median(ears(n))).toBeCloseTo(0.22, 2);
    expect(Math.max(...ears(n))).toBeLessThan(0.27);
    expect(faceIdDistance(n.faceDescriptor!.v, code(2))).toBeLessThan(0.2);
    expect(n.savedCalibration!.earOpen).toBeLessThan(0.27);
    expect(a.savedCalibration!.earOpen).toBeCloseTo(0.32, 2);
  });

  it('a new driver is stored with their face as soon as they take over (even if the trip never ends)', async () => {
    const A = stored('Patil', 'A', code(0), 0.3);
    await phoneWith(A);
    const trip = await startTrip(A, code(0, 0.1), 0.3);
    trip.drive(3, 0.3, code(0, 0.1));
    await trip.handOver(code(0.8, 0.05));
    const all = await listBaselines();
    expect(all).toHaveLength(2);
    const b = all.find((p) => p.profileId !== 'A')!;
    expect(faceIdDistance(b.faceDescriptor!.v, code(0.8))).toBeLessThan(0.1);
    // ...and Patil's first 3 minutes are already in his profile.
    expect(median(ears(all.find((p) => p.profileId === 'A')!))).toBeCloseTo(0.3, 2);
    trip.s.alerts.dispose();
  });
});
