/**
 * Context Engine (spec §6.5): runs the rule registry once per tick and combines the result
 * into ONE multiplier for the existing fusion formula. The existing night and long-trip
 * factors are applied here exactly once (Engine does not apply them again when this is on).
 *
 * Must never: lower risk (combined ≥ 1), touch an override or the ladder, or block on I/O.
 * If anything throws, the caller falls back to the existing scoring (see IntelligenceHub).
 */
import { intelligenceConfig } from '../config/intelligence';
import type { Confidence, ContextAdjustment, DrivingContext } from '../types';
import { CONTEXT_RULES, type ContextRule } from './contextRules';

const C = intelligenceConfig.context;

export interface ContextResult {
  adjustments: ContextAdjustment[];
  combinedMultiplier: number;
  confidence: Confidence;
  explanations: string[];
}

export function evaluateContext(c: DrivingContext, rules: ContextRule[] = CONTEXT_RULES): ContextResult {
  const adjustments: ContextAdjustment[] = [];
  let legacy = 1;
  let added = 1;
  for (const r of rules) {
    const a = r.evaluate(c);
    // A rule may never lower risk; an unapplied rule is neutral.
    const m = a.applied ? Math.max(1, a.multiplier) : 1;
    adjustments.push({ ...a, multiplier: m });
    if (r.legacy) legacy *= m;
    else added *= m;
  }
  // Phase-2 modifiers (none enabled yet) are bounded together; legacy factors keep their values.
  const bounded = Math.min(C.maxRiskMultiplier, Math.max(C.minRiskMultiplier, added));
  return {
    adjustments,
    combinedMultiplier: legacy * bounded,
    confidence: c.contextConfidence,
    explanations: adjustments.filter((a) => a.applied || a.confidence !== 'high').map((a) => a.reason),
  };
}
