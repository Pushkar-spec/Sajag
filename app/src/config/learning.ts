/**
 * Learning times the driver can change in Settings (Patil, 11 Dec 2026): how long the fatigue
 * trend watches before it compares, how often it may speak, and how many trips a driver needs
 * before their profile and their eye / yawn memory are used.
 *
 * The defaults are the values in intelligenceConfig. DriveSession applies the stored settings
 * once at the start of every trip; nothing else writes here. Shorter times answer sooner but on
 * less data, so they warn more often by chance (docs/ADVANCED_INTELLIGENCE.md, "Learning times").
 * None of these touches an alarm limit, a safety override or the alert ladder.
 */
import { intelligenceConfig } from './intelligence';

export interface LearningSettings {
  /** Fatigue trend: minutes of driving before it can compare (the two halves are compared). */
  trendStartMin: number;
  /** Fatigue trend: minimum minutes between two spoken reminders. */
  trendGapMin: number;
  /** Personal profile: trips before it is trusted (comparisons and insights). */
  profileTrips: number;
  /** Eye and yawn memory: stored calibrations before it keeps a new one near the usual. */
  cutoffTrips: number;
}

const TR = intelligenceConfig.fatigueTrend;
const P = intelligenceConfig.personalization;

export const LEARNING_DEFAULTS: LearningSettings = {
  trendStartMin: (2 * TR.shortWindowMs) / 60_000,
  trendGapMin: TR.cooldownMs / 60_000,
  profileTrips: P.minEligibleTrips,
  cutoffTrips: P.cutoffMinTrips,
};

/** The choices offered in Settings (the default is the last of each). */
export const LEARNING_CHOICES: Record<keyof LearningSettings, number[]> = {
  trendStartMin: [2, 4, 6, 8, 10],
  trendGapMin: [2, 5, 10],
  profileTrips: [1, 2, 3, 4, 5],
  cutoffTrips: [1, 2, 3, 4, 5],
};

let current: LearningSettings = { ...LEARNING_DEFAULTS };

/** Applies stored settings; anything missing or not one of the choices keeps its default. */
export function setLearning(s: Partial<LearningSettings> | null | undefined): LearningSettings {
  const next = { ...LEARNING_DEFAULTS };
  for (const k of Object.keys(LEARNING_CHOICES) as (keyof LearningSettings)[]) {
    const v = s?.[k];
    if (typeof v === 'number' && LEARNING_CHOICES[k].includes(v)) next[k] = v;
  }
  current = next;
  return current;
}

export const learning = (): Readonly<LearningSettings> => current;

/** Fatigue trend windows: the recent half and the whole span the trend compares. */
export const trendShortWindowMs = () => (current.trendStartMin * 60_000) / 2;
export const trendLongWindowMs = () => 3 * trendShortWindowMs();
export const trendCooldownMs = () => current.trendGapMin * 60_000;
/** A profile is "provisional" (compared, low confidence) from min(2, profileTrips) trips. */
export const provisionalTrips = () => Math.min(P.minProvisionalTrips, current.profileTrips);
