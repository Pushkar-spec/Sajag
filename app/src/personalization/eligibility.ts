/**
 * Learning-eligibility gates for the personal baseline (spec §4.4). A sample may update a
 * metric only if every gate passes. Pure functions: they return a reason when they refuse,
 * so diagnostics can show why a trip did not count.
 *
 * Must never relax a gate to "get more data": a bad baseline is worse than none.
 */
import { intelligenceConfig } from '../config/intelligence';
import * as T from '../config/thresholds';
import type { CalibrationProfile, FaceFeatures } from '../types';

const P = intelligenceConfig.personalization;

export type Gate = { ok: true } | { ok: false; reason: string };
const OK: Gate = { ok: true };
const no = (reason: string): Gate => ({ ok: false, reason });

/** Trip-level conditions shared by every metric. */
export interface TripGateInput {
  optedIn: boolean;
  driverConfirmed: boolean;
  replay: boolean;
  calibrationQuality: CalibrationProfile['quality'];
  /** Phone mount moved during the trip (gravity direction changed). */
  remountDetected: boolean;
}

export function tripGate(i: TripGateInput): Gate {
  if (!i.optedIn) return no('not_opted_in');
  if (!i.driverConfirmed) return no('driver_not_confirmed');
  if (i.replay) return no('replay_source');
  if (i.calibrationQuality !== 'good') return no('calibration_not_good');
  if (i.remountDetected) return no('phone_remounted');
  return OK;
}

/** What the face detector is doing right now (from FaceState, read-only). */
export interface FaceEpisodeFlags {
  inClosure: boolean;
  inYawn: boolean;
  inNod: boolean;
  inLookAway: boolean;
  inFaceLost: boolean;
}

/** Open-eye EAR and head-pose samples: a clear, frontal, open-eyed frame outside every episode. */
export function openEyeFrameGate(
  f: FaceFeatures,
  flags: FaceEpisodeFlags,
  profile: Pick<CalibrationProfile, 'earClosedThreshold' | 'neutralYawDeg' | 'neutralPitchDeg'>,
): Gate {
  if (!f.faceFound) return no('no_face');
  if (!Number.isFinite(f.ear) || f.ear <= 0) return no('invalid_ear');
  if (flags.inClosure || flags.inYawn || flags.inNod || flags.inLookAway || flags.inFaceLost)
    return no('in_episode');
  if (f.ear < profile.earClosedThreshold * P.openEyeMarginRatio) return no('eyes_not_clearly_open');
  if (Math.abs(f.yawDeg - profile.neutralYawDeg) > P.frontalMaxDeg) return no('not_frontal');
  if (Math.abs(f.pitchDeg - profile.neutralPitchDeg) > P.frontalMaxDeg) return no('not_frontal');
  return OK;
}

/**
 * A finished eye closure may join the NORMAL blink baseline only if it was a normal blink:
 * a long blink (≥ LONG_BLINK_MS) or a microsleep never becomes "normal".
 */
export function blinkGate(durationMs: number, faceVisibleThroughout: boolean): Gate {
  if (!faceVisibleThroughout) return no('face_lost_during_blink');
  if (!Number.isFinite(durationMs) || durationMs < P.minBlinkMs) return no('too_short');
  if (durationMs >= T.LONG_BLINK_MS) return no('long_blink_excluded');
  return OK;
}

export interface MotionGateInput {
  forwardLearned: boolean;
  speedKmh: number | null;
  /** Peak |a_up| during the episode: a pothole or speed breaker shakes the phone vertically. */
  maxUpG: number;
}

/** Braking / acceleration / cornering episodes: known axes, moving, no pothole. */
export function motionEpisodeGate(i: MotionGateInput): Gate {
  if (!i.forwardLearned) return no('axis_not_learned');
  if (i.speedKmh == null) return no('no_speed');
  if (i.speedKmh < P.motionMinSpeedKmh) return no('too_slow');
  if (i.maxUpG >= T.POTHOLE_UP_G) return no('pothole_rejected');
  return OK;
}
