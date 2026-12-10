/**
 * Simulation-based evaluation of the advanced intelligence layer (spec §12.5 format).
 *
 *   CI (small):  npm test                       (a few trips; loose sanity bounds)
 *   Full report: EVAL_N=40 npx vitest run src/intelligence/eval
 *                → writes ../docs/evaluation/advanced_intelligence_sim.md and .json
 *
 * The numbers measure the logic against the simulator's fatigue model, NOT real drivers.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FLAGS, type SajagFeatureFlags } from '../../config/intelligence';
import { createProfile, mergeTrip } from '../../personalization/baselineEngine';
import type { PersonalBaselineProfile } from '../../types';
import { runTrip } from './harness';
import { alertPlan, fatiguePlan, makeDriver, rng, type TripPlan } from './simulator';

const N = Number(process.env.EVAL_N ?? 3);
const FULL = process.env.EVAL_N != null;
/** Thresholds were tuned on seeds 1000–3999 (SEED = 0); the report uses held-out seeds. */
const SEED = Number(process.env.EVAL_SEED ?? 100_000);
const MIN = 60_000;
const ALL_ON: SajagFeatureFlags = {
  personalizedBaseline: true,
  fatigueTrendPrediction: true,
  contextAwareRisk: true,
  adaptiveAlertDelivery: true,
};
const TREND_ONLY = { ...DEFAULT_FLAGS, fatigueTrendPrediction: true };

const pct = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
};
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

const report: Record<string, unknown> = { n: N, generatedAt: new Date().toISOString() };

describe('simulation evaluation', () => {
  it('trend: false warnings on alert drivers', () => {
    let hours = 0;
    let warnings = 0;
    let worsening = 0;
    for (let i = 0; i < N; i++) {
      const r = rng(SEED + 1000 + i);
      const d = makeDriver(r, i);
      const res = runTrip(d, alertPlan(r, 40 * MIN), r, { flags: TREND_ONLY });
      hours += 40 / 60;
      warnings += res.trendWarnings.length;
      worsening += res.trendTransitions.filter((x) => x.to === 'worsening').length;
    }
    report.trendAlert = {
      trips: N,
      hours: r1(hours),
      spokenWarningsPerHour: r1(warnings / hours),
      worseningPerHour: r1(worsening / hours),
    };
    expect(warnings / hours).toBeLessThanOrEqual(FULL ? 0.25 : 2);
  }, 600_000);

  it('trend: detection and lead time on fatiguing drivers', () => {
    const leads: number[] = [];
    const vsLadder: number[] = [];
    let hit = 0;
    let early = 0;
    let beforeAlarm = 0;
    let spuriousMicro = 0;
    for (let i = 0; i < N; i++) {
      const r = rng(SEED + 2000 + i);
      const d = makeDriver(r, i);
      const onset = r.uniform(8, 20) * MIN;
      const ramp = r.uniform(8, 20) * MIN;
      const plan = fatiguePlan(r, onset + ramp + 5 * MIN, onset, ramp);
      const res = runTrip(d, plan, r, { flags: TREND_ONLY });
      // Label: severe fatigue = φ reaches 0.75 (microsleeps start at φ > 0.8 in the simulator;
      // earlier detector microsleeps are artefacts that also happen to alert drivers).
      const severe = onset + 0.75 * ramp;
      const w = res.trendTransitions.find((x) => x.to === 'worsening' && x.t >= onset);
      const before = res.trendTransitions.find((x) => x.to === 'worsening' && x.t < onset);
      if (before) early += 1;
      if (w && w.t <= severe) {
        hit += 1;
        leads.push((severe - w.t) / MIN);
      }
      const ladderFatigue = res.firstAlarmAfter(onset);
      if (w && ladderFatigue != null) vsLadder.push((ladderFatigue - w.t) / MIN);
      if (w && (ladderFatigue == null || w.t < ladderFatigue)) beforeAlarm += 1;
      if (res.firstMicrosleepAfter(0) != null && res.firstMicrosleepAfter(0)! < onset) spuriousMicro += 1;
    }
    report.trendFatigue = {
      trips: N,
      detectedBeforeSevere: `${hit}/${N}`,
      recall: r1((100 * hit) / N),
      leadMinMedian: r1(pct(leads, 0.5)),
      leadMinP10: r1(pct(leads, 0.1)),
      leadMinP90: r1(pct(leads, 0.9)),
      warningsBeforeOnset: early,
      minutesBeforeExistingFirstAlarmAfterOnsetMedian: r1(pct(vsLadder, 0.5)),
      warnedBeforeExistingAlarm: `${beforeAlarm}/${N}`,
      tripsWithDetectorMicrosleepBeforeOnset: `${spuriousMicro}/${N}`,
    };
    expect(hit / N).toBeGreaterThanOrEqual(FULL ? 0.8 : 0.3);
  }, 600_000);

  it('personal baseline: insights on drowsier trips, none on normal trips', () => {
    let falseInsights = 0;
    let hits = 0;
    let crossDriverFalse = 0;
    const profiles: PersonalBaselineProfile[] = [];
    for (let i = 0; i < N; i++) {
      const r = rng(SEED + 3000 + i);
      const d = makeDriver(r, i);
      let p = createProfile(`Driver ${i}`, `p${i}`, new Date('2026-11-01T08:00:00Z'));
      for (let k = 0; k < 6; k++) {
        const res = runTrip(d, alertPlan(r, 12 * MIN), r, {
          flags: { ...DEFAULT_FLAGS, personalizedBaseline: true },
          baseline: p,
          wallStart: new Date(Date.UTC(2026, 10, 2 + k, 3)),
        });
        const out = res.engine.finishIntelligence()!;
        if (out.learning) p = mergeTrip(p, out.learning);
      }
      profiles.push(p);
      const test = (plan: TripPlan, base: PersonalBaselineProfile) =>
        runTrip(d, plan, r, {
          flags: { ...DEFAULT_FLAGS, personalizedBaseline: true },
          baseline: base,
          wallStart: new Date(Date.UTC(2026, 10, 10, 3)),
        })
          .engine.finishIntelligence()!
          .record.baseline!.deviations.filter((x) => x.insightEligible);
      const normal = test(alertPlan(r, 15 * MIN), p);
      if (normal.length) falseInsights += 1;
      const drowsy = test({ ...alertPlan(r, 15 * MIN), fatigue: () => 0.5 }, p);
      if (drowsy.some((x) => x.metric === 'blink_duration_ms' || x.metric === 'open_eye_ear')) hits += 1;
      if (i > 0) {
        const other = test(alertPlan(r, 15 * MIN), profiles[i - 1]);
        if (other.length) crossDriverFalse += 1;
      }
    }
    report.baseline = {
      drivers: N,
      activeAfter6Trips: profiles.filter((p) => p.status === 'active').length,
      normalTripsWithFalseInsight: `${falseInsights}/${N}`,
      drowsyTripsDetected: `${hits}/${N}`,
      otherDriversNormalTripFlagged: `${crossDriverFalse}/${Math.max(0, N - 1)}`,
    };
    expect(profiles.every((p) => p.status === 'active')).toBe(true);
    expect(hits / N).toBeGreaterThanOrEqual(FULL ? 0.8 : 0.3);
    expect(falseInsights / N).toBeLessThanOrEqual(FULL ? 0.1 : 0.67);
  }, 600_000);

  it('efficiency: added processing per frame', () => {
    const runs = Math.max(2, Math.min(N, 5));
    let offMs = 0;
    let onMs = 0;
    let frames = 0;
    for (let i = 0; i < runs; i++) {
      for (const [flags, add] of [
        [null, (x: number) => (offMs += x)],
        [ALL_ON, (x: number) => (onMs += x)],
      ] as const) {
        const r = rng(SEED + 4000 + i);
        const d = makeDriver(r, i);
        const res = runTrip(d, fatiguePlan(r, 30 * MIN, 10 * MIN, 15 * MIN), r, { flags });
        add(res.cpuMs);
        if (flags) frames += res.frames;
        if (flags) {
          const hub = res.engine.intel as unknown as {
            trend: { windows: { ticks: unknown[]; blinks: unknown[] } };
          };
          report.memory = {
            trendTicksKept: hub.trend.windows.ticks.length,
            trendBlinksKept: hub.trend.windows.blinks.length,
          };
        }
      }
    }
    report.efficiency = {
      simulatedMinutes: runs * 30,
      engineUsPerFrameOff: r1((1000 * offMs) / frames),
      engineUsPerFrameAllOn: r1((1000 * onMs) / frames),
      addedUsPerFrame: r1((1000 * (onMs - offMs)) / frames),
      note: 'Node on the cloud container; excludes MediaPipe (the dominant cost on a phone).',
    };
    expect((1000 * (onMs - offMs)) / frames).toBeLessThan(200);
  }, 600_000);

  it('writes the report', () => {
    console.log(JSON.stringify(report, null, 1));
    if (FULL) {
      mkdirSync('../docs/evaluation', { recursive: true });
      writeFileSync('../docs/evaluation/advanced_intelligence_sim.json', JSON.stringify(report, null, 1));
    }
  });
});
