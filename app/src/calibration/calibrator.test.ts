import { describe, expect, it } from 'vitest';
import type { FaceFeatures } from '../types';
import {
  addFrame,
  addGeo,
  addMotion,
  addSpeed,
  createCalibrationBuffer,
  finishCalibration,
  personalEyeThreshold,
} from './calibrator';

const f = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
  t,
  faceFound: true,
  ear: 0.3,
  mar: 0.12,
  yawDeg: 5,
  pitchDeg: -3,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
  ...o,
});

describe('calibration', () => {
  it('builds a personal profile', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) {
      addFrame(b, f(t, t % 3000 < 150 ? { ear: 0.08 } : {}));
      addMotion(b, [0, 9.7 + (t % 2) * 0.01, 1]);
      addSpeed(b, 0);
    }
    const r = finishCalibration(b);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.profile.earOpen).toBeCloseTo(0.3, 3);
    expect(r.profile.earClosedThreshold).toBeCloseTo(0.21, 3);
    expect(r.profile.neutralYawDeg).toBe(5);
    expect(r.profile.gravityPhone[1]).toBeGreaterThan(0.99);
  });

  it('judges narrow eyes by their own size (70 % of open, no fixed 0.15 floor)', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t, { ear: 0.18 }));
    const r = finishCalibration(b);
    expect(r.ok && r.profile.earClosedThreshold).toBeCloseTo(0.126, 3);
  });

  it('still floors the closed-eye threshold when the calibration is implausibly low', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t, { ear: 0.12 }));
    const r = finishCalibration(b);
    expect(r.ok && r.profile.earClosedThreshold).toBe(0.1);
  });

  it('rejects when the face is missing too often', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t, { faceFound: t % 1000 < 500 }));
    expect(finishCalibration(b)).toMatchObject({ ok: false, quality: 'no_face' });
  });

  it('rejects when the car is moving', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) {
      addFrame(b, f(t));
      addSpeed(b, 15);
    }
    expect(finishCalibration(b)).toMatchObject({ ok: false, quality: 'moving' });
  });

  it('still asks to stop the car for a real GPS speed', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) {
      addFrame(b, f(t));
      addGeo(b, { speedKmh: 50 });
    }
    expect(finishCalibration(b)).toMatchObject({ ok: false, quality: 'moving' });
  });

  it('calibrates with a simulated speed (parked desk demo)', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) {
      addFrame(b, f(t));
      addGeo(b, { speedKmh: 50, simulated: true });
    }
    expect(finishCalibration(b).ok).toBe(true);
  });

  it('a real moving GPS fix still blocks, even with simulated samples too', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) {
      addFrame(b, f(t));
      addGeo(b, { speedKmh: 50, simulated: true });
    }
    addGeo(b, { speedKmh: 30 });
    expect(finishCalibration(b)).toMatchObject({ ok: false, quality: 'moving' });
  });

  describe('eye-state model threshold', () => {
    const ps = (n: number, hi: number) => Array.from({ length: n }, (_, i) => (hi * i) / (n - 1));
    it('is max(base, 95th percentile of open-eye p_closed + 0.05)', () => {
      expect(personalEyeThreshold(ps(100, 0.2))).toBe(0.545); // low scores: the base threshold
      expect(personalEyeThreshold(ps(101, 0.8))).toBeCloseTo(0.81, 3); // 0.76 + 0.05
    });
    it('switches the model off when it misreads open eyes or has too few outputs', () => {
      expect(personalEyeThreshold(ps(100, 1))).toBeNull();
      expect(personalEyeThreshold(ps(10, 0.1))).toBeNull();
    });
    it('lands in the profile, with a warning when the model is switched off', () => {
      const run = (p: number) => {
        const b = createCalibrationBuffer();
        for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t, { pEyesClosed: p }));
        return finishCalibration(b, new Date(), { ignoreMotionGates: true });
      };
      const good = run(0.1);
      expect(good.ok && good.profile.eyeModelThreshold).toBeCloseTo(0.545, 3);
      expect(good.ok && good.warnings.some((w) => w.includes('AI eye check'))).toBe(false);
      const bad = run(0.97);
      expect(bad.ok && bad.profile.eyeModelThreshold).toBeNull();
      expect(bad.ok && bad.warnings.some((w) => w.includes('AI eye check'))).toBe(true);
    });
    it('is null without model outputs (model off or not loaded)', () => {
      const b = createCalibrationBuffer();
      for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t));
      const r = finishCalibration(b, new Date(), { ignoreMotionGates: true });
      expect(r.ok && r.profile.eyeModelThreshold).toBeNull();
    });
  });
});
