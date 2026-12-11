/**
 * TrueDepth eye-closure decision with signal conditioning, for dim light.
 *
 * Problem it solves (device test, 11 Dec 2026): in low (not dark) light ARKit keeps tracking, but
 * its eyeBlink coefficients get noisier and drift, so one fixed cut-off from calibration flickers
 * (false short closures) or drifts past the driver's open level (false PERCLOS, missed closures).
 *
 * What it does, per TrueDepth frame:
 *   1. Median of the last TD_EYE_MEDIAN_FRAMES raw values: removes single-frame spikes
 *      (at 60 Hz, 3 frames ≈ 33 ms extra delay; the 1 s / 2 s episode rules are unaffected).
 *   2. Open level that follows the light: once a second, the median of the last
 *      TD_BASELINE_WINDOW_MS of tracked values (eyes are open most of the time, so the median is
 *      the current open level). It may fall freely but rise at most TD_BASELINE_MAX_SHIFT of the
 *      way from the calibrated open level to the calibrated closed level, so long closures in a
 *      drowsy driver can never drag the baseline up far enough to hide closures.
 *   3. Hysteresis: closed at ≥ open + TD_EYE_CLOSED_FRACTION·span (PERCLOS P80), and stays closed
 *      until the value drops below open + TD_EYE_REOPEN_FRACTION·span.
 * The closed level itself comes from the guided calibration (it cannot be observed passively),
 * so calibrate in the same light as the drive.
 *
 * Pure: state passed in, no clock, no DOM. Never decides alerts.
 */
import * as T from '../../config/thresholds';
import { median } from '../../lib/math';
import type { TrueDepthCalibration } from '../../types';

export interface TdEyeState {
  raw: number[];
  /** Filtered values with their times, for the rolling open level. */
  histT: number[];
  histV: number[];
  openLevel: number | null;
  lastBaselineT: number;
  closed: boolean;
  /** Last cut-offs used (debug panel / monitor). */
  closeCut: number | null;
  reopenCut: number | null;
  value: number | null;
}

export const createTdEyeState = (): TdEyeState => ({
  raw: [],
  histT: [],
  histV: [],
  openLevel: null,
  lastBaselineT: -Infinity,
  closed: false,
  closeCut: null,
  reopenCut: null,
  value: null,
});

/** The frame had no usable eye value (face not tracked): keep history, forget the spike filter. */
export function tdEyeGap(s: TdEyeState) {
  s.raw = [];
  s.value = null;
}

/** One tracked TrueDepth frame → eyes closed? */
export function stepTdEye(s: TdEyeState, t: number, eyeClosure: number, cal: TrueDepthCalibration): boolean {
  // 1. Spike filter.
  s.raw.push(eyeClosure);
  if (s.raw.length > T.TD_EYE_MEDIAN_FRAMES) s.raw.shift();
  const v = median(s.raw);
  s.value = v;

  // 2. Rolling open level.
  s.histT.push(t);
  s.histV.push(v);
  while (s.histT.length && s.histT[0] < t - T.TD_BASELINE_WINDOW_MS) {
    s.histT.shift();
    s.histV.shift();
  }
  const span = Math.max(1e-6, cal.blinkClosed - cal.blinkOpen);
  if (t - s.lastBaselineT >= T.TD_BASELINE_UPDATE_MS) {
    s.lastBaselineT = t;
    const covered =
      s.histT.length > 1 && s.histT[s.histT.length - 1] - s.histT[0] >= T.TD_BASELINE_WINDOW_MS / 2;
    if (covered) {
      const ceiling = cal.blinkOpen + T.TD_BASELINE_MAX_SHIFT * span;
      s.openLevel = Math.min(median(s.histV), ceiling);
    }
  }
  const open = s.openLevel ?? cal.blinkOpen;
  const liveSpan = Math.max(1e-6, cal.blinkClosed - open);

  // 3. Hysteresis.
  s.closeCut = open + T.TD_EYE_CLOSED_FRACTION * liveSpan;
  s.reopenCut = open + T.TD_EYE_REOPEN_FRACTION * liveSpan;
  s.closed = s.closed ? v >= s.reopenCut : v >= s.closeCut;
  return s.closed;
}
