/**
 * Trip-by-trip trends of a driver's learned metrics (Patil, 12 Dec 2026): average, last value and
 * a least-squares line over the trips (value = intercept + slope × trip number). Pure.
 */
import type { PersonalBaselineProfile } from '../types';

export interface Trend {
  /** Values, oldest trip first. */
  points: number[];
  mean: number;
  last: number;
  /** Change per trip from the fitted line; null under MIN_TREND_TRIPS trips. */
  slope: number | null;
  intercept: number | null;
}

/** A line through fewer trips than this says nothing. */
export const MIN_TREND_TRIPS = 3;

export function linearFit(y: number[]): { slope: number; intercept: number } | null {
  const n = y.length;
  if (n < 2) return null;
  const mx = (n - 1) / 2;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (i - mx) * (y[i] - my);
    sxx += (i - mx) ** 2;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, intercept: my - slope * mx };
}

export function trendOf(values: number[] | undefined): Trend | null {
  const points = (values ?? []).filter(Number.isFinite);
  if (points.length === 0) return null;
  const fit = points.length >= MIN_TREND_TRIPS ? linearFit(points) : null;
  return {
    points,
    mean: points.reduce((a, b) => a + b, 0) / points.length,
    last: points[points.length - 1],
    slope: fit?.slope ?? null,
    intercept: fit?.intercept ?? null,
  };
}

/** Per-trip series stored on the profile: blink rate, and the trip centre of each metric. */
export function seriesOf(p: PersonalBaselineProfile, id: string): number[] | undefined {
  if (id === 'blink_rate') return p.blinkRateTrips;
  return p.tripCenters?.[id];
}
