/**
 * Runs simulated trips through the real calibration + Engine and collects what the evaluation
 * needs: trend transitions and prompts, the existing ladder's first fatigue alarms, the trip's
 * intelligence record and CPU time. Test / evaluation code only.
 */
import { addFrame, createCalibrationBuffer, finishCalibration } from '../../calibration/calibrator';
import type { SajagFeatureFlags } from '../../config/intelligence';
import { Engine } from '../../engine/Engine';
import type { CalibrationProfile, PersonalBaselineProfile } from '../../types';
import { faceStream, type DriverTraits, type Rng, type TripPlan } from './simulator';

export interface TripResult {
  calibration: CalibrationProfile;
  trendWarnings: number[];
  trendTransitions: { t: number; to: string }[];
  firstL2: number | null;
  firstL3: number | null;
  firstMicrosleep: number | null;
  levels: { t: number; level: number }[];
  cpuMs: number;
  frames: number;
  engine: Engine;
  microsleeps: number[];
  alarms: number[];
  firstMicrosleepAfter: (t: number) => number | null;
  firstAlarmAfter: (t: number) => number | null;
}

/** Calibrates on the first 10 s of an alert stream, like the app does before every trip. */
export function calibrate(d: DriverTraits, r: Rng): CalibrationProfile {
  const b = createCalibrationBuffer();
  for (const f of faceStream(
    d,
    { durationMs: 10_000, fatigue: () => 0, boredYawnsPerMin: 0, dropoutPerMin: 0, squint: [] },
    r,
  ))
    addFrame(b, f);
  const res = finishCalibration(b, new Date('2026-12-10T08:00:00Z'), { ignoreMotionGates: true });
  if (!res.ok) throw new Error('calibration failed in simulation');
  return res.profile;
}

export function runTrip(
  d: DriverTraits,
  plan: TripPlan,
  r: Rng,
  opts: {
    flags: SajagFeatureFlags | null;
    baseline?: PersonalBaselineProfile | null;
    speedKmh?: number;
    wallStart?: Date;
    calibration?: CalibrationProfile;
    /** Called once a simulated minute (diagnostics). */
    onMinute?: (t: number, e: Engine) => void;
  },
): TripResult {
  const calibration = opts.calibration ?? calibrate(d, r);
  const wall0 = (opts.wallStart ?? new Date('2026-12-10T08:00:00Z')).getTime();
  const microsleeps: number[] = [];
  const alarms: number[] = [];
  const res: Omit<
    TripResult,
    'engine' | 'microsleeps' | 'alarms' | 'firstMicrosleepAfter' | 'firstAlarmAfter'
  > = {
    calibration,
    trendWarnings: [],
    trendTransitions: [],
    firstL2: null,
    firstL3: null,
    firstMicrosleep: null,
    levels: [],
    cpuMs: 0,
    frames: 0,
  };
  let pendingOk: number | null = null;
  const seen = new Set<string>();
  const e = new Engine({
    profile: calibration,
    wallClock: (t) => new Date(wall0 + t),
    intelligence: opts.flags
      ? { flags: opts.flags, baseline: opts.baseline ?? null, driverConfirmed: true }
      : undefined,
    onAction: (a, st) => {
      if (a.kind === 'trend_warning') res.trendWarnings.push(st.t);
      if (a.kind === 'raise' && a.level >= 2) alarms.push(st.t);
      if (a.kind === 'raise' && a.level >= 2 && res.firstL2 == null) res.firstL2 = st.t;
      if (a.kind === 'raise' && a.level >= 3 && res.firstL3 == null) res.firstL3 = st.t;
      if (a.kind === 'raise' || a.kind === 'clear' || a.kind === 'im_ok')
        res.levels.push({ t: st.t, level: e.ladder.level });
      // The driver acknowledges every alarm after 3 s (keeps the trip going instead of SOS).
      if (a.kind === 'raise' && a.level >= 2) pendingOk = st.t + 3000;
    },
    onEvent: (ev) => {
      if (ev.type === 'microsleep' && !seen.has(ev.id)) {
        seen.add(ev.id);
        microsleeps.push(Date.parse(ev.startedAt) - wall0);
        res.firstMicrosleep ??= Date.parse(ev.startedAt) - wall0;
      }
    },
  });
  const speed = opts.speedKmh ?? 60;
  let lastGeo = -Infinity;
  const start = performance.now();
  for (const f of faceStream(d, plan, r)) {
    if (f.t - lastGeo >= 1000) {
      lastGeo = f.t;
      e.handleGeo({ kind: 'geo', t: f.t, lat: 12.97, lon: 77.59, speedKmh: speed, accuracyM: 5, heading: 0 });
    }
    e.handleFace(f);
    if (opts.onMinute && Math.floor(f.t / 60_000) !== Math.floor((f.t - 1000 / 15) / 60_000))
      opts.onMinute(f.t, e);
    if (pendingOk != null && f.t >= pendingOk) {
      pendingOk = null;
      e.imOk(f.t);
    }
    res.frames += 1;
  }
  res.cpuMs = performance.now() - start;
  res.trendTransitions = e.evalReport().trend.map((x) => ({ t: x.t, to: x.to }));
  const after = (xs: number[]) => (t: number) => xs.find((x) => x >= t) ?? null;
  return {
    ...res,
    engine: e,
    microsleeps,
    alarms,
    firstMicrosleepAfter: after(microsleeps),
    firstAlarmAfter: after(alarms),
  };
}
