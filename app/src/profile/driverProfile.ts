/**
 * Per-driver learning (docs/REQUIREMENTS_ALIGNMENT.md §3). After every trip with at least
 * PROFILE_MIN_TRIP_MS of driving, the driver profile is updated with running averages: trip n
 * counts 1/n until PROFILE_MIN_WEIGHT (from the fifth trip), so the profile follows slow changes
 * without being thrown by one odd trip.
 *
 * What the profile changes, and what it must never change:
 * - It keeps today's 10 s calibration within ±15 % of the learned eye values (guardCalibration),
 *   so one bad calibration (glare, a squint) cannot make the eye rule too lax or too jumpy.
 * - It feeds the tiredness trend (normal PERCLOS, usual tiring time, risky hours) and the trip
 *   summary's "compared with your usual".
 * - It NEVER relaxes the hard safety rules (2 s eyes closed, 4 s looking away at speed) and never
 *   silences an alert. Numbers only: no image, landmark or location is stored here.
 * Pure functions; storage and sync live in sync/.
 */
import * as T from '../config/thresholds';
import { clamp } from '../lib/math';
import type { CalibrationProfile, EventType } from '../types';

export interface DriverProfile {
  version: 1;
  trips: number;
  drivingHours: number;
  updatedAt: string;
  /** Eye openness (EAR) and the eye-closed threshold from good calibrations. */
  earOpen: number | null;
  earClosedThreshold: number | null;
  /** Mouth at rest (MAR) from good calibrations. */
  marClosed: number | null;
  /** PERCLOS in the first minutes of trips with no fatigue sign. */
  perclosNormal: number | null;
  /** Driving minutes into a trip of the first fatigue sign (trips that had one). */
  tiringOnsetMin: number | null;
  onsetSamples: number;
  /** Fatigue signs and driving minutes per local hour of day (fading per trip). */
  fatigueByHour: number[];
  drivingMinByHour: number[];
  /** Habits per hour of driving. */
  harshPerHour: number | null;
  speedingMinPerHour: number | null;
  distractionPerHour: number | null;
  fatiguePerHour: number | null;
  safetyAvg: number | null;
}

/** Everything one trip teaches; collected by the engine. */
export interface TripLearning {
  drivingMs: number;
  calibration: CalibrationProfile | null;
  /** PERCLOS averaged over the first minutes, or null if a fatigue sign came early. */
  earlyPerclos: number | null;
  firstFatigueMin: number | null;
  drivingMinByHour: number[];
  fatigueByHour: number[];
  counts: Partial<Record<EventType, number>>;
  speedingMin: number;
  safetyScore: number;
}

export const FATIGUE_SIGNS: EventType[] = ['long_blink', 'microsleep', 'yawn', 'head_nod', 'lane_weave'];
export const HARSH_EVENTS: EventType[] = [
  'harsh_brake',
  'rapid_accel',
  'sharp_turn',
  'swerve',
  'rash_driving',
];
export const DISTRACTIONS: EventType[] = ['look_away', 'face_lost', 'phone_use'];

export function emptyProfile(now = new Date()): DriverProfile {
  return {
    version: 1,
    trips: 0,
    drivingHours: 0,
    updatedAt: now.toISOString(),
    earOpen: null,
    earClosedThreshold: null,
    marClosed: null,
    perclosNormal: null,
    tiringOnsetMin: null,
    onsetSamples: 0,
    fatigueByHour: Array(24).fill(0),
    drivingMinByHour: Array(24).fill(0),
    harshPerHour: null,
    speedingMinPerHour: null,
    distractionPerHour: null,
    fatiguePerHour: null,
    safetyAvg: null,
  };
}

/** Running-average weight of the n-th sample (1-based). */
export const weightFor = (n: number) => Math.max(T.PROFILE_MIN_WEIGHT, 1 / Math.max(1, n));

const ema = (prev: number | null, x: number | null, n: number): number | null => {
  if (x == null || !Number.isFinite(x)) return prev;
  if (prev == null) return x;
  const w = weightFor(n);
  return prev + w * (x - prev);
};

const sumOf = (c: Partial<Record<EventType, number>>, types: EventType[]) =>
  types.reduce((a, k) => a + (c[k] ?? 0), 0);

const r4 = (x: number | null) => (x == null ? null : Math.round(x * 10_000) / 10_000);

/** Updates the profile with one trip. Short trips (< PROFILE_MIN_TRIP_MS) change nothing. */
export function learnFromTrip(p: DriverProfile, trip: TripLearning, now = new Date()): DriverProfile {
  if (trip.drivingMs < T.PROFILE_MIN_TRIP_MS) return p;
  const n = p.trips + 1;
  const hours = trip.drivingMs / 3600_000;
  const cal = trip.calibration?.quality === 'good' ? trip.calibration : null;
  const next: DriverProfile = {
    ...p,
    trips: n,
    drivingHours: Math.round((p.drivingHours + hours) * 100) / 100,
    updatedAt: now.toISOString(),
    earOpen: r4(ema(p.earOpen, cal?.earOpen ?? null, n)),
    earClosedThreshold: r4(ema(p.earClosedThreshold, cal?.earClosedThreshold ?? null, n)),
    marClosed: r4(ema(p.marClosed, cal?.marClosed ?? null, n)),
    perclosNormal: r4(ema(p.perclosNormal, trip.earlyPerclos, n)),
    harshPerHour: r4(ema(p.harshPerHour, sumOf(trip.counts, HARSH_EVENTS) / hours, n)),
    speedingMinPerHour: r4(ema(p.speedingMinPerHour, trip.speedingMin / hours, n)),
    distractionPerHour: r4(ema(p.distractionPerHour, sumOf(trip.counts, DISTRACTIONS) / hours, n)),
    fatiguePerHour: r4(ema(p.fatiguePerHour, sumOf(trip.counts, FATIGUE_SIGNS) / hours, n)),
    safetyAvg: r4(ema(p.safetyAvg, trip.safetyScore, n)),
    fatigueByHour: p.fatigueByHour.map(
      (v, h) => Math.round((v * T.PROFILE_HOUR_DECAY + (trip.fatigueByHour[h] ?? 0)) * 100) / 100,
    ),
    drivingMinByHour: p.drivingMinByHour.map(
      (v, h) => Math.round((v * T.PROFILE_HOUR_DECAY + (trip.drivingMinByHour[h] ?? 0)) * 10) / 10,
    ),
  };
  if (trip.firstFatigueMin != null) {
    next.onsetSamples = p.onsetSamples + 1;
    next.tiringOnsetMin = r4(ema(p.tiringOnsetMin, trip.firstFatigueMin, next.onsetSamples));
  }
  return next;
}

/**
 * Hours of the day (0–23) in which this driver tires at twice the rate of the rest of their
 * driving or more (with at least PROFILE_RISKY_MIN_DRIVING_MIN of history in that hour and in
 * the rest of the day, so there is something to compare with).
 */
export function riskyHours(p: DriverProfile): number[] {
  const totalMin = p.drivingMinByHour.reduce((a, b) => a + b, 0);
  const totalSigns = p.fatigueByHour.reduce((a, b) => a + b, 0);
  if (totalMin <= 0 || totalSigns <= 0) return [];
  const out: number[] = [];
  p.drivingMinByHour.forEach((min, h) => {
    const signs = p.fatigueByHour[h];
    if (min < T.PROFILE_RISKY_MIN_DRIVING_MIN || signs < 2) return;
    const rate = signs / (min / 60);
    const restMin = totalMin - min;
    if (restMin < T.PROFILE_RISKY_MIN_DRIVING_MIN) return; // nothing to compare with
    const restRate = (totalSigns - signs) / (restMin / 60);
    if (rate >= T.PROFILE_RISKY_RATE_FACTOR * restRate) out.push(h);
  });
  return out;
}

/**
 * Keeps today's calibration within ±PROFILE_GUARD_RATIO of the learned eye values (and the mouth
 * within ±PROFILE_GUARD_MAR) once the profile has PROFILE_GUARD_MIN_TRIPS trips. Head pose and
 * phone orientation are left alone: they depend on today's mount. Returns what it changed.
 */
export function guardCalibration(
  cal: CalibrationProfile,
  p: DriverProfile | null,
): { profile: CalibrationProfile; adjusted: string[] } {
  if (!p || p.trips < T.PROFILE_GUARD_MIN_TRIPS) return { profile: cal, adjusted: [] };
  const adjusted: string[] = [];
  const out = { ...cal };
  const guard = (key: 'earOpen' | 'earClosedThreshold', learned: number | null) => {
    if (learned == null) return;
    const v = clamp(cal[key], learned * (1 - T.PROFILE_GUARD_RATIO), learned * (1 + T.PROFILE_GUARD_RATIO));
    if (Math.abs(v - cal[key]) > 1e-9) {
      out[key] = Math.round(v * 10_000) / 10_000;
      adjusted.push(key);
    }
  };
  guard('earOpen', p.earOpen);
  guard('earClosedThreshold', p.earClosedThreshold);
  if (p.marClosed != null) {
    const v = clamp(cal.marClosed, p.marClosed - T.PROFILE_GUARD_MAR, p.marClosed + T.PROFILE_GUARD_MAR);
    if (Math.abs(v - cal.marClosed) > 1e-9) {
      out.marClosed = Math.round(v * 10_000) / 10_000;
      adjusted.push('marClosed');
    }
  }
  return { profile: out, adjusted };
}

/** "Compared with your usual" lines for the trip summary (needs a profile with 2+ trips). */
export interface UsualComparison {
  label: string;
  trip: number;
  usual: number;
  unit: string;
  worse: boolean;
}

export function compareWithUsual(
  p: DriverProfile | null,
  trip: { counts: Partial<Record<EventType, number>>; drivingHours: number; safetyScore: number },
): UsualComparison[] {
  if (!p || p.trips < 2 || trip.drivingHours <= 0) return [];
  const h = Math.max(trip.drivingHours, 0.25);
  const rows: UsualComparison[] = [];
  const add = (label: string, tripV: number, usual: number | null, unit: string, higherIsWorse = true) => {
    if (usual == null) return;
    const r1 = (x: number) => Math.round(x * 10) / 10;
    rows.push({
      label,
      trip: r1(tripV),
      usual: r1(usual),
      unit,
      worse: higherIsWorse ? tripV > usual * 1.25 + 0.2 : tripV < usual - 5,
    });
  };
  add('Safety score', trip.safetyScore, p.safetyAvg, '', false);
  add('Harsh events', sumOf(trip.counts, HARSH_EVENTS) / h, p.harshPerHour, 'per hour');
  add('Fatigue signs', sumOf(trip.counts, FATIGUE_SIGNS) / h, p.fatiguePerHour, 'per hour');
  add('Distractions', sumOf(trip.counts, DISTRACTIONS) / h, p.distractionPerHour, 'per hour');
  return rows;
}
