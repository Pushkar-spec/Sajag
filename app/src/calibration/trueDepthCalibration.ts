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
 * Per eye (11 Dec evening): each eye also gets its own open / closed levels, its open-eye noise and
 * the size of its natural blinks in the look-ahead step (measured with the same blink detector the
 * drive uses, pipeline/face/tdEye.ts). An eye whose closed level does not separate is marked
 * unusable and the other eye carries the decision (with a warning).
 *
 * Pure: samples are pushed in; no plugin, DOM or clock access. Never decides alerts.
 */
import * as T from '../config/thresholds';
import { median, percentile } from '../lib/math';
import { createTdAdaptiveState, stepTdAdaptive } from '../pipeline/face/tdEye';
import type { CalibrationProfile, FaceFeatures, TdEyeCalibration, TrueDepthCalibration } from '../types';

export type TdStep = 'eyes_closed' | 'mouth_open';

export interface TdCalibBuffer {
  step: TdStep;
  stepStart: number | null;
  eyesClosed: number[];
  /** Per-eye values of the eyes-closed step (frames that carry them). */
  eyesClosedL: number[];
  eyesClosedR: number[];
  mouthOpen: number[];
}

export const createTdCalibBuffer = (): TdCalibBuffer => ({
  step: 'eyes_closed',
  stepStart: null,
  eyesClosed: [],
  eyesClosedL: [],
  eyesClosedR: [],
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
  if (b.step === 'eyes_closed' && f.eyeClosure != null) {
    b.eyesClosed.push(f.eyeClosure);
    if (f.eyeClosureL != null && f.eyeClosureR != null) {
      b.eyesClosedL.push(f.eyeClosureL);
      b.eyesClosedR.push(f.eyeClosureR);
    }
  }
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
  const eyes = perEyeCalibration(lookFrames, b, trueDepth);
  if (eyes) {
    trueDepth.left = eyes.left;
    trueDepth.right = eyes.right;
    if (!eyes.left.usable || !eyes.right.usable) {
      warnings.push(
        `Your ${eyes.left.usable ? 'right' : 'left'} eye was hard to read (shadow or angle). ` +
          'Sajag relies on the other eye this trip; more even light on your face helps.',
      );
    }
  }
  return { ok: true, trueDepth, profile: { ...base, eyeModelThreshold: null, trueDepth }, warnings };
}

/**
 * Per-eye levels, open-eye noise and natural-blink size. Returns null when the frames carry no
 * per-eye values, or when neither eye separates on its own (the mean levels are then used).
 */
function perEyeCalibration(
  lookFrames: FaceFeatures[],
  b: TdCalibBuffer,
  mean: TrueDepthCalibration,
): { left: TdEyeCalibration; right: TdEyeCalibration } | null {
  const look = lookFrames.filter(
    (f): f is FaceFeatures & { eyeClosureL: number; eyeClosureR: number } =>
      f.faceFound && f.eyeClosureL != null && f.eyeClosureR != null,
  );
  if (look.length < T.CALIBRATION_MIN_FRAMES || b.eyesClosedL.length < T.TD_CALIB_MIN_STEP_FRAMES) {
    return null;
  }
  const one = (openVals: number[], closedVals: number[]): TdEyeCalibration => {
    const open = median(openVals);
    const closed = median(closedVals);
    const usable = closed > percentile(openVals, SEPARATION_QUANTILE);
    const noise = usable
      ? (1.4826 * median(openVals.map((v) => Math.abs(v - open)))) / (closed - open)
      : null;
    return {
      open: round3(open),
      closed: round3(closed),
      blinkAmp: null,
      noise: noise == null ? null : round3(noise),
      usable,
    };
  };
  const left = one(
    look.map((f) => f.eyeClosureL),
    b.eyesClosedL,
  );
  const right = one(
    look.map((f) => f.eyeClosureR),
    b.eyesClosedR,
  );
  if (!left.usable && !right.usable) return null;
  // Natural blinks in the look-ahead, found by the drive's own blink detector.
  const sim = createTdAdaptiveState();
  const cal: TrueDepthCalibration = { ...mean, left, right };
  for (const f of look) stepTdAdaptive(sim, f.t, f.eyeClosureL, f.eyeClosureR, cal);
  const size = (amps: number[], c: TdEyeCalibration) => {
    if (!c.usable || !amps.length) return null;
    const span = c.closed - c.open;
    return round3(Math.min(span, Math.max(0.3 * span, median(amps))));
  };
  left.blinkAmp = size(sim.L.amps, left);
  right.blinkAmp = size(sim.R.amps, right);
  return { left, right };
}

/** Upper quartile: above everyday blinks / speech in the look-ahead step. */
const SEPARATION_QUANTILE = 0.75;

const round3 = (x: number) => Math.round(x * 1000) / 1000;
