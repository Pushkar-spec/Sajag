/**
 * Rash driving: a pattern rule over the driving events (problem statement: "rash driving").
 * Three harsh events (brake, acceleration, sharp turn, swerve; rule or model) within 2 minutes,
 * or two while speeding, or one swerve while speeding, is one rash-driving episode.
 * Pure: no sensor, DOM, audio or network access; never decides alert levels.
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { DetectorEvent, EventType } from '../../types';

const HARSH = new Set<EventType>(['harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve']);

export interface RashState {
  times: number[];
  lastRashT: number;
}

export const createRashState = (): RashState => ({ times: [], lastRashT: -Infinity });

/**
 * Feeds one final driving event (its end time `t`). `speeding` = a speeding episode is active.
 * Returns a rash_driving event when the pattern is met (at most once per RASH_COOLDOWN_MS).
 */
export function noteDrivingEvent(
  s: RashState,
  t: number,
  type: EventType,
  speeding: boolean,
  newId: () => string = uuid,
): DetectorEvent | null {
  if (!HARSH.has(type)) return null;
  s.times = s.times.filter((x) => t - x <= T.RASH_WINDOW_MS);
  s.times.push(t);
  if (t - s.lastRashT < T.RASH_COOLDOWN_MS) return null;
  const n = s.times.length;
  const rash =
    n >= T.RASH_MIN_EVENTS ||
    (speeding && n >= T.RASH_MIN_EVENTS_SPEEDING) ||
    (speeding && type === 'swerve');
  if (!rash) return null;
  s.lastRashT = t;
  const first = s.times[0];
  s.times = [];
  return {
    id: newId(),
    type: 'rash_driving',
    t: first,
    durationMs: Math.round(t - first),
    severity: Math.min(1, n / (2 * T.RASH_MIN_EVENTS)) * 0.5 + (speeding ? 0.5 : 0.25),
    peakValue: n,
    final: true,
  };
}
