/**
 * Engine-level tests for the problem-statement additions: the driving model next to the rules,
 * phone use, lane weaving, the slow layer's reminders and what a trip teaches the profile.
 * The alarm-ladder behaviour pinned in fusion.test.ts must not change.
 */
import { describe, expect, it } from 'vitest';
import * as T from '../config/thresholds';
import { l1PromptFor } from '../alerts/AlertManager';
import type { LadderAction } from '../alerts/ladder';
import { emptyProfile, learnFromTrip } from '../profile/driverProfile';
import type { CalibrationProfile, FaceFeatures, RiskEvent, RiskState, SleepBand } from '../types';
import { Engine, type EngineDeps } from './Engine';

const profile: CalibrationProfile = {
  createdAt: '2026-12-07T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 0, 9.80665],
  forwardPhone: [1, 0, 0],
  quality: 'good',
};
const face = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
  t,
  faceFound: true,
  ear: 0.3,
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
  ...o,
});
/** Session time 0 = 11:00 local time (no body-clock points). */
const wallClock = (t: number) => {
  const d = new Date(2026, 11, 7, 11, 0, 0);
  return new Date(d.getTime() + t);
};

interface Run {
  e: Engine;
  events: Map<string, RiskEvent>;
  acts: { a: LadderAction; st: RiskState }[];
}

/**
 * 15 fps faces, 1 Hz GPS, 60 Hz motion. `lat`/`fwd` give the vehicle-frame acceleration in g
 * (the phone frame equals the vehicle frame with this profile).
 */
function drive(o: {
  endT: number;
  speedKmh?: number | ((t: number) => number);
  fwd?: (t: number) => number;
  lat?: (t: number) => number;
  deps?: Partial<EngineDeps>;
  during?: (e: Engine, t: number) => void;
}): Run {
  const events = new Map<string, RiskEvent>();
  const acts: Run['acts'] = [];
  const e = new Engine({
    profile,
    wallClock,
    onEvent: (ev) => events.set(ev.id, ev),
    onAction: (a, st) => acts.push({ a, st }),
    ...o.deps,
  });
  const g = 9.80665;
  const sp = (t: number) => (typeof o.speedKmh === 'function' ? o.speedKmh(t) : (o.speedKmh ?? 50));
  for (let t = 0; t <= o.endT; t += 1000 / 60) {
    if (t % 1000 < 1000 / 60)
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: sp(t), accuracyM: 5, heading: 0 });
    if (Math.round(t / (1000 / 60)) % 4 === 0) e.handleFace(face(t));
    const f = (o.fwd?.(t) ?? 0) * g;
    const l = (o.lat?.(t) ?? 0) * g;
    e.handleMotion({ kind: 'motion', t, acc: [f, l, 0], accG: [f, l, g], gyro: [0, 0, 0] });
    o.during?.(e, t);
  }
  return { e, events, acts };
}

const ofType = (r: Run, type: string) => [...r.events.values()].filter((ev) => ev.type === type);

describe('driving model next to the rules', () => {
  /** A fake classifier: "harsh brake, 90 % sure" whenever the window decelerates, else normal. */
  const fakeModel = (w: Float32Array) => {
    let min = 0;
    for (let i = 0; i < w.length; i += 6) min = Math.min(min, w[i]);
    return min < -0.2 ? [0.05, 0.9, 0.03, 0.01, 0.01] : [0.97, 0.01, 0.01, 0.005, 0.005];
  };

  it('adds a moderate brake the rules miss, as a model-only event with fewer points', () => {
    // −0.3 g for 1.5 s: below the −0.4 g rule, above the model's 0.24 g floor.
    const r = drive({
      endT: 20_000,
      fwd: (t) => (t >= 8000 && t < 9500 ? -0.3 : 0),
      deps: { classifyDriving: fakeModel },
    });
    const brakes = ofType(r, 'harsh_brake');
    expect(brakes.length).toBe(1);
    expect(brakes[0].source).toBe('model');
    expect(r.e.snapshot().drivingModel.modelOnly).toBe(1);
    expect(r.e.snapshot().driving).toBeGreaterThan(0);
    expect(r.e.snapshot().driving).toBeLessThan(T.POINTS_HARSH_BRAKE);
  });

  it('a hard brake both detectors see is one event, confirmed by both', () => {
    const r = drive({
      endT: 20_000,
      fwd: (t) => (t >= 8000 && t < 9000 ? -0.6 : 0),
      deps: { classifyDriving: fakeModel },
    });
    const brakes = ofType(r, 'harsh_brake');
    expect(brakes.length).toBe(1);
    expect(brakes[0].source).toBe('both');
  });

  it('with no model (or a failed one) the rules carry on alone', () => {
    const none = drive({ endT: 20_000, fwd: (t) => (t >= 8000 && t < 9000 ? -0.6 : 0) });
    expect(ofType(none, 'harsh_brake').map((e) => e.source)).toEqual(['rule']);
    const failed = drive({
      endT: 20_000,
      fwd: (t) => (t >= 8000 && t < 9000 ? -0.6 : 0),
      deps: { classifyDriving: () => null },
    });
    expect(ofType(failed, 'harsh_brake').map((e) => e.source)).toEqual(['rule']);
  });

  it('never runs while parked', () => {
    let calls = 0;
    drive({
      endT: 10_000,
      speedKmh: 0,
      deps: {
        classifyDriving: (w) => {
          calls++;
          return fakeModel(w);
        },
      },
    });
    expect(calls).toBe(0);
  });
});

describe('phone use and lane weaving', () => {
  it('leaving the screen for 5 s while moving is phone use, with its own voice line', () => {
    const r = drive({ endT: 15_000, during: (e, t) => t >= 10_000 && t < 10_017 && e.phoneUse(t, 5000, 50) });
    expect(ofType(r, 'phone_use').length).toBe(1);
    const raise = r.acts.find((x) => x.a.kind === 'raise' && x.a.level === 1)!;
    expect(l1PromptFor(raise.st.reasons, raise.st.fatigue, raise.st.driving)).toBe('l1_phone');
  });

  it('is ignored when parked, when too short, or when the screen was off for a long time', () => {
    const r = drive({
      endT: 15_000,
      during: (e, t) => {
        if (t >= 5000 && t < 5017) e.phoneUse(t, 5000, 0);
        if (t >= 8000 && t < 8017) e.phoneUse(t, 1000, 50);
        if (t >= 12_000 && t < 12_017) e.phoneUse(t, 20 * 60_000, 50);
      },
    });
    expect(ofType(r, 'phone_use')).toEqual([]);
  });

  it('weaving at highway speed raises the fatigue score with no camera sign', () => {
    const r = drive({
      endT: 25_000,
      speedKmh: 70,
      lat: (t) => 0.15 * Math.sin((2 * Math.PI * t) / 3000),
    });
    expect(ofType(r, 'lane_weave').length).toBe(1);
    expect(r.e.snapshot().fatigue).toBeGreaterThanOrEqual(T.F_WEAVE_FULL / 2);
    // One weaving episode alone stays below the L1 line: it is a gentle sign, not an alarm.
    expect(r.acts.some((x) => x.a.kind === 'raise')).toBe(false);
  });
});

describe('slow layer and learning', () => {
  it('says the short-sleep notice at the start and never sounds the siren for reminders', () => {
    const sleep: SleepBand = '4to5';
    const r = drive({ endT: 5000, deps: { sleep } });
    expect(r.acts.some((x) => x.a.kind === 'notice' && x.a.prompt === 'sleep_short')).toBe(true);
    expect(r.acts.some((x) => x.a.kind === 'raise')).toBe(false);
    expect(r.e.snapshot().tiredness.parts.sleep).toBe(25);
  });

  it('a trip teaches the profile its driving minutes by hour and its habits', () => {
    const r = drive({ endT: 4 * 60_000, fwd: (t) => (t >= 8000 && t < 9000 ? -0.6 : 0) });
    const summary = r.e.finish();
    const learning = r.e.tripLearning(summary, profile);
    expect(learning.drivingMs).toBeGreaterThan(3.9 * 60_000);
    expect(learning.drivingMinByHour[11]).toBeGreaterThan(3.9);
    expect(learning.counts.harsh_brake).toBe(1);
    const p = learnFromTrip(emptyProfile(), learning);
    expect(p.trips).toBe(1);
    expect(p.harshPerHour).toBeGreaterThan(10);
    expect(p.earOpen).toBe(0.3);
    expect(summary.tirednessMax).toBeGreaterThanOrEqual(0);
  });
});
