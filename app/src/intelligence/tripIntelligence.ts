/**
 * Per-trip intelligence record (spec §9.1 `trip_intelligence`): trend summary, context used and
 * baseline comparison for one trip. Stored on the phone only; never synced.
 */
import type { SajagFeatureFlags } from '../config/intelligence';
import type { TrendTransition } from '../fatigue/trendEngine';
import type { BaselineStatus, PersonalDeviation, TrendStatus } from '../types';

export interface TripIntelligence {
  tripId: string;
  /** Personal baseline profile used for this trip (null when personalization is off). */
  profileId: string | null;
  createdAt: string;
  flags: SajagFeatureFlags;
  baseline: {
    statusBefore: BaselineStatus;
    statusAfter: BaselineStatus | null;
    learnedFromTrip: boolean;
    excludedReason: string | null;
    deviations: PersonalDeviation[];
    rejectedSamples: Record<string, number>;
  } | null;
  trend: {
    finalStatus: TrendStatus;
    maxScore: number;
    transitions: TrendTransition[];
    prompts: number;
  } | null;
  context: {
    explanations: string[];
    nightApplied: boolean;
    longTripApplied: boolean;
    continuityGaps: number;
    lightingSeen: string[];
  } | null;
  alerts: {
    policyVersion: string;
    delivered: number;
    acknowledged: number;
    expired: number;
    escalated: number;
    conservativeFallbacks: number;
  } | null;
  /** Feature computations that threw and were switched off for the rest of the trip. */
  errors: Record<string, number>;
}
