/**
 * Harsh braking and rapid acceleration from the change in speed (Patil, 12 Dec 2026): GPS speed,
 * or the demo speed slider on the drive screen. A second source next to the motion sensor, which
 * a laptop or a loose phone may not have. Same g thresholds as the motion rules
 * (HARSH_BRAKE_G, RAPID_ACCEL_G); the speed change is measured over SPEED_CHANGE_MIN_MS to
 * SPEED_CHANGE_MAX_MS, so one noisy fix cannot fire it.
 *
 * Pure detector: no sensor, DOM, audio or network access.
 */
import * as T from '../../config/thresholds';
import type { DetectorEvent } from '../../types';
import { severityScale } from '../motion/events';

export interface SpeedChangeState {
  history: { t: number; kmh: number }[];
  lastT: { harsh_brake: number; rapid_accel: number };
}

export function createSpeedChangeState(): SpeedChangeState {
  return { history: [], lastT: { harsh_brake: -Infinity, rapid_accel: -Infinity } };
}

const KMH_PER_S_PER_G = 9.81 * 3.6;

/** Feeds one speed reading (null = unknown: forgets the history). Returns final events. */
export function stepSpeedChange(
  s: SpeedChangeState,
  t: number,
  kmh: number | null,
  newId: () => string,
): DetectorEvent[] {
  if (kmh == null || !Number.isFinite(kmh)) {
    s.history = [];
    return [];
  }
  s.history = s.history.filter((h) => t - h.t <= T.SPEED_CHANGE_MAX_MS);
  // Every reading in the window at least SPEED_CHANGE_MIN_MS old is a reference; the strongest
  // change wins (a 1 Hz GPS step and a quick slider drag both show up).
  const refs = s.history.filter((h) => t - h.t >= T.SPEED_CHANGE_MIN_MS);
  s.history.push({ t, kmh });
  if (refs.length === 0) return [];
  const gOf = (h: { t: number; kmh: number }) => (kmh - h.kmh) / ((t - h.t) / 1000) / KMH_PER_S_PER_G;
  const brakeRef = refs.reduce((a, b) => (gOf(b) < gOf(a) ? b : a));
  const accelRef = refs.reduce((a, b) => (gOf(b) > gOf(a) ? b : a));
  const type =
    gOf(brakeRef) <= T.HARSH_BRAKE_G
      ? 'harsh_brake'
      : gOf(accelRef) >= T.RAPID_ACCEL_G
        ? 'rapid_accel'
        : null;
  if (!type || t - s.lastT[type] < T.SPEED_CHANGE_COOLDOWN_MS) return [];
  const ref = type === 'harsh_brake' ? brakeRef : accelRef;
  const g = gOf(ref);
  s.lastT[type] = t;
  // One change, one event: start again from this reading.
  s.history = [{ t, kmh }];
  const threshold = type === 'harsh_brake' ? T.HARSH_BRAKE_G : T.RAPID_ACCEL_G;
  return [
    {
      id: newId(),
      type,
      t: ref.t,
      durationMs: Math.round(t - ref.t),
      severity: severityScale(g, threshold) / T.SEVERITY_MAX_SCALE,
      peakValue: Math.round(g * 1000) / 1000,
      final: true,
    },
  ];
}
