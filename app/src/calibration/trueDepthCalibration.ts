/**
 * TrueDepth (ARKit) calibration, run after the normal 10 s look-ahead calibration.
 *
 * Why it exists: ARKit blend-shape coefficients are not EAR / MAR, so the camera path's EAR / MAR
 * cut-offs cannot be reused, and inventing fixed cut-offs for ARKit would be a guess. Instead
 * each driver gives two short guided samples, and the cut-offs are placed between their own
 * levels:
 *   1. look ahead, eyes open (the existing 10 s step): open-eye and neutral-jaw levels;
 *   2. "close your eyes" (TD_CALIB_STEP_MS): closed-eye level;
 *   3. "open your mouth wide, like a yawn" (TD_CALIB_STEP_MS): yawn jaw level.
 * Eye closed = TD_EYE_CLOSED_FRACTION (PERCLOS P80) of the way from open to closed.
 * Yawning    = TD_YAWN_FRACTION of the way from neutral to wide open (provisional midpoint).
 *
 * If the closed-eye level does not clearly separate from the open one, calibration fails and the
 * driver is asked to repeat: no silent fallback threshold. If only the yawn step fails, the trip
 * runs without TrueDepth yawn detection and says so.
 *
 * Pure: samples are pushed in; no plugin, DOM or clock access. Never decides alerts.
 */
import * as T from '../config/thresholds';
import { median, percentile } from '../lib/math';
import type { CalibrationProfile, FaceFeatures, TrueDepthCalibration } from '../types';

export type TdStep = 'eyes_closed' | 'mouth_open';

export interface TdCalibBuffer {
  step: TdStep;
  stepStart: number | null;
  eyesClosed: number[];
  mouthOpen: number[];
}

export const createTdCalibBuffer = (): TdCalibBuffer => ({
  step: 'eyes_closed',
  stepStart: null,
  eyesClosed: [],
  mouthOpen: [],
});

/**
 * Feed one TrueDepth frame to the current guided step. Returns 'next' when the eyes-closed step
 * has just ended (the caller speaks the mouth prompt), 'done' when both steps are over.
 */
export function addTdFrame(b: TdCalibBuffer, f: FaceFeatures): 'continue' | 'next' | 'done' {
  if (b.stepStart == null) b.stepStart = f.t;
  const elapsed = f.t - b.stepStart;
  if (elapsed >= T.TD_CALIB_STEP_MS) {
    if (b.step === 'eyes_closed') {
      b.step = 'mouth_open';
      b.stepStart = f.t;
      return 'next';
    }
    return 'done';
  }
  if (elapsed < T.TD_CALIB_STEP_SETTLE_MS || !f.faceFound) return 'continue';
  if (b.step === 'eyes_closed' && f.eyeClosure != null) b.eyesClosed.push(f.eyeClosure);
  if (b.step === 'mouth_open' && f.jawOpen != null) b.mouthOpen.push(f.jawOpen);
  return 'continue';
}

export function tdStepProgress(b: TdCalibBuffer, t: number): number {
  if (b.stepStart == null) return 0;
  return Math.min(1, Math.max(0, (t - b.stepStart) / T.TD_CALIB_STEP_MS));
}

export type TdCalibResult =
  | { ok: true; profile: CalibrationProfile; trueDepth: TrueDepthCalibration; warnings: string[] }
  | { ok: false; hint: string };

/**
 * Combine the look-ahead frames (eyes open, neutral jaw) with the guided steps.
 * `base` is the profile from the existing finishCalibration() (pose neutrals, gravity).
 */
export function finishTdCalibration(
  base: CalibrationProfile,
  lookFrames: FaceFeatures[],
  b: TdCalibBuffer,
): TdCalibResult {
  const open = lookFrames.flatMap((f) => (f.faceFound && f.eyeClosure != null ? [f.eyeClosure] : []));
  const jaw = lookFrames.flatMap((f) => (f.faceFound && f.jawOpen != null ? [f.jawOpen] : []));
  if (open.length < T.CALIBRATION_MIN_FRAMES || b.eyesClosed.length < T.TD_CALIB_MIN_STEP_FRAMES) {
    return { ok: false, hint: 'The iPhone lost your face. Please keep your face in view and try again.' };
  }
  const blinkOpen = median(open);
  const blinkClosed = median(b.eyesClosed);
  // Separation check without a tuned margin: the closed level must sit above the upper quartile
  // of the look-ahead frames. (Not the 95th percentile: ordinary blinks fill ~5–10 % of those
  // 10 s, so a high percentile can land on a blink.) Catches "did not close the eyes".
  if (!(blinkClosed > percentile(open, SEPARATION_QUANTILE))) {
    return {
      ok: false,
      hint: 'Could not measure your eyes closing. Please close your eyes fully when asked.',
    };
  }
  const warnings: string[] = [];
  const jawNeutral = jaw.length ? median(jaw) : 0;
  let jawYawn: number | null = null;
  let yawnJawThreshold: number | null = null;
  if (b.mouthOpen.length >= T.TD_CALIB_MIN_STEP_FRAMES && jaw.length) {
    const wide = median(b.mouthOpen);
    if (wide > percentile(jaw, SEPARATION_QUANTILE)) {
      jawYawn = wide;
      yawnJawThreshold = round3(jawNeutral + T.TD_YAWN_FRACTION * (wide - jawNeutral));
    }
  }
  if (yawnJawThreshold == null) {
    warnings.push('Yawn detection is off for this trip (the wide-open mouth was not measured).');
  }
  const trueDepth: TrueDepthCalibration = {
    blinkOpen: round3(blinkOpen),
    blinkClosed: round3(blinkClosed),
    eyeClosedThreshold: round3(blinkOpen + T.TD_EYE_CLOSED_FRACTION * (blinkClosed - blinkOpen)),
    jawNeutral: round3(jawNeutral),
    jawYawn: jawYawn == null ? null : round3(jawYawn),
    yawnJawThreshold,
  };
  return { ok: true, trueDepth, profile: { ...base, eyeModelThreshold: null, trueDepth }, warnings };
}

/** Upper quartile: above everyday blinks / speech in the look-ahead step. */
const SEPARATION_QUANTILE = 0.75;

const round3 = (x: number) => Math.round(x * 1000) / 1000;
