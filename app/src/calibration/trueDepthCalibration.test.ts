import { describe, expect, it } from 'vitest';
import type { CalibrationProfile, FaceFeatures } from '../types';
import { finishCalibration, createCalibrationBuffer, addFrame } from './calibrator';
import { addTdFrame, createTdCalibBuffer, finishTdCalibration } from './trueDepthCalibration';

const f = (t: number, eyeClosure: number, jawOpen: number, faceFound = true): FaceFeatures => ({
  t,
  faceFound,
  ear: NaN,
  mar: NaN,
  yawDeg: 2,
  pitchDeg: -3,
  rollDeg: 1,
  pEyesClosed: null,
  pYawn: null,
  source: 'truedepth',
  eyeClosure,
  jawOpen,
});

/** 10 s look-ahead at 30 Hz with eyes open (a few natural blinks) and a relaxed jaw. */
const look = (): FaceFeatures[] =>
  Array.from({ length: 300 }, (_, i) => f(i * 33.3, i % 90 < 6 ? 0.9 : 0.04 + (i % 5) * 0.01, 0.03));

function base(frames: FaceFeatures[]): CalibrationProfile {
  const b = createCalibrationBuffer();
  frames.forEach((x) => addFrame(b, x));
  const r = finishCalibration(b, new Date('2026-12-10T00:00:00Z'), { ignoreMotionGates: true });
  if (!r.ok) throw new Error(r.hint);
  return r.profile;
}

/** Runs both guided steps; `eyes` and `mouth` give each step's values. */
function guided(eyes: number, mouth: number, faceFound = true) {
  const b = createTdCalibBuffer();
  const steps: string[] = [];
  for (let t = 20_000; t < 31_000; t += 33.3) {
    const step = b.step;
    const r = addTdFrame(
      b,
      f(t, step === 'eyes_closed' ? eyes : 0.04, step === 'mouth_open' ? mouth : 0.03, faceFound),
    );
    if (r !== 'continue') steps.push(r);
    if (r === 'done') break;
  }
  return { b, steps };
}

describe('TrueDepth calibration', () => {
  it('the look-ahead step keeps pose neutrals and leaves the EAR / MAR fields NaN', () => {
    const p = base(look());
    expect(p.neutralPitchDeg).toBe(-3);
    expect(Number.isNaN(p.earOpen)).toBe(true);
    expect(Number.isNaN(p.earClosedThreshold)).toBe(true);
    expect(Number.isNaN(p.marClosed)).toBe(true);
  });

  it("places the eye cut-off at P80 between the driver's own open and closed levels", () => {
    const lookFrames = look();
    const { b, steps } = guided(0.9, 0.7);
    expect(steps).toEqual(['next', 'done']);
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    if (!r.ok) throw new Error(r.hint);
    const { blinkOpen, blinkClosed, eyeClosedThreshold, yawnJawThreshold } = r.trueDepth;
    expect(blinkClosed).toBe(0.9);
    expect(eyeClosedThreshold).toBeCloseTo(blinkOpen + 0.8 * (blinkClosed - blinkOpen), 3);
    expect(yawnJawThreshold).toBeCloseTo(0.03 + 0.5 * (0.7 - 0.03), 3);
    expect(r.profile.trueDepth).toEqual(r.trueDepth);
    expect(r.profile.eyeModelThreshold).toBeNull();
    expect(r.warnings).toEqual([]);
  });

  it('fails (asks to repeat) when the driver did not close the eyes', () => {
    const lookFrames = look();
    const { b } = guided(0.06, 0.7);
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    expect(r.ok).toBe(false);
  });

  it('fails when the face was not tracked during the eyes-closed step', () => {
    const lookFrames = look();
    const { b } = guided(0.9, 0.7, false);
    expect(finishTdCalibration(base(lookFrames), lookFrames, b).ok).toBe(false);
  });

  it('turns only yawn detection off when the mouth step shows no wide jaw', () => {
    const lookFrames = look();
    const { b } = guided(0.9, 0.03);
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    if (!r.ok) throw new Error(r.hint);
    expect(r.trueDepth.yawnJawThreshold).toBeNull();
    expect(r.warnings[0]).toMatch(/Yawn detection is off/);
  });

  it('per eye: own open / closed levels, noise and natural-blink size from the look-ahead', () => {
    // Per-eye frames: the right eye reads a little higher than the left (uneven light).
    const lr = (x: FaceFeatures, dr: number): FaceFeatures => ({
      ...x,
      eyeClosureL: x.eyeClosure,
      eyeClosureR: Math.min(1, (x.eyeClosure ?? 0) + dr),
    });
    const lookFrames = look().map((x) => lr(x, 0.05));
    const b = createTdCalibBuffer();
    for (let t = 20_000; t < 31_000; t += 33.3) {
      const step = b.step;
      const r = addTdFrame(
        b,
        lr(f(t, step === 'eyes_closed' ? 0.85 : 0.04, step === 'mouth_open' ? 0.7 : 0.03), 0.05),
      );
      if (r === 'done') break;
    }
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    if (!r.ok) throw new Error(r.hint);
    const { left, right } = r.trueDepth;
    expect(left?.usable).toBe(true);
    expect(right?.usable).toBe(true);
    expect(left?.closed).toBe(0.85);
    expect(right?.closed).toBe(0.9);
    expect(right!.open - left!.open).toBeCloseTo(0.05, 2);
    // The look-ahead's natural blinks (0.9 for 200 ms) were found by the drive's blink detector.
    expect(left?.blinkAmp).not.toBeNull();
    expect(left!.blinkAmp!).toBeGreaterThan(0.6);
    expect(left!.noise!).toBeGreaterThan(0);
    expect(r.warnings).toEqual([]);
  });

  it('per eye: an eye that does not close in the guided step is not used, with a warning', () => {
    const lr = (x: FaceFeatures, closedStep: boolean): FaceFeatures => ({
      ...x,
      eyeClosureL: closedStep ? 0.05 : x.eyeClosure, // left eye "stuck" open (deep shadow)
      eyeClosureR: x.eyeClosure,
    });
    const lookFrames = look().map((x) => lr(x, false));
    const b = createTdCalibBuffer();
    for (let t = 20_000; t < 31_000; t += 33.3) {
      const step = b.step;
      const r = addTdFrame(
        b,
        lr(
          f(t, step === 'eyes_closed' ? 0.9 : 0.04, step === 'mouth_open' ? 0.7 : 0.03),
          step === 'eyes_closed',
        ),
      );
      if (r === 'done') break;
    }
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    if (!r.ok) throw new Error(r.hint);
    expect(r.trueDepth.left?.usable).toBe(false);
    expect(r.trueDepth.right?.usable).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/left eye was hard to read/);
  });

  it('older frames without per-eye values: mean levels only (no left / right)', () => {
    const lookFrames = look();
    const { b } = guided(0.9, 0.7);
    const r = finishTdCalibration(base(lookFrames), lookFrames, b);
    if (!r.ok) throw new Error(r.hint);
    expect(r.trueDepth.left).toBeUndefined();
    expect(r.trueDepth.right).toBeUndefined();
  });

  it('ignores the first part of each step (instruction + reaction time)', () => {
    const { b } = guided(0.9, 0.7);
    // 5 s steps at 30 Hz, first 2.5 s skipped: ~75 samples each, not ~150.
    expect(b.eyesClosed.length).toBeGreaterThan(60);
    expect(b.eyesClosed.length).toBeLessThan(90);
  });
});
