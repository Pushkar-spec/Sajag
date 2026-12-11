/**
 * Personal Baseline Engine (spec §4): a local, opt-in, quality-gated record of one driver's
 * normal observable behaviour, learned across trips with robust statistics.
 *
 * What it does: keeps a bounded sample reservoir per metric, recomputes median / MAD / p10 /
 * p90 after each eligible trip (the median moves at most maxMedianShiftMads per trip), tracks
 * the lifecycle (collecting → provisional → active → stale) and compares a trip with the
 * baseline as robust z-scores.
 *
 * What it must NEVER do: change a safety threshold, feed the risk score or the alert ladder,
 * learn from a replay, or leave the phone. Its output is explanatory evidence only (§4.6).
 */
import { intelligenceConfig } from '../config/intelligence';
import { learning, provisionalTrips } from '../config/learning';
import { angleDeg } from '../lib/math';
import type {
  BaselineStatus,
  Confidence,
  PersonalBaselineProfile,
  PersonalDeviation,
  PersonalMetricBaseline,
  Vec3,
} from '../types';
import { METRICS, METRIC_IDS, MOTION_METRICS, type MetricId } from './metrics';
import { mad, median, quantile, MAD_SCALE, thin, trimmedMean } from './robustStats';

/** Trip medians kept per metric. */
const MAX_TRIP_CENTERS = 30;
/** A trip's own value (trip centre) needs at most this many samples (10 blinks is about 1 min). */
const TRIP_CENTER_MIN_SAMPLES = 10;
/** Asymptotic efficiency factor of the median (its standard error ≈ 1.2533 σ / √n). */
const MEDIAN_SE = 1.2533;

/**
 * Scale for comparing a trip's MEDIAN with the baseline: the larger of the day-to-day spread of
 * past trip medians and the sampling error of a median of n samples, floored at the metric's
 * epsilon. Using the spread of single samples here would make real changes invisible; using only
 * the sampling error would flag ordinary day-to-day variation.
 */
export function comparisonScale(
  base: PersonalMetricBaseline,
  tripCenters: number[] | undefined,
  n: number,
  m: MetricId,
): number {
  const sampling = (MAD_SCALE * base.mad * MEDIAN_SE) / Math.sqrt(Math.max(1, n));
  const tm = tripCenters ?? [];
  const daily = tm.length >= P.minEligibleTrips ? MAD_SCALE * (mad(tm) ?? 0) : 0;
  return Math.max(sampling, daily, METRICS[m].madEpsilon);
}

const clipZ = (z: number) => Math.max(-P.robustZClip, Math.min(P.robustZClip, z));

const P = intelligenceConfig.personalization;
const DAY_MS = 24 * 3600_000;

export function createProfile(driverLocalId: string, profileId: string, now: Date): PersonalBaselineProfile {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    profileId,
    driverLocalId,
    createdAt: iso,
    updatedAt: iso,
    baselineVersion: 0,
    status: 'collecting',
    metrics: {},
    samples: {},
    tripCenters: {},
    eligibleTripCount: 0,
    excludedTripCount: 0,
    lastEligibleTripAt: null,
    mountGravity: null,
    qualityNotes: [],
  };
}

/**
 * A metric's confidence, worked out when it is read (not the value stored at the last trip), so a
 * change of the "trips before a profile is used" setting applies at once.
 */
export function qualityOf(stat: PersonalMetricBaseline): Confidence {
  return METRICS[stat.metric as MetricId]
    ? metricQuality(stat.metric as MetricId, stat.sampleCount, stat.tripCount)
    : stat.quality;
}

function metricQuality(m: MetricId, sampleCount: number, tripCount: number): Confidence {
  const def = METRICS[m];
  if (sampleCount >= def.minSamples && tripCount >= learning().profileTrips) return 'high';
  if (sampleCount >= Math.min(def.minSamples, 5) && tripCount >= provisionalTrips()) return 'medium';
  return 'low';
}

/** Lifecycle state from the metrics and the age of the last eligible trip (§4.7). */
export function computeStatus(p: PersonalBaselineProfile, now: Date): BaselineStatus {
  if (p.status === 'disabled') return 'disabled';
  if (p.lastEligibleTripAt && now.getTime() - Date.parse(p.lastEligibleTripAt) > P.staleAfterDays * DAY_MS)
    return 'stale';
  const q = Object.values(p.metrics).map(qualityOf);
  if (q.includes('high')) return 'active';
  if (q.includes('medium')) return 'provisional';
  return 'collecting';
}

export interface TripLearning {
  /** All trip gates passed (tripGate). If false the trip is only counted as excluded. */
  eligible: boolean;
  excludedReason?: string;
  /** Per-metric samples that passed their sample gates this trip. */
  samples: Partial<Record<MetricId, number[]>>;
  /** The trip calibration's gravity direction (phone mount). */
  mountGravity: Vec3 | null;
  now: Date;
  /** Normal blinks per minute this trip (display only; null = too little face time). */
  blinksPerMin?: number | null;
}

/**
 * Folds one finished trip into the profile and returns a NEW profile (the input is not
 * changed). Deterministic: the same profile and trip always give the same result.
 */
export function mergeTrip(prev: PersonalBaselineProfile, trip: TripLearning): PersonalBaselineProfile {
  const p: PersonalBaselineProfile = {
    ...prev,
    metrics: { ...prev.metrics },
    samples: { ...prev.samples },
    tripCenters: { ...(prev.tripCenters ?? {}) },
    qualityNotes: [...prev.qualityNotes],
  };
  const iso = trip.now.toISOString();
  if (p.status === 'disabled') return p;
  if (!trip.eligible) {
    p.excludedTripCount += 1;
    p.updatedAt = iso;
    note(p, `Trip on ${iso.slice(0, 10)} not used: ${trip.excludedReason ?? 'quality'}.`);
    p.status = computeStatus(p, trip.now);
    return p;
  }

  // Phone remounted since the motion metrics were learned: they describe another mount.
  if (
    trip.mountGravity &&
    p.mountGravity &&
    angleDeg(trip.mountGravity, p.mountGravity) > P.remountAngleDeg
  ) {
    for (const m of MOTION_METRICS) {
      delete p.metrics[m];
      delete p.samples[m];
      delete p.tripCenters![m];
    }
    note(p, `Phone mount changed on ${iso.slice(0, 10)}: driving metrics restarted.`);
  }
  if (trip.mountGravity) p.mountGravity = trip.mountGravity;

  for (const m of METRIC_IDS) {
    const fresh = (trip.samples[m] ?? []).filter(Number.isFinite);
    if (fresh.length === 0) continue;
    const reservoir = [...(p.samples[m] ?? []), ...thin(fresh, P.maxSamplesPerTripPerMetric)].slice(
      -P.reservoirSize,
    );
    p.samples[m] = reservoir;
    // Per-trip value for the profile's trend charts and live limits: short trips count too.
    if (fresh.length >= Math.min(METRICS[m].minTripSamples, TRIP_CENTER_MIN_SAMPLES))
      p.tripCenters![m] = [...(p.tripCenters![m] ?? []), trimmedMean(fresh)!].slice(-MAX_TRIP_CENTERS);
    const old = p.metrics[m];
    let med = median(reservoir)!;
    let center = trimmedMean(reservoir)!;
    const spread = mad(reservoir)!;
    // Bounded update: one trip cannot drag a settled baseline far (§4.5 "online update").
    if (old && old.sampleCount >= METRICS[m].minSamples) {
      const step = P.maxMedianShiftMads * Math.max(MAD_SCALE * old.mad, METRICS[m].madEpsilon);
      const bound = (prevV: number, v: number) => Math.min(prevV + step, Math.max(prevV - step, v));
      med = bound(old.median, med);
      center = bound(old.center ?? old.median, center);
    }
    const tripCount = (old?.tripCount ?? 0) + 1;
    const stat: PersonalMetricBaseline = {
      metric: m,
      sampleCount: reservoir.length,
      tripCount,
      median: med,
      center,
      mad: spread,
      p10: quantile(reservoir, 0.1),
      p90: quantile(reservoir, 0.9),
      updatedAt: iso,
      quality: metricQuality(m, reservoir.length, tripCount),
    };
    p.metrics[m] = stat;
  }
  if (trip.blinksPerMin != null && Number.isFinite(trip.blinksPerMin))
    p.blinkRateTrips = [...(prev.blinkRateTrips ?? []), trip.blinksPerMin].slice(-MAX_TRIP_CENTERS);
  p.eligibleTripCount += 1;
  p.lastEligibleTripAt = iso;
  p.updatedAt = iso;
  p.baselineVersion += 1;
  p.status = computeStatus(p, trip.now);
  return p;
}

function note(p: PersonalBaselineProfile, text: string) {
  p.qualityNotes = [...p.qualityNotes, text].slice(-10);
}

/**
 * Compares this trip's values with the baseline (§4.6). Returns nothing when the profile is
 * collecting, stale or disabled: then the generic thresholds are all there is.
 */
export function deviations(
  p: PersonalBaselineProfile | null,
  current: Partial<Record<MetricId, number[]>>,
  now: Date,
): PersonalDeviation[] {
  if (!p) return [];
  const status = computeStatus(p, now);
  if (status !== 'active' && status !== 'provisional') return [];
  const out: PersonalDeviation[] = [];
  for (const m of METRIC_IDS) {
    const base = p.metrics[m];
    const values = current[m] ?? [];
    if (!base || qualityOf(base) === 'low' || values.length < METRICS[m].minTripSamples) continue;
    const value = trimmedMean(values)!;
    const z = clipZ(
      (value - (base.center ?? base.median)) / comparisonScale(base, p.tripCenters?.[m], values.length, m),
    );
    const def = METRICS[m];
    const outside =
      base.p10 != null &&
      base.p90 != null &&
      (value < base.p10 || value > base.p90) &&
      def.riskDirection === 'none';
    const inRiskDirection =
      (def.riskDirection === 'higher' && z >= P.insightMinAbsZ) ||
      (def.riskDirection === 'lower' && z <= -P.insightMinAbsZ);
    out.push({
      metric: m,
      currentValue: value,
      baselineMedian: base.median,
      baselineCenter: base.center ?? base.median,
      baselineP10: base.p10,
      baselineP90: base.p90,
      robustZScore: Math.round(z * 100) / 100,
      direction: outside ? 'outside_range' : z >= 0 ? 'higher' : 'lower',
      confidence: qualityOf(base),
      insightEligible: qualityOf(base) === 'high' && inRiskDirection,
    });
  }
  return out;
}

/** Robust z of a live centre (trimmed mean) of n samples against a high-quality metric, or null if not usable. */
export function liveZ(
  p: PersonalBaselineProfile | null,
  m: MetricId,
  value: number | null,
  n: number,
  now: Date,
): number | null {
  if (!p || value == null || computeStatus(p, now) !== 'active') return null;
  const base = p.metrics[m];
  if (!base || qualityOf(base) !== 'high') return null;
  return clipZ((value - (base.center ?? base.median)) / comparisonScale(base, p.tripCenters?.[m], n, m));
}
