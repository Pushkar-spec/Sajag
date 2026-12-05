import { describe, expect, it } from 'vitest';
import type { FaceFeatures } from '../types';
import { addFrame, addMotion, addSpeed, createCalibrationBuffer, finishCalibration } from './calibrator';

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

  it('clamps the closed-eye threshold for very narrow eyes', () => {
    const b = createCalibrationBuffer();
    for (let t = 0; t < 10_000; t += 66) addFrame(b, f(t, { ear: 0.18 }));
    const r = finishCalibration(b);
    expect(r.ok && r.profile.earClosedThreshold).toBe(0.15);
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
});
