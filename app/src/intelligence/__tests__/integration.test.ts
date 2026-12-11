/**
 * Safety contract of the advanced intelligence layer inside the real Engine (spec §8, §12.3):
 * the alert level timeline is identical with every capability on or off, the microsleep path
 * stays immediate, the trend can only add a soft prompt, and a crashing capability falls back.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FLAGS, type SajagFeatureFlags } from '../../config/intelligence';
import { Engine } from '../../engine/Engine';
import { createProfile, mergeTrip } from '../../personalization/baselineEngine';
import type { CalibrationProfile, FaceFeatures, PersonalBaselineProfile } from '../../types';

const ALL_ON: SajagFeatureFlags = {
  personalizedBaseline: true,
  fatigueTrendPrediction: true,
  contextAwareRisk: true,
  adaptiveAlertDelivery: true,
};
const profile: CalibrationProfile = {
  createdAt: '2026-12-05T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
};
const face = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
  t,
  faceFound: true,
  ear: 0.3 + 0.005 * Math.sin(t / 900),
  mar: 0.1,
  yawDeg: 3 * Math.sin(t / 4000),
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
  ...o,
});
const FPS = 15;

function baseline(): PersonalBaselineProfile {
  let p = createProfile('Driver 1', 'p1', new Date('2026-11-01T08:00:00Z'));
  for (let d = 1; d <= 6; d++)
    p = mergeTrip(p, {
      eligible: true,
      samples: {
        open_eye_ear: Array.from({ length: 150 }, (_, i) => 0.3 + 0.01 * Math.sin(i)),
        blink_duration_ms: Array.from({ length: 150 }, (_, i) => 200 + 30 * Math.sin(i)),
      },
      mountGravity: [0, 1, 0],
      now: new Date(Date.UTC(2026, 10, 1 + d * 2)),
    });
  return p;
}

type Scenario = (e: Engine, t: number) => void;

/** Runs a scenario at 15 fps and records the level and risk every tick and every action. */
function run(
  scenario: Scenario,
  endMs: number,
  flags: SajagFeatureFlags | null,
  wall = (t: number) => new Date(Date.UTC(2026, 11, 10, 6, 30) + t),
) {
  const actions: string[] = [];
  const e = new Engine({
    profile,
    wallClock: wall,
    tripId: 'trip',
    newId: (() => {
      let n = 0;
      return () => `id${++n}`;
    })(),
    intelligence: flags ? { flags, baseline: baseline(), driverConfirmed: true } : undefined,
    onAction: (a, st) => actions.push(`${Math.round(st.t)}:${a.kind}:${'level' in a ? a.level : ''}`),
  });
  const levels: number[] = [];
  const risks: number[] = [];
  for (let t = 0; t <= endMs; t += 1000 / FPS) {
    scenario(e, t);
    const s = e.snapshot();
    levels.push(s.level);
    risks.push(s.risk);
  }
  return { e, actions, levels, risks };
}

const geo = (e: Engine, t: number, kmh: number) => {
  if (t % 1000 < 1000 / FPS)
    e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: kmh, accuracyM: 5, heading: 0 });
};

/** 50 km/h with two microsleeps, a long blink and an I'M OK press. */
const microsleeps: Scenario = (e, t) => {
  geo(e, t, 50);
  const closed = (t >= 5000 && t < 7600) || (t >= 30_000 && t < 31_300) || (t >= 70_000 && t < 72_600);
  e.handleFace(face(t, closed ? { ear: 0.1 } : {}));
  if (Math.abs(t - 20_000) < 1000 / FPS / 2) e.imOk(t);
};

describe('advanced intelligence: safety contract in the engine', () => {
  for (const [name, flags] of [
    ['all on', ALL_ON],
    ['baseline only', { ...DEFAULT_FLAGS, personalizedBaseline: true }],
    ['trend only', { ...DEFAULT_FLAGS, fatigueTrendPrediction: true }],
    ['context only', { ...DEFAULT_FLAGS, contextAwareRisk: true }],
  ] as const) {
    it(`level and risk timeline identical to the existing engine (${name})`, () => {
      const off = run(microsleeps, 90_000, null);
      const on = run(microsleeps, 90_000, flags);
      expect(on.levels).toEqual(off.levels);
      expect(on.risks).toEqual(off.risks);
      expect(on.actions.filter((a) => !a.includes('trend_warning'))).toEqual(off.actions);
      expect(off.levels).toContain(2);
    });
  }

  it('night clock: the context engine gives the same risk as the existing night factor', () => {
    const night = (t: number) => new Date(2026, 11, 10, 23, 0, 0, t);
    const off = run(microsleeps, 40_000, null, night);
    const on = run(microsleeps, 40_000, { ...DEFAULT_FLAGS, contextAwareRisk: true }, night);
    expect(on.risks).toEqual(off.risks);
    expect(
      on.e.snapshot().intelligence?.context?.result.adjustments.find((a) => a.factor === 'night_time')
        ?.applied,
    ).toBe(true);
  });

  it('a microsleep at speed still reaches L2 within 2.3 s while the trend has no data yet', () => {
    const { e } = run(
      (en, t) => {
        geo(en, t, 50);
        en.handleFace(face(t, t >= 1000 && t < 4000 ? { ear: 0.1 } : {}));
      },
      3300,
      ALL_ON,
    );
    expect(e.snapshot().intelligence?.trend?.status).toBe('insufficient_data');
    expect(e.snapshot().level).toBeGreaterThanOrEqual(2);
  });

  it('gradual fatigue: the trend adds a soft prompt, but never changes the level', () => {
    const onset = 11 * 60_000;
    // Long blinks and yawns that become more frequent after the onset (passenger-style replay).
    const scenario: Scenario = (e, t) => {
      geo(e, t, 60);
      const k = t < onset ? 0 : 1;
      const blinkPeriod = 50_000;
      const yawnPeriod = 70_000;
      const longBlink = k && t % blinkPeriod < 1300;
      const yawn = k && (t + 20_000) % yawnPeriod < 2600;
      e.handleFace(face(t, { ...(longBlink ? { ear: 0.1 } : {}), ...(yawn ? { mar: 0.7 } : {}) }));
    };
    const end = 22 * 60_000;
    const off = run(scenario, end, null);
    const on = run(scenario, end, ALL_ON);
    expect(on.levels).toEqual(off.levels);
    expect(on.risks).toEqual(off.risks);
    const tr = on.e.evalReport().trend;
    expect(on.actions.some((x) => x.includes('trend_warning'))).toBe(true);
    const worse = tr.find((x) => x.to === 'worsening');
    expect(worse).toBeDefined();
    expect(worse!.t).toBeGreaterThan(onset);
    // A spoken trend prompt only happens at L0/L1, and is not a level change.
    for (const a of on.actions.filter((x) => x.includes('trend_warning'))) {
      const t = Number(a.split(':')[0]);
      const i = Math.round((t * FPS) / 1000);
      expect(on.levels[Math.min(i, on.levels.length - 1)]).toBeLessThanOrEqual(1);
    }
  }, 30_000);

  it('a capability that throws is switched off and the engine carries on unchanged', () => {
    const off = run(microsleeps, 40_000, null);
    const on = run(
      (e, t) => {
        // Simulate a context bug: reading the brightness throws inside the context engine.
        if (t === 0)
          (e.intel as unknown as { luma: unknown }).luma = {
            get value(): number {
              throw new Error('boom');
            },
            t: 0,
          };
        microsleeps(e, t);
      },
      40_000,
      { ...DEFAULT_FLAGS, contextAwareRisk: true },
    );
    expect(on.levels).toEqual(off.levels);
    expect(on.risks).toEqual(off.risks);
    expect(on.e.snapshot().intelligence?.errors.contextAwareRisk).toBe(1);
    expect(on.e.snapshot().intelligence?.flags.contextAwareRisk).toBe(false);
  });

  it('a replay never learns; a live trip yields learning only through the trip gates', () => {
    const live = new Engine({
      profile,
      wallClock: () => new Date(),
      intelligence: { flags: ALL_ON, baseline: baseline(), driverConfirmed: true },
    });
    const replay = new Engine({
      profile,
      replay: true,
      wallClock: () => new Date(),
      intelligence: { flags: ALL_ON, baseline: baseline(), driverConfirmed: true },
    });
    const unconfirmed = new Engine({
      profile,
      wallClock: () => new Date(),
      intelligence: { flags: ALL_ON, baseline: baseline(), driverConfirmed: false },
    });
    for (const e of [live, replay, unconfirmed])
      for (let t = 0; t < 5000; t += 1000 / FPS) e.handleFace(face(t));
    expect(live.finishIntelligence()?.learning?.eligible).toBe(true);
    expect(replay.finishIntelligence()?.learning).toBeNull();
    const u = unconfirmed.finishIntelligence();
    expect(u?.learning?.eligible).toBe(false);
    expect(u?.record.baseline?.excludedReason).toBe('driver_not_confirmed');
  });

  it('nothing from the intelligence layer is in the synced events or summary', () => {
    const { e } = run(microsleeps, 40_000, ALL_ON);
    const synced = JSON.stringify({ events: e.allEvents(), summary: e.finish() });
    expect(synced).not.toMatch(/baseline|trend|context|open_eye_ear|blink_duration/);
  });
});
