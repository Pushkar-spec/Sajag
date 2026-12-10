/**
 * Context Provider (spec §6.2–6.3, 6.6): turns what the phone already knows (device clock,
 * trip clock, GPS speed, the cached OSM road / limit, camera brightness) into a DrivingContext
 * where every value carries its source, age, confidence and validity.
 *
 * Pure and synchronous: it never fetches anything (the OSM lookup stays asynchronous in
 * SpeedLimitService), so it can never block detection or alerts.
 *
 * Never assumes: no weather report ≠ clear; no OSM limit ≠ no limit; GPS speed 0 with poor
 * accuracy ≠ stopped; high speed ≠ highway; night ≠ fatigued.
 */
import { intelligenceConfig } from '../config/intelligence';
import * as T from '../config/thresholds';
import { isNight } from '../fusion/scores';
import type { Confidence, DrivingContext, Measurement } from '../types';

const C = intelligenceConfig.context;

export interface ContextInputs {
  t: number;
  wall: Date;
  tripStartT: number | null;
  continuousDrivingMs: number | null;
  speed: { kmh: number | null; accuracyM: number; t: number } | null;
  limit: { limitKmh: number; advisory: boolean; roadClass: string | null; t: number } | null;
  /** Mean frame brightness 0–255, with the session time it was measured. */
  luma: { value: number; t: number } | null;
}

export function unknown<V>(source: string, t: number, reason: string): Measurement<V> {
  return { value: null, confidence: 'low', observedAt: t, source, valid: false, reason };
}

export function clockValid(wall: Date): boolean {
  const ms = wall.getTime();
  return Number.isFinite(ms) && wall.getFullYear() >= C.minValidYear;
}

export function timeBucket(wall: Date): DrivingContext['localTimeBucket'] {
  if (!clockValid(wall)) return 'unknown';
  const h = wall.getHours();
  if (isNight(h)) return 'night';
  if (h >= C.eveningStartHour) return 'evening';
  return 'day';
}

export function buildContext(i: ContextInputs): DrivingContext {
  const fresh = (obsT: number, maxAge: number) => i.t - obsT <= maxAge;

  let speedKmh: Measurement<number>;
  if (!i.speed || i.speed.kmh == null) speedKmh = unknown('gps', i.t, 'no_gps_speed');
  else if (i.speed.accuracyM > C.requireSpeedAccuracyM)
    speedKmh = unknown('gps', i.speed.t, 'gps_inaccurate');
  else if (!fresh(i.speed.t, C.maxSpeedAgeMs)) speedKmh = unknown('gps', i.speed.t, 'gps_stale');
  else
    speedKmh = {
      value: i.speed.kmh,
      confidence: i.speed.accuracyM <= 10 ? 'high' : 'medium',
      observedAt: i.speed.t,
      source: 'gps',
      valid: true,
    };

  // Road match needs a fresh, accurate fix (the engine only looks up limits for accurate fixes).
  let roadClass: Measurement<string>;
  let speedLimitKmh: Measurement<number>;
  if (!i.limit) {
    roadClass = unknown('osm', i.t, 'no_road_match');
    speedLimitKmh = unknown('osm', i.t, 'no_road_match');
  } else if (!fresh(i.limit.t, C.maxContextAgeMs)) {
    roadClass = unknown('osm', i.limit.t, 'road_match_stale');
    speedLimitKmh = unknown('osm', i.limit.t, 'road_match_stale');
  } else {
    roadClass =
      i.limit.roadClass == null
        ? unknown('osm', i.limit.t, 'road_class_missing')
        : {
            value: i.limit.roadClass,
            confidence: 'medium',
            observedAt: i.limit.t,
            source: 'osm',
            valid: true,
          };
    speedLimitKmh = {
      value: i.limit.limitKmh,
      confidence: i.limit.advisory ? 'low' : 'high',
      observedAt: i.limit.t,
      source: i.limit.advisory ? 'osm-road-class-default' : 'osm',
      valid: true,
      reason: i.limit.advisory ? 'advisory_default_for_road_class' : undefined,
    };
  }

  let lighting: DrivingContext['lighting'];
  if (!i.luma || !fresh(i.luma.t, C.maxContextAgeMs))
    lighting = unknown('camera', i.t, 'no_brightness_reading');
  else {
    const v = i.luma.value;
    lighting = {
      value: v < C.lumaDark ? 'dark' : v < C.lumaLow ? 'low_light' : 'daylight',
      // Auto-exposure makes brightness a weak hint: never more than low confidence.
      confidence: 'low',
      observedAt: i.luma.t,
      source: 'camera-brightness',
      valid: true,
    };
  }

  const bucket = timeBucket(i.wall);
  const known = [bucket !== 'unknown', speedKmh.valid, speedLimitKmh.valid].filter(Boolean).length;
  const contextConfidence: Confidence = known === 3 ? 'high' : known >= 1 ? 'medium' : 'low';
  return {
    localTimeBucket: bucket,
    tripDurationMs: i.tripStartT == null ? null : i.t - i.tripStartT,
    continuousDrivingMs: i.continuousDrivingMs,
    roadClass,
    speedLimitKmh,
    speedKmh,
    // No validated weather source: always unknown (spec D-06).
    weather: unknown('none', i.t, 'no_validated_weather_source'),
    lighting,
    contextConfidence,
  };
}

/**
 * Continuous driving time that does NOT count an unexplained gap (spec §6.6): a GPS gap longer
 * than maxContinuityGapMs (app in background, phone off) breaks the accumulation of that gap.
 */
export class ContinuityTracker {
  ms = 0;
  private lastT: number | null = null;
  gaps = 0;

  /** Call on every accurate GPS fix. */
  onGeo(t: number, speedKmh: number | null) {
    if (this.lastT != null) {
      const dt = t - this.lastT;
      if (dt > C.maxContinuityGapMs) this.gaps += 1;
      else if ((speedKmh ?? 0) > T.PARKED_SPEED_KMH) this.ms += dt;
    }
    this.lastT = t;
  }
}
