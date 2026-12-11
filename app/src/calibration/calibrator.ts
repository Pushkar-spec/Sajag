/**
 * 10-second personal calibration (docs/SCORING_AND_ALERTS.md §1).
 * Collects face features, gravity and speed while the car is still and the driver looks ahead,
 * then builds a CalibrationProfile, or reports why it failed so the UI can give a voice hint.
 * Pure: samples are pushed in, nothing is read from devices here.
 */
import * as T from '../config/thresholds';
import { clamp, mean, median, normalize, norm, percentile, std } from '../lib/math';
import type { CalibrationProfile, FaceFeatures, GeoSample, Vec3 } from '../types';

export interface CalibrationBuffer {
  startT: number | null;
  frames: FaceFeatures[];
  accG: Vec3[];
  speeds: number[];
}

export const createCalibrationBuffer = (): CalibrationBuffer => ({
  startT: null,
  frames: [],
  accG: [],
  speeds: [],
});

export function addFrame(b: CalibrationBuffer, f: FaceFeatures) {
  if (b.startT == null) b.startT = f.t;
  b.frames.push(f);
}
export function addMotion(b: CalibrationBuffer, accG: Vec3) {
  b.accG.push(accG);
}
export function addSpeed(b: CalibrationBuffer, speedKmh: number | null) {
  if (speedKmh != null) b.speeds.push(speedKmh);
}
/**
 * GPS sample during calibration. A simulated speed (Settings → simulate speed, parked desk demos)
 * is skipped: the car is really still, so it must not trigger "please stop the car".
 */
export function addGeo(b: CalibrationBuffer, g: Pick<GeoSample, 'speedKmh' | 'simulated'>) {
  if (!g.simulated) addSpeed(b, g.speedKmh);
}

export function progress(b: CalibrationBuffer, t: number): number {
  return b.startT == null ? 0 : clamp((t - b.startT) / T.CALIBRATION_DURATION_MS, 0, 1);
}

/**
 * Personal operating point of the eye-state model from the calibration's (open-eye) frames:
 * max(base, 95th percentile of p_closed + 0.05). Returns null when there are too few model
 * outputs, or when the model reads this driver's open eyes as closed (threshold above the cap),
 * in which case the model stays off for the trip. Mirrors `calibrated()` in ml/eye_yawn/train.py.
 */
export function personalEyeThreshold(pClosed: number[]): number | null {
  if (pClosed.length < T.EYE_MODEL_MIN_CALIB_FRAMES) return null;
  const t = Math.max(
    T.EYE_MODEL_BASE_THRESHOLD,
    percentile(pClosed, T.EYE_MODEL_CALIB_QUANTILE) + T.EYE_MODEL_CALIB_MARGIN,
  );
  return t > T.EYE_MODEL_MAX_THRESHOLD ? null : Math.round(t * 1000) / 1000;
}

export type CalibrationResult =
  | { ok: true; profile: CalibrationProfile; warnings: string[] }
  | { ok: false; quality: Exclude<CalibrationProfile['quality'], 'good'>; hint: string };

/** Default "up" when the device reports no motion sensor (desktop / replay without sensors). */
export const DEFAULT_GRAVITY: Vec3 = [0, 1, 0];

export interface CalibrationOptions {
  /** Replay sessions may start mid-drive: skip the "car must be still" gates. */
  ignoreMotionGates?: boolean;
}

export function finishCalibration(
  b: CalibrationBuffer,
  now = new Date(),
  opts: CalibrationOptions = {},
): CalibrationResult {
  const faces = b.frames.filter((f) => f.faceFound);
  const faceRatio = b.frames.length ? faces.length / b.frames.length : 0;
  if (b.frames.length < T.CALIBRATION_MIN_FRAMES || faceRatio < T.CALIBRATION_MIN_FACE_RATIO) {
    return { ok: false, quality: 'no_face', hint: 'Please face the road and keep your face in view.' };
  }
  if (!opts.ignoreMotionGates && b.speeds.length && Math.max(...b.speeds) >= T.CALIBRATION_MAX_SPEED_KMH) {
    return { ok: false, quality: 'moving', hint: 'Please stop the car to calibrate.' };
  }
  const warnings: string[] = [];
  let gravity: Vec3 = DEFAULT_GRAVITY;
  if (b.accG.length >= 10) {
    const mags = b.accG.map(norm);
    if (!opts.ignoreMotionGates && std(mags) > T.CALIBRATION_MAX_ACC_STD_MS2) {
      return { ok: false, quality: 'moving', hint: 'Please keep the phone still in its mount.' };
    }
    gravity = normalize([
      mean(b.accG.map((a) => a[0])),
      mean(b.accG.map((a) => a[1])),
      mean(b.accG.map((a) => a[2])),
    ]);
  } else {
    warnings.push('No motion sensor data: driving events assume an upright portrait mount.');
  }

  const pClosed = faces.flatMap((f) => (f.pEyesClosed == null ? [] : [f.pEyesClosed]));
  const eyeModelThreshold = personalEyeThreshold(pClosed);
  if (eyeModelThreshold == null && pClosed.length >= T.EYE_MODEL_MIN_CALIB_FRAMES) {
    warnings.push(
      'AI eye check is off for this trip (it misread your open eyes); the eye-closure rule still works.',
    );
  }

  // TrueDepth frames carry ARKit coefficients instead of EAR / MAR (both NaN): their eye and
  // jaw cut-offs come from calibration/trueDepthCalibration.ts, so the EAR fields stay NaN.
  const trueDepth = faces.every((f) => f.source === 'truedepth');
  const earOpen = trueDepth
    ? NaN
    : percentile(
        faces.map((f) => f.ear),
        T.CALIBRATION_EAR_OPEN_PERCENTILE,
      );
  return {
    ok: true,
    warnings,
    profile: {
      createdAt: now.toISOString(),
      earOpen,
      earClosedThreshold: trueDepth ? NaN : closedEyeThreshold(earOpen),
      marClosed: trueDepth ? NaN : median(faces.map((f) => f.mar)),
      neutralYawDeg: median(faces.map((f) => f.yawDeg)),
      neutralPitchDeg: median(faces.map((f) => f.pitchDeg)),
      neutralRollDeg: median(faces.map((f) => f.rollDeg)),
      gravityPhone: gravity,
      forwardPhone: null,
      eyeModelThreshold,
      quality: 'good',
    },
  };
}

/**
 * Closed-eye cut-off for an open-eye EAR: a fixed share of the driver's own open eye, so narrow
 * and wide eyes are judged alike. The floor and ceiling only catch a broken measurement.
 */
export function closedEyeThreshold(earOpen: number): number {
  return clamp(
    T.CALIBRATION_EAR_CLOSED_RATIO * earOpen,
    T.CALIBRATION_EAR_CLOSED_MIN,
    T.CALIBRATION_EAR_CLOSED_MAX,
  );
}
