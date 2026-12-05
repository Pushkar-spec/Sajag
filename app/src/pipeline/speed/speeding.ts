/**
 * Speeding detector (docs/SCORING_AND_ALERTS.md §5): GPS speed above the road limit × 1.10
 * for ≥ 5 s. While it lasts, the same event id is re-emitted every 5 s with the updated
 * duration, and each refresh adds 10 driving points per 10% over the limit.
 * Pure: the limit is looked up elsewhere and passed in.
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { DetectorEvent } from '../../types';

export interface SpeedingState {
  overSince: number | null;
  id: string | null;
  lastRefresh: number;
  peakPct: number;
  emitted: boolean;
}

export const createSpeedingState = (): SpeedingState => ({
  overSince: null,
  id: null,
  lastRefresh: 0,
  peakPct: 0,
  emitted: false,
});

export interface SpeedingOutput {
  events: DetectorEvent[];
  /** Driving-score points to add now (0 if no refresh happened). */
  points: number;
}

export function stepSpeeding(
  s: SpeedingState,
  t: number,
  speedKmh: number | null,
  limitKmh: number | null,
  newId: () => string = uuid,
): SpeedingOutput {
  const over =
    speedKmh != null && limitKmh != null && limitKmh > 0 && speedKmh > limitKmh * T.SPEEDING_TOLERANCE;
  if (!over) {
    const events: DetectorEvent[] = [];
    if (s.emitted && s.overSince != null && s.id) {
      events.push(mk(s, t, true));
    }
    Object.assign(s, createSpeedingState());
    return { events, points: 0 };
  }
  const pctOver = speedKmh! / limitKmh! - 1;
  if (s.overSince == null) {
    s.overSince = t;
    s.id = newId();
    s.peakPct = pctOver;
  }
  s.peakPct = Math.max(s.peakPct, pctOver);
  if (t - s.overSince < T.SPEEDING_HOLD_MS) return { events: [], points: 0 };
  if (s.emitted && t - s.lastRefresh < T.SPEEDING_REFRESH_MS) return { events: [], points: 0 };
  s.emitted = true;
  s.lastRefresh = t;
  return { events: [mk(s, t, false)], points: T.POINTS_SPEEDING_PER_10PCT * (pctOver / 0.1) };
}

function mk(s: SpeedingState, t: number, final: boolean): DetectorEvent {
  return {
    id: s.id!,
    type: 'speeding',
    t: s.overSince!,
    durationMs: Math.round(t - s.overSince!),
    severity: Math.min(1, s.peakPct / 0.5),
    peakValue: Math.round(s.peakPct * 1000) / 10, // % over the limit
    final,
  };
}
