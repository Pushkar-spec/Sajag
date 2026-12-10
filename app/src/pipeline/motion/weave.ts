/**
 * Lane weaving: a drowsy-driving sign from the motion sensors, for when the camera sees poorly
 * (night, glare). At WEAVE_MIN_KMH or more, counts consecutive side-to-side half-swings of the
 * low-passed lateral acceleration, each WEAVE_MIN_G–WEAVE_MAX_G and WEAVE_SWING_MIN_MS–MAX_MS
 * long. WEAVE_MIN_SWINGS of them within WEAVE_WINDOW_MS is one weaving episode. Anything that is
 * not a clean half-swing (a long curve, a sharp turn, a tiny wobble) restarts the count.
 *
 * Experimental: the numbers need tuning on a real drive (as a passenger). Pure detector.
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { DetectorEvent } from '../../types';

export interface WeaveState {
  sign: -1 | 0 | 1;
  swingStart: number | null;
  swingPeak: number;
  swings: number[];
  lastWeaveT: number;
}

export const createWeaveState = (): WeaveState => ({
  sign: 0,
  swingStart: null,
  swingPeak: 0,
  swings: [],
  lastWeaveT: -Infinity,
});

function reset(s: WeaveState) {
  s.sign = 0;
  s.swingStart = null;
  s.swingPeak = 0;
  s.swings = [];
}

/** Feeds one low-passed lateral sample (g). Returns a lane_weave event or null. */
export function stepWeave(
  s: WeaveState,
  t: number,
  latG: number,
  speedKmh: number | null,
  newId: () => string = uuid,
): DetectorEvent | null {
  if ((speedKmh ?? 0) < T.WEAVE_MIN_KMH) {
    reset(s);
    return null;
  }
  const sign: -1 | 0 | 1 = latG > T.WEAVE_ZERO_BAND_G ? 1 : latG < -T.WEAVE_ZERO_BAND_G ? -1 : 0;
  if (sign === 0 || sign === s.sign) {
    if (s.sign !== 0) s.swingPeak = Math.max(s.swingPeak, Math.abs(latG));
    // A swing that goes on too long is a curve, not weaving.
    if (s.swingStart != null && t - s.swingStart > T.WEAVE_SWING_MAX_MS) {
      s.swings = [];
      s.swingStart = t;
      s.swingPeak = Math.abs(latG);
    }
    return null;
  }
  // The sign flipped: close the previous half-swing.
  if (s.swingStart != null && s.sign !== 0) {
    const dur = t - s.swingStart;
    const ok =
      s.swingPeak >= T.WEAVE_MIN_G &&
      s.swingPeak <= T.WEAVE_MAX_G &&
      dur >= T.WEAVE_SWING_MIN_MS &&
      dur <= T.WEAVE_SWING_MAX_MS;
    if (ok) s.swings.push(t);
    else s.swings = [];
  }
  s.sign = sign;
  s.swingStart = t;
  s.swingPeak = Math.abs(latG);
  s.swings = s.swings.filter((x) => t - x <= T.WEAVE_WINDOW_MS);
  if (s.swings.length >= T.WEAVE_MIN_SWINGS && t - s.lastWeaveT >= T.WEAVE_COOLDOWN_MS) {
    const first = s.swings[0];
    const n = s.swings.length;
    s.lastWeaveT = t;
    s.swings = [];
    return {
      id: newId(),
      type: 'lane_weave',
      t: first,
      durationMs: Math.round(t - first),
      severity: 0.4,
      peakValue: n,
      final: true,
    };
  }
  return null;
}
