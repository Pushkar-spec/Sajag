/**
 * Trip safety score and summary (docs/SCORING_AND_ALERTS.md §9). Pure.
 */
import * as T from '../config/thresholds';
import { clamp } from '../lib/math';
import type { EventType, RiskEvent, TripSummary } from '../types';

export function countEvents(events: RiskEvent[]): Partial<Record<EventType, number>> {
  const c: Partial<Record<EventType, number>> = {};
  for (const e of events) c[e.type] = (c[e.type] ?? 0) + 1;
  return c;
}

export function safetyScore(events: RiskEvent[], drivingHours: number): number {
  if (drivingHours <= 0) return 100;
  let penalty = 0;
  for (const e of events) {
    penalty += T.SAFETY_PENALTY[e.type] ?? 0;
    if (e.type === 'speeding') penalty += T.SAFETY_PENALTY_SPEEDING_MIN * (e.durationMs / 60_000);
    if (e.type === 'alert_raised' && e.alertLevel === 2) penalty += T.SAFETY_PENALTY_L2;
    if (e.type === 'sos') penalty += T.SAFETY_PENALTY_SOS;
  }
  // Short trips: do not let one event in 5 minutes read as "12 events per hour".
  const hours = Math.max(drivingHours, 0.25);
  return Math.round(clamp(100 - penalty / hours, 0, 100));
}

export interface TripStats {
  tripId: string;
  startedAt: Date;
  endedAt: Date;
  distanceKm: number;
  drivingMs: number;
  riskSum: number;
  riskSamples: number;
  maxRisk: number;
}

export function buildSummary(s: TripStats, events: RiskEvent[]): TripSummary {
  const durationMin = (s.endedAt.getTime() - s.startedAt.getTime()) / 60_000;
  const drivingHours = (s.drivingMs > 0 ? s.drivingMs : durationMin * 60_000) / 3600_000;
  return {
    tripId: s.tripId,
    startedAt: s.startedAt.toISOString(),
    endedAt: s.endedAt.toISOString(),
    distanceKm: Math.round(s.distanceKm * 100) / 100,
    durationMin: Math.round(durationMin * 10) / 10,
    avgRisk: s.riskSamples ? Math.round(s.riskSum / s.riskSamples) : 0,
    maxRisk: Math.round(s.maxRisk),
    counts: countEvents(events),
    safetyScore: safetyScore(events, drivingHours),
  };
}

const TIPS: Partial<Record<EventType, string>> = {
  microsleep: 'You had a microsleep. Never push through sleepiness: stop and rest for 20 minutes.',
  long_blink: 'Long blinks are an early sign of fatigue. Plan a break every 2 hours.',
  yawn: 'Frequent yawning: get fresh air and take a short break.',
  look_away: 'Keep your eyes on the road; put the phone out of reach while driving.',
  face_lost: 'Keep your eyes on the road; put the phone out of reach while driving.',
  harsh_brake: 'Keep a 3-second gap to the vehicle ahead so you can brake gently.',
  rapid_accel: 'Accelerate smoothly; it is safer and saves fuel.',
  sharp_turn: 'Slow down before turns, not during them.',
  swerve: 'Avoid sudden lane changes; signal and check mirrors first.',
  speeding: 'Stay within the speed limit, especially near towns and schools.',
  rash_driving: 'Several harsh moves close together read as rash driving. Leave more room and slow down.',
  phone_use: 'Do not use the phone while moving. Pull over first, or let calls wait.',
  lane_weave: 'Weaving in your lane is a sign of tiredness. Take a break before it turns into a microsleep.',
};

export function topReasons(counts: Partial<Record<EventType, number>>, n = 3): EventType[] {
  return (Object.keys(TIPS) as EventType[])
    .filter((k) => (counts[k] ?? 0) > 0)
    .sort(
      (a, b) => (counts[b] ?? 0) * (T.SAFETY_PENALTY[b] ?? 1) - (counts[a] ?? 0) * (T.SAFETY_PENALTY[a] ?? 1),
    )
    .slice(0, n);
}

export function tipFor(counts: Partial<Record<EventType, number>>): string {
  const top = topReasons(counts, 1)[0];
  return top ? TIPS[top]! : 'Great drive. Keep taking a break every 2 hours on long trips.';
}
