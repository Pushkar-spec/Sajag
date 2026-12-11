/**
 * Fatigue Trend Engine (spec §5): looks for a SUSTAINED worsening of fatigue indicators by
 * comparing the last 5 minutes with the 10 minutes before them, and keeps a hysteresis state
 * machine (insufficient_data → stable → worsening → persistent).
 *
 * It is a trend warning, not a prediction of a microsleep or a crash, and not a diagnosis.
 * It must NEVER: raise L2/L3/L4, change the Driver Risk Score, or delay the existing
 * microsleep / PERCLOS rules, which stay immediate and independent of it. Its only output is a
 * state, an explanation, and a request for a non-critical L1-style rest prompt.
 *
 * Weights and scales are unvalidated placeholders (config/intelligence.ts).
 */
import { intelligenceConfig } from '../config/intelligence';
import { trendCooldownMs, trendLongWindowMs, trendShortWindowMs } from '../config/learning';
import type { Confidence, FatigueTrendState, TrendStatus } from '../types';
import { TrendWindows, type WindowFeatures } from './trendFeatures';

const C = intelligenceConfig.fatigueTrend;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * Rise of an event count in the recent window over the prior window's rate, as a Poisson z-score
 * mapped to 0–1. Chance clusters of 2–3 events against a quiet prior stay below 1.
 */
export function countRise(
  perMinRecent: number,
  minRecent: number,
  perMinPrior: number,
  minPrior: number,
): number {
  if (minRecent <= 0 || minPrior <= 0) return 0;
  const k = perMinRecent * minRecent;
  const expected = ((perMinPrior * minPrior + 0.5) / minPrior) * minRecent;
  const z = (k - expected) / Math.sqrt(expected + 1);
  return clamp01((z - C.countZStart) / (C.countZFull - C.countZStart));
}

export interface TrendEvidence {
  score: number;
  /** Indicators present (eye_closure, blink_duration, yawn, nod). The F slope never counts here. */
  indicators: string[];
  /** Normalised value per group (null = unavailable). */
  groups: Record<'eye' | 'yawn' | 'nod' | 'scoreSlope', number | null>;
  recent: WindowFeatures;
  prior: WindowFeatures;
}

/**
 * Turns the two windows into a 0–100 trend score. Correlated eye signals (PERCLOS, long
 * blinks, blink length, personal blink deviation) share ONE group and contribute their
 * maximum, so they are not counted twice. Missing groups are left out and the remaining
 * weights renormalised.
 */
export function trendEvidence(
  recent: WindowFeatures,
  prior: WindowFeatures,
  personalBlinkZ: number | null,
): TrendEvidence {
  const s = C.scales;
  const mR = recent.lengthMs / 60_000;
  const mP = prior.lengthMs / 60_000;
  // Eye closure time: PERCLOS and long blinks measure the same closed-eye time.
  const closureParts: number[] = [countRise(recent.longBlinksPerMin, mR, prior.longBlinksPerMin, mP)];
  if (recent.perclosMean != null && prior.perclosMean != null)
    closureParts.push(clamp01((recent.perclosMean - prior.perclosMean) / s.perclosIncrease));
  // Normal blink length (blinks < 1 s only, so no long blink is counted twice).
  const blinkParts: number[] = [];
  if (recent.blinkMedianMs != null && prior.blinkMedianMs != null)
    blinkParts.push(clamp01((recent.blinkMedianMs - prior.blinkMedianMs) / s.blinkDurationIncreaseMs));
  // A personal deviation only adds evidence at z ≥ 2 in the risky direction (longer blinks).
  if (personalBlinkZ != null && personalBlinkZ >= 2) blinkParts.push(clamp01((personalBlinkZ - 1) / 3));
  const closure = Math.max(...closureParts);
  const blink = blinkParts.length ? Math.max(...blinkParts) : null;
  const groups: TrendEvidence['groups'] = {
    // In the SCORE the correlated eye signals share one group (their maximum): no double counting.
    eye: Math.max(closure, blink ?? 0),
    yawn: countRise(recent.yawnsPerMin, mR, prior.yawnsPerMin, mP),
    nod: countRise(recent.nodsPerMin, mR, prior.nodsPerMin, mP),
    scoreSlope:
      recent.fatigueSlopePerMin == null ? null : clamp01(recent.fatigueSlopePerMin / s.fatigueSlopePerMin),
  };
  let num = 0;
  let den = 0;
  for (const [g, v] of Object.entries(groups) as [keyof typeof groups, number | null][]) {
    if (v == null) continue;
    num += C.weights[g] * v;
    den += C.weights[g];
  }
  // As INDICATORS, eye-closure time and normal blink length are separate measurements
  // (2026-12-10: yawns and nods were too sparse in 5 minutes to serve as the second sign).
  const parts: [string, number | null][] = [
    ['eye_closure', closure],
    ['blink_duration', blink],
    ['yawn', groups.yawn],
    ['nod', groups.nod],
  ];
  const indicators = parts.filter(([, v]) => (v ?? 0) >= C.indicatorMin).map(([k]) => k);
  return { score: den > 0 ? (100 * num) / den : 0, indicators, groups, recent, prior };
}

export interface TrendTransition {
  t: number;
  from: TrendStatus;
  to: TrendStatus;
  score: number;
  indicators: string[];
  /** true when this transition should produce a spoken, non-critical rest prompt. */
  prompt: boolean;
}

export class FatigueTrendEngine {
  readonly windows = new TrendWindows();
  state: FatigueTrendState = {
    startedAt: null,
    windowMs: trendLongWindowMs(),
    trendScore: 0,
    slope: null,
    confidence: 'low',
    indicators: [],
    coverage: 0,
    status: 'insufficient_data',
    lastUpdatedAt: 0,
  };
  lastEvidence: TrendEvidence | null = null;
  readonly transitions: TrendTransition[] = [];
  maxScore = 0;
  private elevatedSince: number | null = null;
  private belowSince: number | null = null;
  private lastPromptT = -Infinity;
  /**
   * The trip's own reference: the first prior window with enough coverage, frozen. Comparing
   * with it as well as with the sliding prior window catches a slow rise that a sliding window
   * would absorb (2026-12-10 simulation: the sliding prior "caught up" with gradual fatigue).
   */
  reference: WindowFeatures | null = null;

  /** Re-evaluates the trend at session time t. Returns a transition when the status changed. */
  update(t: number, personalBlinkZ: number | null = null): TrendTransition | null {
    const w = this.windows;
    const start = w.startT ?? t;
    const short = trendShortWindowMs();
    const long = trendLongWindowMs();
    const recent = w.features(t - short, t);
    const priorFrom = Math.max(start, t - long);
    const prior = w.features(priorFrom, t - short);
    const enoughTime = t - start >= 2 * short && prior.lengthMs >= short;
    const covered = recent.coverage >= C.minCoverage && prior.coverage >= C.minCoverage;
    const prev = this.state.status;
    let next: TrendStatus = prev;
    let ev: TrendEvidence | null = null;

    if (!enoughTime || !covered) {
      next = 'insufficient_data';
      this.elevatedSince = null;
      this.belowSince = null;
    } else {
      this.reference ??= prior;
      const vsPrior = trendEvidence(recent, prior, personalBlinkZ);
      const vsRef = trendEvidence(recent, this.reference, personalBlinkZ);
      ev = vsRef.score > vsPrior.score ? vsRef : vsPrior;
      const elevated = ev.score >= C.warningThreshold && ev.indicators.length >= C.minIndicators;
      if (prev === 'insufficient_data' || prev === 'stable') {
        next = 'stable';
        if (elevated) {
          this.elevatedSince ??= t;
          if (t - this.elevatedSince >= C.persistenceMs) next = 'worsening';
        } else {
          this.elevatedSince = null;
        }
      } else {
        // worsening / persistent: clear only after staying below the lower threshold (hysteresis).
        if (ev.score < C.clearThreshold) {
          this.belowSince ??= t;
          if (t - this.belowSince >= C.clearHoldMs) next = 'stable';
        } else {
          this.belowSince = null;
          if (
            prev === 'worsening' &&
            this.state.startedAt != null &&
            t - this.state.startedAt >= C.persistentAfterMs
          )
            next = 'persistent';
        }
      }
    }

    this.lastEvidence = ev;
    const conf: Confidence = !ev
      ? 'low'
      : Math.min(recent.coverage, prior.coverage) >= 0.9 && prior.lengthMs >= long - short
        ? 'high'
        : 'medium';
    const score = ev ? Math.round(ev.score) : 0;
    this.maxScore = Math.max(this.maxScore, score);
    this.state = {
      startedAt:
        next === 'worsening' && prev !== 'worsening'
          ? t
          : next === 'stable' || next === 'insufficient_data'
            ? null
            : this.state.startedAt,
      windowMs: trendLongWindowMs(),
      trendScore: score,
      slope: recent.fatigueSlopePerMin,
      confidence: conf,
      indicators: ev?.indicators ?? [],
      coverage: Math.round(Math.min(recent.coverage, prior.coverage) * 100) / 100,
      status: next,
      lastUpdatedAt: t,
    };
    if (next === prev) return null;
    if (next === 'stable' || next === 'insufficient_data') {
      this.elevatedSince = null;
      this.belowSince = null;
    }
    const wantsPrompt = next === 'worsening' || next === 'persistent';
    const prompt = wantsPrompt && t - this.lastPromptT >= trendCooldownMs();
    if (prompt) this.lastPromptT = t;
    const tr: TrendTransition = { t, from: prev, to: next, score, indicators: this.state.indicators, prompt };
    this.transitions.push(tr);
    return tr;
  }
}
