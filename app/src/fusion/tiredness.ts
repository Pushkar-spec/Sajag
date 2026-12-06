/**
 * Tiredness trend T (0–100): the slow layer (docs/REQUIREMENTS_ALIGNMENT.md §4).
 * The fast scores (F, D, R) react in seconds and drive the alarm ladder; T watches how tiredness
 * builds over minutes and hours and plans breaks BEFORE the first alarm:
 *
 *   T = min(100, signs in the last 30 min + time since the last break + body clock
 *                + last night's sleep + PERCLOS above the driver's own normal)
 *
 * It only ever produces reminders (chime + voice). It never raises an alert level, sounds the
 * siren or starts an SOS. Pure and deterministic: time and inputs are passed in.
 */
import * as T from '../config/thresholds';
import { clamp } from '../lib/math';
import type { EventType, SleepBand } from '../types';

export interface TrendOptions {
  sleep: SleepBand | null;
  /** The driver's own normal PERCLOS (learned), or null for the population default. */
  perclosNormal: number | null;
  /** Driving minutes into a trip when this driver usually shows the first fatigue sign. */
  tiringOnsetMin: number | null;
  /** Local hours (0–23) in which this driver often tires. */
  riskyHours: number[];
}

export interface TrendInput {
  t: number;
  speedKmh: number | null;
  /** PERCLOS over the last 60 s, or null while there is too little face history. */
  perclos: number | null;
  localHour: number;
}

export interface TrendParts {
  signs: number;
  breakTime: number;
  clock: number;
  sleep: number;
  perclos: number;
}

export type TrendAction =
  | { kind: 'break'; level: 'soon' | 'now'; reason: 'trend' | 'time' | 'personal' }
  | { kind: 'notice'; prompt: 'sleep_short' | 'risky_hour' };

export type TrendLabel = 'fresh' | 'tiring' | 'tired';

export interface TrendView {
  value: number;
  label: TrendLabel;
  parts: TrendParts;
  /** Driving minutes since the last break (or since the trip started). */
  sinceBreakMin: number;
  /** Minutes until the next scheduled break reminder (0 = due). */
  nextBreakMin: number;
}

export const clockPoints = (hour: number): number => {
  if (hour >= 2 && hour < 6) return T.TREND_CLOCK_DEEP;
  if (hour >= 22 || hour < 2) return T.TREND_CLOCK_LATE;
  if (hour >= 14 && hour < 16) return T.TREND_CLOCK_AFTERNOON;
  return 0;
};

export const sleepPoints = (b: SleepBand | null): number => (b ? (T.TREND_SLEEP_POINTS[b] ?? 0) : 0);

/** 0 under 1 h of driving since the last break, 15 at 2 h, 30 at 3 h and above. */
export function breakPoints(sinceBreakMs: number): number {
  const h = sinceBreakMs / 3600_000;
  if (h <= 1) return 0;
  return Math.min(T.TREND_BREAK_MAX, ((h - 1) * T.TREND_BREAK_MAX) / 2);
}

export function perclosPoints(avg5min: number | null, normal: number | null): number {
  if (avg5min == null) return 0;
  const base = normal ?? T.PERCLOS_NORMAL_DEFAULT;
  const k = (avg5min - base - T.TREND_PERCLOS_MARGIN) / T.TREND_PERCLOS_SPAN;
  return clamp(k, 0, 1) * T.TREND_PERCLOS_MAX;
}

export const isNightHour = (h: number) => h >= T.NIGHT_START_HOUR || h < T.NIGHT_END_HOUR;

export const labelFor = (v: number): TrendLabel =>
  v >= T.TREND_TIRED ? 'tired' : v >= T.TREND_TIRING ? 'tiring' : 'fresh';

export class TirednessTrend {
  private signs: { t: number; points: number }[] = [];
  private perclosSamples: { t: number; v: number }[] = [];
  private lastT: number | null = null;
  private sinceBreakMs = 0;
  private stoppedSince: number | null = null;
  private lastStepT = -Infinity;
  private noticesDone = false;
  private lastSoonT = -Infinity;
  private lastNowT = -Infinity;
  private lastTimeReminderT = -Infinity;
  private personalDone = false;
  private intervalMs: number = T.BREAK_INTERVAL_MS;
  max = 0;
  view: TrendView = {
    value: 0,
    label: 'fresh',
    parts: { signs: 0, breakTime: 0, clock: 0, sleep: 0, perclos: 0 },
    sinceBreakMin: 0,
    nextBreakMin: T.BREAK_INTERVAL_MS / 60_000,
  };

  constructor(private readonly opts: TrendOptions) {}

  /** A new fatigue sign (microsleep, nod, weaving, long blink, yawn). */
  noteEvent(t: number, type: EventType) {
    const p = T.TREND_SIGN_POINTS[type];
    if (p) this.signs.push({ t, points: p });
  }

  private signsPoints(t: number): number {
    this.signs = this.signs.filter((s) => t - s.t < T.TREND_SIGNS_WINDOW_MS);
    const sum = this.signs.reduce((a, s) => a + s.points * (1 - (t - s.t) / T.TREND_SIGNS_WINDOW_MS), 0);
    return Math.min(T.TREND_SIGNS_MAX, sum);
  }

  private perclosAvg(t: number, v: number | null): number | null {
    if (v != null) this.perclosSamples.push({ t, v });
    this.perclosSamples = this.perclosSamples.filter((s) => t - s.t <= T.TREND_PERCLOS_WINDOW_MS);
    // Needs at least a minute of history before it says anything.
    if (this.perclosSamples.length < 60) return null;
    return this.perclosSamples.reduce((a, s) => a + s.v, 0) / this.perclosSamples.length;
  }

  /** Call often (it runs once a second). Returns the reminders due now. */
  step(i: TrendInput): TrendAction[] {
    const out: TrendAction[] = [];
    if (i.t - this.lastStepT < T.TREND_STEP_MS) return out;
    const dt = this.lastT == null ? 0 : Math.max(0, i.t - this.lastT);
    this.lastT = i.t;
    this.lastStepT = i.t;
    const moving = (i.speedKmh ?? 0) > T.PARKED_SPEED_KMH;

    // Time since the last break: driving time accumulates; a long enough stop resets it.
    if (moving) {
      if (this.stoppedSince != null && i.t - this.stoppedSince >= T.BREAK_MIN_STOP_MS) this.takeBreak();
      this.stoppedSince = null;
      this.sinceBreakMs += dt;
    } else {
      this.stoppedSince ??= i.t;
      if (i.t - this.stoppedSince >= T.BREAK_MIN_STOP_MS) this.takeBreak();
    }

    const night = isNightHour(i.localHour);
    const shortSleep =
      this.opts.sleep != null && sleepPoints(this.opts.sleep) >= T.TREND_SLEEP_POINTS['5to6'];
    this.intervalMs = night || shortSleep ? T.BREAK_INTERVAL_SHORT_MS : T.BREAK_INTERVAL_MS;

    const parts: TrendParts = {
      signs: this.signsPoints(i.t),
      breakTime: breakPoints(this.sinceBreakMs),
      clock: clockPoints(i.localHour),
      sleep: sleepPoints(this.opts.sleep),
      perclos: perclosPoints(this.perclosAvg(i.t, i.perclos), this.opts.perclosNormal),
    };
    const value = Math.min(100, parts.signs + parts.breakTime + parts.clock + parts.sleep + parts.perclos);
    this.max = Math.max(this.max, value);
    this.view = {
      value: Math.round(value),
      label: labelFor(value),
      parts,
      sinceBreakMin: Math.round(this.sinceBreakMs / 60_000),
      nextBreakMin: Math.max(0, Math.round((this.nextBreakAtMs() - this.sinceBreakMs) / 60_000)),
    };

    // Start-of-trip notices (once).
    if (!this.noticesDone) {
      this.noticesDone = true;
      if (this.opts.sleep === 'lt4' || this.opts.sleep === '4to5')
        out.push({ kind: 'notice', prompt: 'sleep_short' });
      else if (this.opts.riskyHours.includes(i.localHour)) out.push({ kind: 'notice', prompt: 'risky_hour' });
    }
    if (!moving) return out;

    // Breaks: the trend first (it is the stronger reason), then the clock, then the personal one.
    if (value >= T.TREND_TIRED) {
      if (i.t - this.lastNowT >= T.BREAK_REPEAT_MS) {
        this.lastNowT = i.t;
        this.lastSoonT = i.t;
        out.push({ kind: 'break', level: 'now', reason: 'trend' });
      }
    } else if (this.sinceBreakMs >= this.intervalMs) {
      if (i.t - this.lastTimeReminderT >= T.BREAK_REPEAT_MS) {
        this.lastTimeReminderT = i.t;
        out.push({ kind: 'break', level: 'now', reason: 'time' });
      }
    } else if (value >= T.TREND_TIRING) {
      if (i.t - this.lastSoonT >= T.BREAK_SOON_REPEAT_MS) {
        this.lastSoonT = i.t;
        out.push({ kind: 'break', level: 'soon', reason: 'trend' });
      }
    } else if (
      !this.personalDone &&
      this.personalAtMs() != null &&
      this.sinceBreakMs >= this.personalAtMs()!
    ) {
      this.personalDone = true;
      out.push({ kind: 'break', level: 'soon', reason: 'personal' });
    }
    return out;
  }

  /** When the personal reminder is due (driving ms since the break), or null without a profile. */
  private personalAtMs(): number | null {
    const onset = this.opts.tiringOnsetMin;
    if (onset == null) return null;
    const at = Math.max(T.BREAK_PERSONAL_MIN_MS, onset * 60_000 - T.BREAK_PERSONAL_LEAD_MS);
    return at < this.intervalMs ? at : null;
  }

  private nextBreakAtMs(): number {
    const p = this.personalDone ? null : this.personalAtMs();
    return p != null && p > this.sinceBreakMs ? Math.min(p, this.intervalMs) : this.intervalMs;
  }

  private takeBreak() {
    this.sinceBreakMs = 0;
    this.personalDone = false;
    this.lastTimeReminderT = -Infinity;
  }
}
