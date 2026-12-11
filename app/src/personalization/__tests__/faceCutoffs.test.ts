import { describe, expect, it } from 'vitest';
import { closedEyeThreshold } from '../../calibration/calibrator';
import { Engine } from '../../engine/Engine';
import type { CalibrationProfile, FaceFeatures } from '../../types';
import { faceCutoffs, rememberCalibration, type CalibrationHistory } from '../faceCutoffs';

const cal = (earOpen: number, marClosed = 0.08): CalibrationProfile => ({
  createdAt: '2026-12-11T08:00:00Z',
  earOpen,
  earClosedThreshold: closedEyeThreshold(earOpen),
  marClosed,
  neutralYawDeg: 2,
  neutralPitchDeg: -4,
  neutralRollDeg: 1,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  eyeModelThreshold: 0.4,
  quality: 'good',
});

const history = (ear: number[], mar = ear.map(() => 0.08)): CalibrationHistory => ({
  version: 1,
  earOpen: ear,
  marClosed: mar,
});

describe('per-driver eye and yawn cut-offs', () => {
  it("uses today's calibration alone until 5 trips are stored", () => {
    expect(faceCutoffs(cal(0.3), null)).toMatchObject({ source: 'today', adjusted: false, trips: 0 });
    const four = faceCutoffs(cal(0.4), history([0.2, 0.2, 0.2, 0.2]));
    expect(four).toMatchObject({ source: 'today', adjusted: false, trips: 4 });
    expect(four.profile.earOpen).toBe(0.4);
  });

  it('keeps a normal calibration as measured once the usual is known', () => {
    const c = cal(0.21);
    const r = faceCutoffs(c, history([0.2, 0.19, 0.2, 0.21, 0.2]));
    expect(r).toMatchObject({ source: 'usual', adjusted: false, usualEarOpen: 0.2 });
    expect(r.profile).toBe(c);
  });

  it('judges a narrow-eyed driver by their own eyes, not by a generic floor', () => {
    const r = faceCutoffs(cal(0.18), history([0.18, 0.17, 0.18, 0.19, 0.18]));
    expect(r.profile.earClosedThreshold).toBeCloseTo(0.126, 3);
  });

  it('pulls an unusual calibration back to within ±15 % of the usual open eye', () => {
    // Eyes wide open during setup: the cut-off would have been far too high.
    const wide = faceCutoffs(cal(0.3), history([0.2, 0.2, 0.2, 0.2, 0.2]));
    expect(wide.adjusted).toBe(true);
    expect(wide.profile.earOpen).toBeCloseTo(0.23, 6);
    expect(wide.profile.earClosedThreshold).toBeCloseTo(0.161, 3);
    // Glancing down during setup: the cut-off would have been too low to see drooping eyes.
    const low = faceCutoffs(cal(0.12), history([0.19, 0.19, 0.19, 0.19, 0.19]));
    expect(low.profile.earOpen).toBeCloseTo(0.1615, 6);
  });

  it('keeps the resting mouth within ±0.05 of the usual (talking during setup)', () => {
    const r = faceCutoffs(cal(0.2, 0.25), history([0.2, 0.2, 0.2, 0.2, 0.2], [0.08, 0.07, 0.08, 0.09, 0.08]));
    expect(r.adjusted).toBe(true);
    expect(r.profile.marClosed).toBeCloseTo(0.13, 6);
  });

  it('changes only the eye and mouth values, never pose, mount or the eye model', () => {
    const c = cal(0.3);
    const r = faceCutoffs(c, history([0.2, 0.2, 0.2, 0.2, 0.2])).profile;
    for (const k of [
      'neutralYawDeg',
      'neutralPitchDeg',
      'neutralRollDeg',
      'gravityPhone',
      'eyeModelThreshold',
    ] as const)
      expect(r[k]).toEqual(c[k]);
  });

  it('remembers the last 10 calibrations, as measured', () => {
    let h: CalibrationHistory | undefined;
    for (let i = 0; i < 12; i++) h = rememberCalibration(h, cal(0.2 + i / 100, 0.05 + i / 100));
    expect(h!.earOpen).toHaveLength(10);
    expect(h!.earOpen[0]).toBeCloseTo(0.22, 6);
    expect(h!.marClosed[9]).toBeCloseTo(0.16, 6);
  });
});

describe('Engine.setCalibration', () => {
  const frame = (t: number, ear: number): FaceFeatures => ({
    t,
    faceFound: true,
    ear,
    mar: 0.08,
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    pEyesClosed: null,
    pYawn: null,
  });

  /** A 3 s squint at EAR 0.14; returns whether it was taken for a microsleep. */
  function squintIsMicrosleep(switchTo?: CalibrationProfile): boolean {
    // A generic-looking cut-off of 0.15 first, as an old calibration would have set.
    const e = new Engine({
      profile: { ...cal(0.3), earClosedThreshold: 0.15 },
      wallClock: (t) => new Date(Date.UTC(2026, 11, 11, 6) + t),
    });
    if (switchTo) e.setCalibration(switchTo);
    let micro = false;
    for (let t = 0; t <= 20_000; t += 66) {
      if (t % 1000 < 66)
        e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: 50, accuracyM: 5, heading: 0 });
      e.handleFace(frame(t, t >= 10_000 && t < 13_000 ? 0.14 : 0.18));
      if (e.snapshot().reasons.includes('microsleep')) micro = true;
    }
    return micro;
  }

  it("applies the corrected driver's cut-off to the rest of the trip", () => {
    expect(squintIsMicrosleep()).toBe(true);
    expect(squintIsMicrosleep(cal(0.18))).toBe(false);
  });
});
