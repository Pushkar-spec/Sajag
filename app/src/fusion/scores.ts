/**
 * Fatigue score F, Driving score D and Driver Risk Score R (docs/SCORING_AND_ALERTS.md §4–6).
 * Deterministic and pure. Must never play audio or decide UI; the ladder consumes these numbers.
 */
import * as T from '../config/thresholds';

export interface FatigueInputs {
  perclos: number; // 0–1 over 60 s
  longBlinks5min: number;
  yawns5min: number;
  nods5min: number;
  /** Current look-away / face-lost duration while moving, ms (0 if none). */
  distractionMs: number;
  /** Session time of the most recent microsleep, or null. */
  lastMicrosleepT: number | null;
  t: number;
}

export function distractionScore(ms: number): number {
  if (ms < T.F_DISTRACTION_START_MS) return 0;
  const k = Math.min(
    1,
    (ms - T.F_DISTRACTION_START_MS) / (T.F_DISTRACTION_FULL_MS - T.F_DISTRACTION_START_MS),
  );
  return T.F_DISTRACTION_START + k * (T.F_DISTRACTION_FULL - T.F_DISTRACTION_START);
}

export function fatigueScore(i: FatigueInputs): number {
  const perclosN = Math.min(1, i.perclos / T.PERCLOS_SEVERE);
  const blinkN = Math.min(1, i.longBlinks5min / T.F_LONG_BLINKS_FULL);
  const yawnN = Math.min(1, i.yawns5min / T.F_YAWNS_FULL);
  const nodN = Math.min(1, i.nods5min / T.F_NODS_FULL);
  const fatigue =
    100 * (T.F_W_PERCLOS * perclosN + T.F_W_LONG_BLINK * blinkN + T.F_W_YAWN * yawnN + T.F_W_NOD * nodN);
  let f = Math.max(fatigue, distractionScore(i.distractionMs));
  if (i.lastMicrosleepT != null && i.t - i.lastMicrosleepT <= T.F_MICROSLEEP_HOLD_MS) {
    f = Math.max(f, T.F_MICROSLEEP_FLOOR);
  }
  return Math.min(100, f);
}

/** Decaying sum of driving-event points (half-life 60 s), capped at 100. */
export class DrivingScore {
  private items: { t: number; points: number }[] = [];
  add(t: number, points: number) {
    if (points > 0) this.items.push({ t, points });
  }
  value(t: number): number {
    // Drop items that have decayed below 0.1 point.
    this.items = this.items.filter((i) => i.points * 0.5 ** ((t - i.t) / T.DRIVING_HALF_LIFE_MS) > 0.1);
    const sum = this.items.reduce(
      (a, i) => a + i.points * 0.5 ** (Math.max(0, t - i.t) / T.DRIVING_HALF_LIFE_MS),
      0,
    );
    return Math.min(100, sum);
  }
}

export function isNight(localHour: number): boolean {
  return localHour >= T.NIGHT_START_HOUR || localHour < T.NIGHT_END_HOUR;
}

/** The existing night and long-trip factors (§6). The ONE place they are defined. */
export function nightFactor(night: boolean): number {
  return night ? T.NIGHT_FACTOR : 1;
}
export function longTripFactor(drivingMs: number | null): number {
  return (drivingMs ?? 0) > T.LONG_TRIP_MS ? T.LONG_TRIP_FACTOR : 1;
}

/** R from F, D and an already-combined context multiplier (never below 1: context cannot lower risk). */
export function riskScoreWithMultiplier(F: number, D: number, multiplier: number): number {
  const r0 = Math.max(F, D) + T.R_MIN_WEIGHT * Math.min(F, D);
  return Math.min(100, r0 * Math.max(1, multiplier));
}

export function riskScore(F: number, D: number, opts: { night?: boolean; drivingMs?: number } = {}): number {
  return riskScoreWithMultiplier(F, D, nightFactor(!!opts.night) * longTripFactor(opts.drivingMs ?? 0));
}

/** Tracks "F ≥ 40 AND D ≥ 30 at any point in the last 30 s". */
export class Agreement {
  private lastAgreeT: number | null = null;
  update(t: number, F: number, D: number): boolean {
    if (F >= T.AGREE_F && D >= T.AGREE_D) this.lastAgreeT = t;
    return this.lastAgreeT != null && t - this.lastAgreeT <= T.AGREE_WINDOW_MS;
  }
}
