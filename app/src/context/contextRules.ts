/**
 * Context policy registry (spec §6.4–6.5). Each rule is independent, deterministic and
 * testable, and returns a bounded, explained adjustment.
 *
 * Phase 1 policy: only the EXISTING night and long-trip factors change the risk score, with the
 * exact values in thresholds.ts (via fusion/scores.ts), so the score is unchanged. Road class,
 * speed limit, lighting and weather are explanation only. Weather stays disabled until a
 * validated source exists (D-06). Context can never lower risk (D-07).
 */
import * as T from '../config/thresholds';
import { longTripFactor, nightFactor } from '../fusion/scores';
import type { ContextAdjustment, DrivingContext } from '../types';

export interface ContextRule {
  id: string;
  /** true: an existing factor reproduced from scores.ts (not limited by the phase-2 cap). */
  legacy: boolean;
  evaluate(c: DrivingContext): ContextAdjustment;
}

const none = (
  factor: string,
  reason: string,
  confidence: ContextAdjustment['confidence'] = 'low',
): ContextAdjustment => ({
  factor,
  multiplier: 1,
  applied: false,
  reason,
  confidence,
});

export const CONTEXT_RULES: ContextRule[] = [
  {
    id: 'night_time',
    legacy: true,
    evaluate(c) {
      if (c.localTimeBucket === 'unknown')
        return none('night_time', 'Device clock not valid: no time-of-day factor applied.');
      if (c.localTimeBucket !== 'night')
        return none('night_time', 'Daytime or evening: no night factor.', 'high');
      return {
        factor: 'night_time',
        multiplier: nightFactor(true),
        applied: true,
        reason: `Night-time driving context (${T.NIGHT_START_HOUR}:00–0${T.NIGHT_END_HOUR}:00).`,
        confidence: 'high',
      };
    },
  },
  {
    id: 'long_trip',
    legacy: true,
    evaluate(c) {
      if (c.continuousDrivingMs == null)
        return none('long_trip', 'Driving time unknown: no long-trip factor.');
      const m = longTripFactor(c.continuousDrivingMs);
      if (m === 1) return none('long_trip', 'Continuous driving below the long-trip threshold.', 'high');
      return {
        factor: 'long_trip',
        multiplier: m,
        applied: true,
        reason: `Continuous driving exceeded ${T.LONG_TRIP_MS / 3600_000} hours.`,
        confidence: 'high',
      };
    },
  },
  {
    id: 'speed_limit',
    legacy: false,
    evaluate(c) {
      const l = c.speedLimitKmh;
      if (!l.valid) return none('speed_limit', 'No road match: no speed-limit comparison (not "no limit").');
      if (l.reason === 'advisory_default_for_road_class')
        return none(
          'speed_limit',
          'Speed-limit comparison is advisory because the road has no mapped limit.',
          'low',
        );
      return none('speed_limit', `Mapped speed limit ${l.value} km/h (OpenStreetMap).`, 'high');
    },
  },
  {
    id: 'road_class',
    legacy: false,
    evaluate(c) {
      if (!c.roadClass.valid) return none('road_class', 'Road type unknown.');
      return none(
        'road_class',
        `Road type: ${c.roadClass.value} (OpenStreetMap). Used for wording only.`,
        'medium',
      );
    },
  },
  {
    id: 'low_light',
    legacy: false,
    evaluate(c) {
      const v = c.lighting.value;
      if (!c.lighting.valid || v === 'daylight' || v === 'unknown' || v == null)
        return none('low_light', 'Lighting not flagged as low.');
      return none(
        'low_light',
        'Low-light conditions may reduce confidence in camera observations (the fatigue score is not raised).',
        'low',
      );
    },
  },
  {
    id: 'rain',
    legacy: false,
    evaluate() {
      return none('rain', 'Weather not used: no validated weather source.');
    },
  },
];
