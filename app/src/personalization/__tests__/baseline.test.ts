/** Personal baseline: learning gates, lifecycle, bounded updates, isolation (spec §4.11). */
import { describe, expect, it } from 'vitest';
import type { CalibrationProfile, FaceFeatures, Vec3 } from '../../types';
import { computeStatus, createProfile, deviations, mergeTrip, type TripLearning } from '../baselineEngine';
import { validateProfile } from '../baselineRepository';
import { blinkGate, motionEpisodeGate, tripGate } from '../eligibility';
import { TripCollector } from '../tripCollector';

const DAY = 24 * 3600_000;
const t0 = new Date('2026-12-01T09:00:00Z');
const at = (days: number) => new Date(t0.getTime() + days * DAY);
const upright: Vec3 = [0, 1, 0];

/** Deterministic pseudo-noise so tests do not depend on Math.random. */
const wobble = (i: number, amp: number) => amp * Math.sin(i * 1.7) * Math.cos(i * 0.3);
const series = (n: number, centre: number, amp: number, seed = 0) =>
  Array.from({ length: n }, (_, i) => centre + wobble(i + seed, amp));

function trip(days: number, ear = 0.3, blink = 200, extra: Partial<TripLearning> = {}): TripLearning {
  return {
    eligible: true,
    samples: {
      open_eye_ear: series(150, ear, 0.02, days),
      blink_duration_ms: series(150, blink, 40, days),
      braking_g: series(40, 0.2, 0.05, days),
    },
    mountGravity: upright,
    now: at(days),
    ...extra,
  };
}

describe('baseline lifecycle', () => {
  it('collecting → provisional → active, then stale after 30 days', () => {
    let p = createProfile('Driver 1', 'p1', t0);
    expect(p.status).toBe('collecting');
    p = mergeTrip(p, trip(1));
    expect(p.status).toBe('collecting');
    p = mergeTrip(p, trip(2));
    expect(p.status).toBe('provisional');
    for (let d = 3; d <= 5; d++) p = mergeTrip(p, trip(d));
    expect(p.status).toBe('active');
    expect(p.metrics.open_eye_ear.quality).toBe('high');
    expect(computeStatus(p, at(5 + 31))).toBe('stale');
    // Stale: generic thresholds only, no comparison.
    expect(deviations(p, { open_eye_ear: series(50, 0.2, 0.01) }, at(40))).toEqual([]);
  });

  it('an ineligible trip is counted but learns nothing', () => {
    const p0 = createProfile('Driver 1', 'p1', t0);
    const p = mergeTrip(p0, { ...trip(1), eligible: false, excludedReason: 'replay_source' });
    expect(p.excludedTripCount).toBe(1);
    expect(p.eligibleTripCount).toBe(0);
    expect(p.metrics).toEqual({});
    expect(p0.excludedTripCount).toBe(0); // input untouched
  });

  it('one unusual trip cannot drag a settled median far (bounded update)', () => {
    let p = createProfile('Driver 1', 'p1', t0);
    for (let d = 1; d <= 6; d++) p = mergeTrip(p, trip(d, 0.3, 200));
    const before = p.metrics.blink_duration_ms;
    p = mergeTrip(p, trip(7, 0.3, 900));
    const after = p.metrics.blink_duration_ms;
    const maxStep = 1 * Math.max(1.4826 * before.mad, 20);
    expect(after.median - before.median).toBeLessThanOrEqual(maxStep + 1e-9);
  });

  it('a phone remount restarts the driving metrics but keeps face metrics', () => {
    let p = createProfile('Driver 1', 'p1', t0);
    for (let d = 1; d <= 3; d++) p = mergeTrip(p, trip(d));
    expect(p.metrics.braking_g).toBeDefined();
    const tilted: Vec3 = [0, 0.5, 0.866]; // ~60° away
    p = mergeTrip(p, { ...trip(4), samples: { open_eye_ear: series(150, 0.3, 0.02) }, mountGravity: tilted });
    expect(p.metrics.braking_g).toBeUndefined();
    expect(p.samples.braking_g).toBeUndefined();
    expect(p.metrics.open_eye_ear.tripCount).toBe(4);
    expect(p.qualityNotes.join(' ')).toMatch(/mount changed/);
  });

  it('two local driver profiles stay isolated', () => {
    const a0 = createProfile('Driver 1', 'a', t0);
    const b0 = createProfile('Driver 2', 'b', t0);
    const a = mergeTrip(a0, trip(1, 0.35));
    expect(a.metrics.open_eye_ear).toBeDefined();
    expect(b0.metrics).toEqual({});
    expect(a0.metrics).toEqual({});
  });
});

describe('deviations', () => {
  let p = createProfile('Driver 1', 'p1', t0);
  for (let d = 1; d <= 6; d++) p = mergeTrip(p, trip(d));

  it('direction is per metric: only the risky direction becomes an insight', () => {
    const longer = deviations(p, { blink_duration_ms: series(60, 450, 10) }, at(7));
    const d = longer.find((x) => x.metric === 'blink_duration_ms')!;
    expect(d.direction).toBe('higher');
    expect(d.insightEligible).toBe(true);
    // Wider-open eyes than usual are unusual but not concerning.
    const wide = deviations(p, { open_eye_ear: series(60, 0.45, 0.005) }, at(7));
    const w = wide.find((x) => x.metric === 'open_eye_ear')!;
    expect(w.robustZScore).toBeGreaterThan(2);
    expect(w.insightEligible).toBe(false);
  });

  it('too few samples in this trip: no comparison', () => {
    expect(deviations(p, { blink_duration_ms: [500, 520] }, at(7))).toEqual([]);
  });

  it('no profile or a collecting profile gives nothing', () => {
    expect(deviations(null, { open_eye_ear: series(60, 0.2, 0.01) }, at(7))).toEqual([]);
    expect(deviations(createProfile('x', 'x', t0), { open_eye_ear: series(60, 0.2, 0.01) }, at(1))).toEqual(
      [],
    );
  });
});

describe('learning gates', () => {
  const calib: CalibrationProfile = {
    createdAt: t0.toISOString(),
    earOpen: 0.3,
    earClosedThreshold: 0.21,
    marClosed: 0.1,
    neutralYawDeg: 0,
    neutralPitchDeg: 0,
    gravityPhone: upright,
    forwardPhone: null,
    quality: 'good',
  };
  const face = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
    t,
    faceFound: true,
    ear: 0.3,
    mar: 0.1,
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    pEyesClosed: null,
    pYawn: null,
    ...o,
  });
  const calm = { inClosure: false, inYawn: false, inNod: false, inLookAway: false, inFaceLost: false };

  it('a long blink never joins the normal blink baseline', () => {
    expect(blinkGate(180, true).ok).toBe(true);
    expect(blinkGate(1000, true)).toEqual({ ok: false, reason: 'long_blink_excluded' });
    expect(blinkGate(2500, true).ok).toBe(false);
    expect(blinkGate(200, false).ok).toBe(false);
    const c = new TripCollector(calib);
    c.onFace(face(0), calm, { id: 'a', start: 0, end: 1500 });
    c.onFace(face(100), calm, { id: 'b', start: 0, end: 250 });
    expect(c.samples.blink_duration_ms).toEqual([250]);
    expect(c.rejected.long_blink_excluded).toBe(1);
  });

  it('open-eye EAR is not learned during episodes, from closed eyes or a turned head', () => {
    const c = new TripCollector(calib);
    c.onFace(face(0), { ...calm, inClosure: true }, null);
    c.onFace(face(1000, { ear: 0.22 }), calm, null);
    c.onFace(face(2000, { yawDeg: 40 }), calm, null);
    c.onFace(face(3000, { faceFound: false }), calm, null);
    expect(c.samples.open_eye_ear).toBeUndefined();
    c.onFace(face(4000), calm, null);
    expect(c.samples.open_eye_ear).toEqual([0.3]);
  });

  it('motion episodes need learned axes, speed and no pothole', () => {
    expect(motionEpisodeGate({ forwardLearned: false, speedKmh: 40, maxUpG: 0 }).ok).toBe(false);
    expect(motionEpisodeGate({ forwardLearned: true, speedKmh: 5, maxUpG: 0 }).ok).toBe(false);
    expect(motionEpisodeGate({ forwardLearned: true, speedKmh: 40, maxUpG: 0.6 })).toEqual({
      ok: false,
      reason: 'pothole_rejected',
    });
    const c = new TripCollector(calib);
    const brake = (t0: number, upG: number, learned = true) => {
      for (let t = t0; t <= t0 + 800; t += 100) c.onVehicle(t, { fwdG: -0.25, latG: 0, upG }, 40, learned);
      c.onVehicle(t0 + 900, { fwdG: 0, latG: 0, upG: 0 }, 40, learned);
    };
    brake(0, 0);
    brake(2000, 0.7);
    brake(4000, 0, false);
    expect(c.samples.braking_g).toEqual([0.25]);
  });

  it('a lasting change of gravity direction is detected as a remount', () => {
    const c = new TripCollector(calib);
    for (let t = 0; t <= 30_000; t += 100) c.onGravity(t, t < 5000 ? [0, 9.8, 0] : [0, 4.9, 8.5]);
    expect(c.remountDetected).toBe(true);
    const d = new TripCollector(calib);
    // A 3 s hard brake tilts the measured vector briefly: not a remount.
    for (let t = 0; t <= 30_000; t += 100) d.onGravity(t, t > 5000 && t < 8000 ? [0, 9.8, 4] : [0, 9.8, 0]);
    expect(d.remountDetected).toBe(false);
  });

  it('trip gates: opt-in, confirmed driver, no replay, good calibration, no remount', () => {
    const ok = {
      optedIn: true,
      driverConfirmed: true,
      replay: false,
      calibrationQuality: 'good' as const,
      remountDetected: false,
    };
    expect(tripGate(ok).ok).toBe(true);
    expect(tripGate({ ...ok, optedIn: false }).ok).toBe(false);
    expect(tripGate({ ...ok, driverConfirmed: false }).ok).toBe(false);
    expect(tripGate({ ...ok, replay: true })).toEqual({ ok: false, reason: 'replay_source' });
    expect(tripGate({ ...ok, calibrationQuality: 'low_light' }).ok).toBe(false);
    expect(tripGate({ ...ok, remountDetected: true }).ok).toBe(false);
  });
});

describe('stored profile validation', () => {
  it('accepts a real profile and rejects corrupted or unknown-version records', () => {
    const p = mergeTrip(createProfile('Driver 1', 'p1', t0), trip(1));
    expect(validateProfile(JSON.parse(JSON.stringify(p)))).not.toBeNull();
    expect(validateProfile({ ...p, schemaVersion: 2 })).toBeNull();
    expect(validateProfile({ ...p, samples: { open_eye_ear: [0.3, 'x'] } })).toBeNull();
    expect(validateProfile({ ...p, metrics: { not_a_metric: p.metrics.open_eye_ear } })).toBeNull();
    // A broken calibration history loses only the history, never the driver.
    const h = { version: 1, earOpen: [0.2, 0.21], marClosed: [0.08, 0.09] };
    expect(validateProfile({ ...p, calibrationHistory: h })?.calibrationHistory).toEqual(h);
    const broken = validateProfile({
      ...p,
      calibrationHistory: { version: 1, earOpen: ['x'], marClosed: [] },
    });
    expect(broken).not.toBeNull();
    expect(broken?.calibrationHistory).toBeUndefined();
    expect(validateProfile(null)).toBeNull();
  });
});
