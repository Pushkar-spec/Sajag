/**
 * Merges the driving-event model with the rules (rules first, model second):
 * - every rule event counts as before;
 * - a model window counts only if the model is sure (p ≥ DRIVING_MODEL_MIN_P), the car is moving,
 *   and the car's own acceleration passes a physical floor (60 % of the rule threshold);
 * - consecutive positive windows of one kind are one candidate; once it is old enough to decide,
 *   a rule event of the same family within DRIVING_MODEL_MATCH_MS makes it "confirmed by both",
 *   otherwise it becomes a model-only event (fewer points, see the engine).
 *
 * Pure: no TF.js, sensors, audio or network. The classifier is injected by the engine.
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { DetectorEvent, EventType } from '../../types';
import { DRIVING_CLASSES } from './DrivingEventModel';
import type { WindowPeaks } from './modelWindow';
import { severityScale } from './events';

type DrivingType = Extract<EventType, 'harsh_brake' | 'rapid_accel' | 'sharp_turn' | 'swerve'>;

interface Candidate {
  id: string;
  type: DrivingType;
  start: number;
  end: number;
  p: number;
  peak: number;
}

interface RuleSeen {
  id: string;
  type: EventType;
  start: number;
  end: number;
}

export interface ModelFusionState {
  candidates: Candidate[];
  rules: RuleSeen[];
}

export const createModelFusionState = (): ModelFusionState => ({ candidates: [], rules: [] });

const FAMILY: Record<string, 'long' | 'lat'> = {
  harsh_brake: 'long',
  rapid_accel: 'long',
  sharp_turn: 'lat',
  swerve: 'lat',
};

/** Rule threshold of each kind, for the physical floor and the severity scale. */
export function ruleThreshold(type: DrivingType): number {
  if (type === 'harsh_brake') return T.HARSH_BRAKE_G;
  if (type === 'rapid_accel') return T.RAPID_ACCEL_G;
  return T.SHARP_TURN_G;
}

/** The car's own peak for a kind in this window (signed for brake / accel, absolute for lateral). */
export function peakFor(type: DrivingType, pk: WindowPeaks): number {
  if (type === 'harsh_brake') return pk.minFwd;
  if (type === 'rapid_accel') return pk.maxFwd;
  return Math.abs(pk.maxLat) >= Math.abs(pk.minLat) ? pk.maxLat : pk.minLat;
}

export function passesFloor(type: DrivingType, pk: WindowPeaks): boolean {
  const floor = T.DRIVING_MODEL_FLOOR_RATIO * Math.abs(ruleThreshold(type));
  if (type === 'harsh_brake') return pk.minFwd <= -floor;
  if (type === 'rapid_accel') return pk.maxFwd >= floor;
  if (type === 'sharp_turn') return Math.max(pk.maxLat, -pk.minLat) >= floor;
  // Swerve: one side past the floor and the other side at least half of it.
  return Math.max(pk.maxLat, -pk.minLat) >= floor && Math.min(pk.maxLat, -pk.minLat) >= floor / 2;
}

/**
 * Feeds the model's output for the window ending at `tEnd` (covering the last 2 s).
 * Returns the class that counted, or null.
 */
export function stepModelWindow(
  s: ModelFusionState,
  tEnd: number,
  probs: number[],
  pk: WindowPeaks,
  speedKmh: number | null,
  newId: () => string = uuid,
): DrivingType | null {
  if ((speedKmh ?? 0) < T.DRIVING_MODEL_MIN_KMH) return null;
  let best = 0;
  for (let i = 1; i < probs.length && i < DRIVING_CLASSES.length; i++) if (probs[i] > probs[best]) best = i;
  if (best === 0 || probs[best] < T.DRIVING_MODEL_MIN_P) return null;
  const type = DRIVING_CLASSES[best] as DrivingType;
  if (!passesFloor(type, pk)) return null;
  const start = tEnd - ((T.DRIVING_MODEL_WINDOW - 1) * 1000) / T.DRIVING_MODEL_FS_HZ;
  const peak = peakFor(type, pk);
  const last = s.candidates.at(-1);
  if (last && last.type === type && start <= last.end) {
    last.end = tEnd;
    last.p = Math.max(last.p, probs[best]);
    if (Math.abs(peak) > Math.abs(last.peak)) last.peak = peak;
  } else {
    s.candidates.push({ id: newId(), type, start, end: tEnd, p: probs[best], peak });
  }
  return type;
}

/** Remembers a rule driving event so a model candidate around it is treated as the same event. */
export function noteRuleEvent(s: ModelFusionState, e: DetectorEvent) {
  if (!FAMILY[e.type]) return;
  s.rules.push({ id: e.id, type: e.type, start: e.t, end: e.t + e.durationMs });
}

export type ModelDecision =
  { kind: 'confirm'; ruleId: string } | { kind: 'model_only'; event: DetectorEvent; scale: number };

/** Decides candidates that are old enough; call on every motion tick. */
export function decideModel(s: ModelFusionState, t: number): ModelDecision[] {
  const out: ModelDecision[] = [];
  const keep: Candidate[] = [];
  for (const c of s.candidates) {
    if (t - c.end < T.DRIVING_MODEL_DECIDE_MS) {
      keep.push(c);
      continue;
    }
    const match = s.rules.find(
      (r) =>
        FAMILY[r.type] === FAMILY[c.type] &&
        r.start <= c.end + T.DRIVING_MODEL_MATCH_MS &&
        r.end >= c.start - T.DRIVING_MODEL_MATCH_MS,
    );
    if (match) {
      out.push({ kind: 'confirm', ruleId: match.id });
      continue;
    }
    const thr = ruleThreshold(c.type);
    const scale = Math.max(0.5, severityScale(c.peak, thr));
    out.push({
      kind: 'model_only',
      scale,
      event: {
        id: c.id,
        type: c.type,
        t: c.start,
        durationMs: Math.round(c.end - c.start),
        severity: scale / T.SEVERITY_MAX_SCALE,
        peakValue: Math.round(c.peak * 1000) / 1000,
        final: true,
      },
    });
  }
  s.candidates = keep;
  // Rule events older than any candidate could still match are forgotten.
  const horizon = t - T.DRIVING_MODEL_DECIDE_MS - 4 * T.DRIVING_MODEL_MATCH_MS - 2000;
  s.rules = s.rules.filter((r) => r.end >= horizon);
  return out;
}
