/**
 * Who is driving (Patil, 11 Dec 2026). Pure helpers used by DriveSession:
 *  - recogniseDriver: match this face to a driver stored on the phone, by face code (128 numbers
 *    from the face recognition network, FaceIdModel.ts) and, when no code is available, by face
 *    proportions (faceSignature.ts);
 *  - isDifferentDriver + DriverWatch: the background check during the trip (every ~12 s, two
 *    "different person" results in a row = the driver has changed);
 *  - SavedCalibration: a recognised driver starts with their stored eye and mouth calibration
 *    instead of the 10 s calibration; a new driver's calibration is refined from each 5-minute
 *    window of driving until one hour is learned, within a band around the first calibration.
 * Everything stays on the phone; nothing here is uploaded.
 */
import * as T from '../config/thresholds';
import { closedEyeThreshold } from '../calibration/calibrator';
import { clamp, median, percentile } from '../lib/math';
import type { CalibrationProfile, FaceFeatures, PersonalBaselineProfile, SavedCalibration } from '../types';
import { faceIdDistance } from '../pipeline/face/FaceIdModel';
import { SIGNATURE, signatureDistance } from './faceSignature';

/** What we know about the face in front of the camera right now. */
export interface FaceIdentity {
  /** Mean face code of a few frames (null: face model not ready or failed). */
  code: number[] | null;
  /** Face proportions over recent frames (null: too few frontal frames). */
  signature: number[] | null;
}

export interface Recognition {
  profile: PersonalBaselineProfile;
  /** 'face': matched by face code; 'shape': by face proportions only (less reliable). */
  by: 'face' | 'shape';
  distance: number;
  /** Clear match: matched by face code and no other stored driver is nearly as close. */
  sure: boolean;
}

/** Element-wise mean of face codes; null when there are none. */
export function meanCode(codes: number[][]): number[] | null {
  if (codes.length === 0) return null;
  const n = codes[0].length;
  if (!codes.every((c) => c.length === n)) return null;
  const out = new Array<number>(n).fill(0);
  for (const c of codes) for (let i = 0; i < n; i++) out[i] += c[i] / codes.length;
  return out;
}

/** Running average of a stored face code with a new one (count capped so it keeps adapting). */
export function updateDescriptor(
  prev: { version: 1; v: number[]; n: number } | undefined,
  code: number[],
): { version: 1; v: number[]; n: number } {
  if (!prev || prev.v.length !== code.length) return { version: 1, v: [...code], n: 1 };
  const n = Math.min(prev.n, T.FACE_ID_MAX_COUNT - 1);
  return { version: 1, v: prev.v.map((x, i) => (x * n + code[i]) / (n + 1)), n: n + 1 };
}

/**
 * The stored driver this face belongs to, or null. Face code first: a profile with a stored code
 * is judged by code only. Profiles without one (enrolled before face codes existed) fall back to
 * face proportions, which never count as a sure match.
 */
export function recogniseDriver(id: FaceIdentity, profiles: PersonalBaselineProfile[]): Recognition | null {
  if (id.code) {
    const ranked = profiles
      .filter((p) => p.faceDescriptor)
      .map((p) => ({ profile: p, distance: faceIdDistance(id.code!, p.faceDescriptor!.v) }))
      .sort((a, b) => a.distance - b.distance);
    const [best, second] = ranked;
    if (best && best.distance <= T.FACE_ID_MATCH_DIST) {
      const sure = !second || second.distance - best.distance >= T.FACE_ID_AMBIGUOUS_GAP;
      return { ...best, by: 'face', sure };
    }
  }
  if (id.signature) {
    // With a face code, only drivers who have no code yet can be matched by proportions.
    const pool = profiles.filter((p) => p.faceSignature && !(id.code && p.faceDescriptor));
    let best: { profile: PersonalBaselineProfile; distance: number } | null = null;
    for (const p of pool) {
      const d = signatureDistance(id.signature, p.faceSignature!.v);
      if (!best || d < best.distance) best = { profile: p, distance: d };
    }
    if (best && best.distance <= SIGNATURE.matchThreshold) return { ...best, by: 'shape', sure: false };
  }
  return null;
}

/**
 * Is the face now a different person from the reference (the current driver)? true / false, or
 * null when it cannot be told (no comparable measurement). Face code when both sides have one,
 * else face proportions with twice the recognition threshold (proportions are noisier).
 */
export function isDifferentDriver(ref: FaceIdentity, now: FaceIdentity): boolean | null {
  if (ref.code && now.code) return faceIdDistance(ref.code, now.code) > T.FACE_ID_SWITCH_DIST;
  if (ref.signature && now.signature)
    return signatureDistance(ref.signature, now.signature) > 2 * SIGNATURE.matchThreshold;
  return null;
}

/** Counts "different person" checks in a row; a "same person" result resets it. */
export class DriverWatch {
  private misses = 0;
  /** Returns true when the driver change is confirmed (then the count restarts). */
  step(different: boolean | null): boolean {
    if (different === null) return false;
    this.misses = different ? this.misses + 1 : 0;
    if (this.misses >= T.DRIVER_SWITCH_CONFIRMATIONS) {
      this.misses = 0;
      return true;
    }
    return false;
  }
  reset() {
    this.misses = 0;
  }
  get pending() {
    return this.misses;
  }
}

/** A fresh 10 s calibration as the start of a driver's saved calibration. */
export function toSaved(cal: CalibrationProfile, now = new Date()): SavedCalibration {
  return {
    version: 1,
    earOpen: cal.earOpen,
    earClosedThreshold: cal.earClosedThreshold,
    marClosed: cal.marClosed,
    eyeModelThreshold: cal.eyeModelThreshold ?? null,
    baseEarOpen: cal.earOpen,
    baseMarClosed: cal.marClosed,
    learnedMs: 0,
    updatedAt: now.toISOString(),
  };
}

/**
 * Today's calibration for a recognised driver: their saved eye and mouth values, with today's
 * head pose and phone mount (measured in the first seconds, which the 10 s calibration skips).
 */
export function fromSaved(saved: SavedCalibration, today: CalibrationProfile): CalibrationProfile {
  return {
    ...today,
    earOpen: saved.earOpen,
    earClosedThreshold: saved.earClosedThreshold,
    marClosed: saved.marClosed,
    eyeModelThreshold: saved.eyeModelThreshold,
  };
}

/** Eye and mouth measurements collected over one refinement window. */
export class RefineWindow {
  startT: number | null = null;
  ear: number[] = [];
  mar: number[] = [];
  /** A warning above "low" happened in this window: it is not learned (could be drowsy eyes). */
  tainted = false;

  /** Frontal face frames near the calibrated pose only (a turned head measures a narrower eye). */
  add(f: FaceFeatures, cal: Pick<CalibrationProfile, 'neutralYawDeg' | 'neutralPitchDeg'>) {
    this.startT ??= f.t;
    if (!f.faceFound) return;
    if (Math.abs(f.yawDeg - cal.neutralYawDeg) > T.FACE_ID_MAX_POSE_DEG) return;
    if (Math.abs(f.pitchDeg - cal.neutralPitchDeg) > T.FACE_ID_MAX_POSE_DEG) return;
    this.ear.push(f.ear);
    this.mar.push(f.mar);
  }

  /** The window has run its full length. */
  full(t: number) {
    return this.startT != null && t - this.startT >= T.CAL_REFINE_WINDOW_MS;
  }

  reset() {
    this.startT = null;
    this.ear = [];
    this.mar = [];
    this.tainted = false;
  }
}

/**
 * Folds one 5-minute window into the saved calibration: a time-weighted average (the 10 s
 * calibration weighs as CAL_REFINE_CAL_WEIGHT_MS of driving), kept within ±15 % EAR / ±0.05 MAR
 * of the first calibration. Returns the input unchanged when the window is unusable (warnings,
 * too few frontal frames) or the driver already has an hour learned.
 */
export function refineSaved(
  saved: SavedCalibration,
  w: { ear: number[]; mar: number[]; ms: number; tainted: boolean },
  now = new Date(),
): SavedCalibration {
  if (saved.learnedMs >= T.CAL_REFINE_MAX_MS || w.tainted || w.ear.length < T.CAL_REFINE_MIN_FRAMES)
    return saved;
  // Same statistics as the 10 s calibration: open eye = 80th percentile, resting mouth = median.
  const earW = percentile(w.ear, T.CALIBRATION_EAR_OPEN_PERCENTILE);
  const marW = median(w.mar);
  if (!Number.isFinite(earW) || !Number.isFinite(marW)) return saved;
  const ms = Math.min(w.ms, T.CAL_REFINE_MAX_MS - saved.learnedMs);
  const old = T.CAL_REFINE_CAL_WEIGHT_MS + saved.learnedMs;
  const earOpen = clamp(
    (saved.earOpen * old + earW * ms) / (old + ms),
    saved.baseEarOpen * (1 - T.CAL_REFINE_EAR_BAND),
    saved.baseEarOpen * (1 + T.CAL_REFINE_EAR_BAND),
  );
  const marClosed = clamp(
    (saved.marClosed * old + marW * ms) / (old + ms),
    saved.baseMarClosed - T.CAL_REFINE_MAR_BAND,
    saved.baseMarClosed + T.CAL_REFINE_MAR_BAND,
  );
  return {
    ...saved,
    earOpen,
    earClosedThreshold: closedEyeThreshold(earOpen),
    marClosed,
    learnedMs: saved.learnedMs + ms,
    updatedAt: now.toISOString(),
  };
}
