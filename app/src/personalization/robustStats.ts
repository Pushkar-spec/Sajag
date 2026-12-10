/**
 * Robust statistics for the personal baseline (spec §4.5): median, MAD, quantiles and the
 * robust z-score. Pure functions, no state. Must never treat an empty input as zero: they
 * return null instead.
 */

/** Linear-interpolated quantile (q in [0, 1]) of the finite values, or null if there are none. */
export function quantile(values: readonly number[], q: number): number | null {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const pos = Math.min(1, Math.max(0, q)) * (v.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

export function median(values: readonly number[]): number | null {
  return quantile(values, 0.5);
}

/** Median absolute deviation (unscaled), or null if there are no values. */
export function mad(values: readonly number[]): number | null {
  const m = median(values);
  if (m == null) return null;
  return median(values.filter(Number.isFinite).map((x) => Math.abs(x - m)));
}

/** 1.4826 × MAD estimates the standard deviation for normally distributed data. */
export const MAD_SCALE = 1.4826;

/**
 * robust_z = (x − median) / max(1.4826 × MAD, epsilon), clipped to ±clip.
 * The epsilon keeps a constant baseline (MAD = 0) from producing infinite scores.
 */
export function robustZ(x: number, med: number, madValue: number, epsilon: number, clip: number): number {
  const z = (x - med) / Math.max(MAD_SCALE * madValue, epsilon);
  return Math.max(-clip, Math.min(clip, z));
}

/** Evenly thins `values` down to at most `n` items, keeping order (deterministic). */
export function thin(values: readonly number[], n: number): number[] {
  if (values.length <= n) return [...values];
  if (n <= 0) return [];
  const out: number[] = [];
  const step = values.length / n;
  for (let i = 0; i < n; i++) out.push(values[Math.floor(i * step)]);
  return out;
}
