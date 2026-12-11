/**
 * Live "you vs your normal" (Patil, 12 Dec 2026): during the trip, compare the driver's blink
 * rate and blink length with their own normal, and flag a sudden change.
 *
 * - Known driver with at least LEARNED_MIN_TRIPS learned trips: the normal band comes from their
 *   past trips (limitsFromProfile), so it is updated after every trip and used on the next.
 * - New driver (or too few trips): the first IN_TRIP_LEARN_MS of face time this trip is their
 *   normal; until then the wide population defaults apply.
 * - A change is flagged when the live value (last LIVE_WINDOW_MS) stays outside the band for
 *   CHANGE_HOLD_MS. It is a heads-up only: it never changes a score, the ladder or an alarm.
 *
 * Product rules, not validated thresholds: blink rate varies a lot between people and moments.
 */
import type { PersonalBaselineProfile } from '../types';

export interface Band {
  lo: number;
  hi: number;
  mean: number;
  source: 'default' | 'learned' | 'this_trip';
  /** Trips behind a learned band (0 for default / this trip). */
  trips: number;
}

export interface PersonalLimits {
  blinkRate: Band;
  blinkMs: Band;
}

/** Population defaults: resting blink rate is roughly 8–21 per minute; a normal blink 100–400 ms. */
export const DEFAULT_LIMITS: PersonalLimits = {
  blinkRate: { lo: 6, hi: 30, mean: 15, source: 'default', trips: 0 },
  blinkMs: { lo: 0, hi: 400, mean: 200, source: 'default', trips: 0 },
};

export const LEARNED_MIN_TRIPS = 2;
/** Band half-width: at least this share of the mean, or 2 standard deviations of the trips. */
export const RATE_BAND_FRAC = 0.35;
export const MS_BAND_FRAC = 0.3;
export const LIVE_WINDOW_MS = 3 * 60_000;
export const IN_TRIP_LEARN_MS = 5 * 60_000;
export const CHANGE_HOLD_MS = 60_000;
export const CHANGE_REPEAT_MS = 5 * 60_000;
/** Live values need this much face time / this many blinks in the window. */
export const MIN_FACE_MS = 60_000;
export const MIN_BLINKS = 8;

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a: number[]) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};

function rateBand(values: number[], source: Band['source']): Band {
  const m = mean(values);
  const half = Math.max(2 * sd(values), RATE_BAND_FRAC * m, 3);
  return {
    lo: Math.max(0, m - half),
    hi: m + half,
    mean: m,
    source,
    trips: source === 'learned' ? values.length : 0,
  };
}

function msBand(values: number[], source: Band['source']): Band {
  const m = mean(values);
  const half = Math.max(2 * sd(values), MS_BAND_FRAC * m, 40);
  return { lo: 0, hi: m + half, mean: m, source, trips: source === 'learned' ? values.length : 0 };
}

/** The limits a driver's next trip will use, from their learned trips (defaults where too few). */
export function limitsFromProfile(p: PersonalBaselineProfile | null): PersonalLimits {
  const rates = (p?.blinkRateTrips ?? []).filter(Number.isFinite);
  const lens = (p?.tripCenters?.blink_duration_ms ?? []).filter(Number.isFinite);
  return {
    blinkRate: rates.length >= LEARNED_MIN_TRIPS ? rateBand(rates, 'learned') : DEFAULT_LIMITS.blinkRate,
    blinkMs: lens.length >= LEARNED_MIN_TRIPS ? msBand(lens, 'learned') : DEFAULT_LIMITS.blinkMs,
  };
}

export type NormMetric = 'blink_rate' | 'blink_ms';

export interface NormChange {
  metric: NormMetric;
  value: number;
  band: Band;
  /** Change from the normal, in percent of the mean (signed). */
  pct: number;
  message: string;
}

export interface LiveNormsView {
  blinkRate: number | null;
  blinkMs: number | null;
  limits: PersonalLimits;
  /** New driver: face time still needed before this trip's normal is known (null = known). */
  learningLeftMs: number | null;
  /** The last sudden change flagged (kept for the screen). */
  change: NormChange | null;
}

const LABEL: Record<NormMetric, string> = { blink_rate: 'Blink rate', blink_ms: 'Blink length' };
const UNIT: Record<NormMetric, string> = { blink_rate: '/min', blink_ms: ' ms' };

export class LiveNorms {
  private limits: PersonalLimits;
  /** True when the bands still need this trip's own first minutes (no learned band yet). */
  private learnRate: boolean;
  private learnMs: boolean;
  private faceMs = 0;
  private lastFaceT: number | null = null;
  /** Face time per second bucket and blinks, for the rolling window. */
  private faceLog: { t: number; ms: number }[] = [];
  private blinks: { t: number; ms: number }[] = [];
  private learnBlinks: number[] = [];
  private learnBlinkCount = 0;
  private outside: Record<NormMetric, number | null> = { blink_rate: null, blink_ms: null };
  private lastFlag: Record<NormMetric, number> = { blink_rate: -Infinity, blink_ms: -Infinity };
  private armed: Record<NormMetric, boolean> = { blink_rate: true, blink_ms: true };
  change: NormChange | null = null;

  constructor(profile: PersonalBaselineProfile | null) {
    this.limits = limitsFromProfile(profile);
    this.learnRate = this.limits.blinkRate.source !== 'learned';
    this.learnMs = this.limits.blinkMs.source !== 'learned';
  }

  onFrame(t: number, faceFound: boolean) {
    if (faceFound && this.lastFaceT != null) {
      const d = Math.min(t - this.lastFaceT, 500);
      this.faceMs += d;
      this.faceLog.push({ t, ms: d });
    }
    this.lastFaceT = faceFound ? t : null;
  }

  /** A finished normal blink (same gate as the baseline: not a long blink). */
  onBlink(t: number, ms: number) {
    this.blinks.push({ t, ms });
    if (this.faceMs <= IN_TRIP_LEARN_MS) {
      this.learnBlinks.push(ms);
      this.learnBlinkCount += 1;
    }
  }

  private trim(t: number) {
    const from = t - LIVE_WINDOW_MS;
    while (this.faceLog.length && this.faceLog[0].t < from) this.faceLog.shift();
    while (this.blinks.length && this.blinks[0].t < from) this.blinks.shift();
  }

  private live(): { rate: number | null; ms: number | null } {
    const face = this.faceLog.reduce((s, x) => s + x.ms, 0);
    const rate = face >= MIN_FACE_MS ? this.blinks.length / (face / 60_000) : null;
    const ms = this.blinks.length >= MIN_BLINKS ? mean(this.blinks.map((b) => b.ms)) : null;
    return { rate, ms };
  }

  /** New driver: once IN_TRIP_LEARN_MS of face time is in, their first minutes become the normal. */
  private settleInTrip() {
    if (this.faceMs < IN_TRIP_LEARN_MS) return;
    const minutes = IN_TRIP_LEARN_MS / 60_000;
    if (this.learnRate) {
      const r = this.learnBlinkCount / minutes;
      const half = Math.max(RATE_BAND_FRAC * r, 3);
      this.limits = {
        ...this.limits,
        blinkRate: { lo: Math.max(0, r - half), hi: r + half, mean: r, source: 'this_trip', trips: 0 },
      };
      this.learnRate = false;
    }
    if (this.learnMs && this.learnBlinks.length >= MIN_BLINKS) {
      const m = mean(this.learnBlinks);
      this.limits = {
        ...this.limits,
        blinkMs: { lo: 0, hi: m + Math.max(MS_BAND_FRAC * m, 40), mean: m, source: 'this_trip', trips: 0 },
      };
      this.learnMs = false;
    }
  }

  /**
   * Once per engine tick. `allowed`: the car is fast enough for face warnings (speed gate).
   * Returns a change the first time it has lasted CHANGE_HOLD_MS (at most once per
   * CHANGE_REPEAT_MS per metric, and only after the value went back into the band).
   */
  tick(t: number, allowed: boolean): NormChange | null {
    this.trim(t);
    this.settleInTrip();
    const { rate, ms } = this.live();
    // While a new driver's own normal is being learned, the wide defaults apply.
    const checks: [NormMetric, number | null, Band][] = [
      ['blink_rate', rate, this.limits.blinkRate],
      ['blink_ms', ms, this.limits.blinkMs],
    ];
    let out: NormChange | null = null;
    for (const [m, v, band] of checks) {
      const isOut = v != null && (v > band.hi || (m === 'blink_rate' && v < band.lo));
      if (!isOut) {
        this.outside[m] = null;
        this.armed[m] = true;
        continue;
      }
      this.outside[m] ??= t;
      if (
        !out &&
        allowed &&
        this.armed[m] &&
        t - this.outside[m]! >= CHANGE_HOLD_MS &&
        t - this.lastFlag[m] >= CHANGE_REPEAT_MS
      ) {
        const pct = Math.round(((v! - band.mean) / band.mean) * 100);
        const who =
          band.source === 'this_trip' ? 'this trip' : band.source === 'learned' ? 'you' : 'most drivers';
        out = {
          metric: m,
          value: v!,
          band,
          pct,
          message: `${LABEL[m]} ${Math.round(v!)}${UNIT[m]}, usual for ${who} ${Math.round(band.mean)}${UNIT[m]} (${pct > 0 ? '+' : ''}${pct}%)`,
        };
        this.lastFlag[m] = t;
        this.armed[m] = false;
        this.change = out;
      }
    }
    return out;
  }

  view(): LiveNormsView {
    const { rate, ms } = this.live();
    const learning = this.learnRate || this.learnMs;
    return {
      blinkRate: rate,
      blinkMs: ms,
      limits: this.limits,
      learningLeftMs: learning ? Math.max(0, IN_TRIP_LEARN_MS - this.faceMs) : null,
      change: this.change,
    };
  }
}
