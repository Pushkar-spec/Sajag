/**
 * Timestamped rolling windows for the fatigue trend (spec §5.3–5.4). Pure data structure:
 * the caller pushes 5-second ticks and detector events on the session clock; features are
 * computed for the recent window (last 5 min) and the prior window (the 10 min before it).
 *
 * Missing data stays missing: a window without enough face coverage yields null features,
 * never zeros.
 */
import { intelligenceConfig } from '../config/intelligence';

const C = intelligenceConfig.fatigueTrend;

export interface TrendTick {
  t: number;
  /** Length of time this tick covers (ms since the previous tick). */
  spanMs: number;
  /** Fraction of camera frames in this span with a face (0–1); 0 when no frames arrived. */
  faceFrac: number;
  /** PERCLOS over 60 s, or null while it has too little history. */
  perclos: number | null;
  /** Current fatigue score F. */
  fatigue: number;
}

export type TrendEventKind = 'long_blink' | 'yawn' | 'head_nod';

export interface WindowFeatures {
  fromT: number;
  toT: number;
  lengthMs: number;
  coverage: number;
  perclosMean: number | null;
  perclosMax: number | null;
  longBlinksPerMin: number;
  yawnsPerMin: number;
  nodsPerMin: number;
  blinkMedianMs: number | null;
  blinkCount: number;
  fatigueMean: number | null;
  fatigueMax: number | null;
  /** Least-squares slope of F against time, points per minute (null with < 3 ticks). */
  fatigueSlopePerMin: number | null;
}

/** Least-squares slope dy/dt for timestamped points (t in ms); null with fewer than 3 points. */
export function lsSlope(points: readonly { t: number; y: number }[]): number | null {
  if (points.length < 3) return null;
  const n = points.length;
  const mt = points.reduce((a, p) => a + p.t, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.t - mt) * (p.y - my);
    den += (p.t - mt) ** 2;
  }
  return den > 0 ? num / den : null;
}

const MIN_BLINKS_FOR_MEDIAN = 10;

export class TrendWindows {
  ticks: TrendTick[] = [];
  events: { t: number; kind: TrendEventKind }[] = [];
  blinks: { t: number; ms: number }[] = [];
  startT: number | null = null;

  addTick(k: TrendTick) {
    this.startT ??= k.t - k.spanMs;
    this.ticks.push(k);
    this.prune(k.t);
  }

  addEvent(t: number, kind: TrendEventKind) {
    this.events.push({ t, kind });
  }

  /** A normal blink (personal-baseline eligible) with its duration. */
  addBlink(t: number, ms: number) {
    this.blinks.push({ t, ms });
  }

  private prune(t: number) {
    const from = t - C.longWindowMs;
    while (this.ticks.length && this.ticks[0].t < from) this.ticks.shift();
    while (this.events.length && this.events[0].t < from) this.events.shift();
    while (this.blinks.length && this.blinks[0].t < from) this.blinks.shift();
  }

  /** Features over (fromT, toT]. */
  features(fromT: number, toT: number): WindowFeatures {
    const lengthMs = Math.max(0, toT - fromT);
    const ticks = this.ticks.filter((k) => k.t > fromT && k.t <= toT);
    const covered = ticks.reduce((a, k) => a + k.faceFrac * Math.min(k.spanMs, lengthMs), 0);
    const coverage = lengthMs > 0 ? Math.min(1, covered / lengthMs) : 0;
    const pc = ticks.map((k) => k.perclos).filter((x): x is number => x != null);
    const minutes = lengthMs / 60_000;
    const count = (kind: TrendEventKind) =>
      this.events.filter((e) => e.kind === kind && e.t > fromT && e.t <= toT).length;
    const bl = this.blinks
      .filter((b) => b.t > fromT && b.t <= toT)
      .map((b) => b.ms)
      .sort((a, b) => a - b);
    const fs = ticks.map((k) => k.fatigue);
    const slope = lsSlope(ticks.map((k) => ({ t: k.t, y: k.fatigue })));
    return {
      fromT,
      toT,
      lengthMs,
      coverage,
      perclosMean: pc.length ? pc.reduce((a, b) => a + b, 0) / pc.length : null,
      perclosMax: pc.length ? Math.max(...pc) : null,
      longBlinksPerMin: minutes > 0 ? count('long_blink') / minutes : 0,
      yawnsPerMin: minutes > 0 ? count('yawn') / minutes : 0,
      nodsPerMin: minutes > 0 ? count('head_nod') / minutes : 0,
      blinkMedianMs: bl.length >= MIN_BLINKS_FOR_MEDIAN ? bl[Math.floor(bl.length / 2)] : null,
      blinkCount: bl.length,
      fatigueMean: fs.length ? fs.reduce((a, b) => a + b, 0) / fs.length : null,
      fatigueMax: fs.length ? Math.max(...fs) : null,
      fatigueSlopePerMin: slope == null ? null : slope * 60_000,
    };
  }
}
