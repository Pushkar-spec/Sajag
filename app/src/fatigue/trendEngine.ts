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
import type { Confidence, FatigueTrendState, TrendStatus } from '../types';
import { TrendWindows, type WindowFeatures } from './trendFeatures';

const C = intelligenceConfig.fatigueTrend;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export interface TrendEvidence {
  score: number;
  /** Independent indicator groups present (eye, yawn, nod). The F slope never counts here. */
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
  const eyeParts: number[] = [];
  if (recent.perclosMean != null && prior.perclosMean != null)
    eyeParts.push(clamp01((recent.perclosMean - prior.perclosMean) / s.perclosIncrease));
  eyeParts.push(clamp01((recent.longBlinksPerMin - prior.longBlinksPerMin) / s.longBlinkRateIncreasePerMin));
  if (recent.blinkMedianMs != null && prior.blinkMedianMs != null)
    eyeParts.push(clamp01((recent.blinkMedianMs - prior.blinkMedianMs) / s.blinkDurationIncreaseMs));
  // A personal deviation only adds evidence at |z| ≥ 2 in the risky direction (longer blinks).
  if (personalBlinkZ != null && personalBlinkZ >= 2) eyeParts.push(clamp01((personalBlinkZ - 1) / 3));
  const groups: TrendEvidence['groups'] = {
    eye: eyeParts.length ? Math.max(...eyeParts) : null,
    yawn: clamp01((recent.yawnsPerMin - prior.yawnsPerMin) / s.yawnRateIncreasePerMin),
    nod: clamp01((recent.nodsPerMin - prior.nodsPerMin) / s.nodRateIncreasePerMin),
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
  const indicators = (['eye', 'yawn', 'nod'] as const).filter((g) => (groups[g] ?? 0) >= C.indicatorMin);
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
    windowMs: C.longWindowMs,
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

  /** Re-evaluates the trend at session time t. Returns a transition when the status changed. */
  update(t: number, personalBlinkZ: number | null = null): TrendTransition | null {
    const w = this.windows;
    const start = w.startT ?? t;
    const recent = w.features(t - C.shortWindowMs, t);
    const priorFrom = Math.max(start, t - C.longWindowMs);
    const prior = w.features(priorFrom, t - C.shortWindowMs);
    const enoughTime = t - start >= 2 * C.shortWindowMs && prior.lengthMs >= C.shortWindowMs;
    const covered = recent.coverage >= C.minCoverage && prior.coverage >= C.minCoverage;
    const prev = this.state.status;
    let next: TrendStatus = prev;
    let ev: TrendEvidence | null = null;

    if (!enoughTime || !covered) {
      next = 'insufficient_data';
      this.elevatedSince = null;
      this.belowSince = null;
    } else {
      ev = trendEvidence(recent, prior, personalBlinkZ);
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
      : Math.min(recent.coverage, prior.coverage) >= 0.9 && prior.lengthMs >= C.longWindowMs - C.shortWindowMs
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
      windowMs: C.longWindowMs,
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
    const prompt = wantsPrompt && t - this.lastPromptT >= C.cooldownMs;
    if (prompt) this.lastPromptT = t;
    const tr: TrendTransition = { t, from: prev, to: next, score, indicators: this.state.indicators, prompt };
    this.transitions.push(tr);
    return tr;
  }
}
