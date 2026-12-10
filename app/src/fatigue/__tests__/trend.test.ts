/** Fatigue trend engine (spec §5.9): persistence, hysteresis, coverage, independence. */
import { describe, expect, it } from 'vitest';
import { FatigueTrendEngine, trendEvidence } from '../trendEngine';
import { lsSlope } from '../trendFeatures';

const MIN = 60_000;
const STEP = 5000;

interface Profile {
  perclos: (t: number) => number | null;
  faceFrac?: (t: number) => number;
  yawnEveryMs?: (t: number) => number | null;
  longBlinkEveryMs?: (t: number) => number | null;
  fatigue?: (t: number) => number;
}

/** Drives the engine with 5 s ticks; events are injected at the given periods. */
function run(p: Profile, endMs: number) {
  const e = new FatigueTrendEngine();
  const last = { yawn: 0, blink: 0 };
  const transitions = [];
  for (let t = 0; t <= endMs; t += STEP) {
    const y = p.yawnEveryMs?.(t);
    if (y != null && t - last.yawn >= y) {
      e.windows.addEvent(t, 'yawn');
      last.yawn = t;
    }
    const b = p.longBlinkEveryMs?.(t);
    if (b != null && t - last.blink >= b) {
      e.windows.addEvent(t, 'long_blink');
      last.blink = t;
    }
    if (t > 0)
      e.windows.addTick({
        t,
        spanMs: STEP,
        faceFrac: p.faceFrac?.(t) ?? 1,
        perclos: p.perclos(t),
        fatigue: p.fatigue?.(t) ?? 100 * (p.perclos(t) ?? 0),
      });
    else e.windows.startT = 0;
    const tr = e.update(t);
    if (tr) transitions.push(tr);
  }
  return { e, transitions };
}

const noise = (t: number) => 0.01 * Math.sin(t / 7000);
const onset = 12 * MIN;
const worsening: Profile = {
  perclos: (t) => (t < onset ? 0.04 + noise(t) : Math.min(0.25, 0.04 + ((t - onset) / (6 * MIN)) * 0.2)),
  yawnEveryMs: (t) => (t < onset ? null : 60_000),
  longBlinkEveryMs: (t) => (t < onset ? null : 45_000),
};

describe('fatigue trend', () => {
  it('least-squares slope uses timestamps', () => {
    expect(
      lsSlope([
        { t: 0, y: 0 },
        { t: 1000, y: 1 },
      ]),
    ).toBeNull();
    expect(
      lsSlope([
        { t: 0, y: 0 },
        { t: 1000, y: 2 },
        { t: 5000, y: 10 },
      ]),
    ).toBeCloseTo(0.002, 9);
  });

  it('starts with insufficient data, then stable on a steady driver; no warnings', () => {
    const { e, transitions } = run({ perclos: (t) => 0.05 + noise(t) }, 30 * MIN);
    expect(transitions.map((x) => x.to)).toEqual(['stable']);
    expect(transitions[0].t).toBeGreaterThanOrEqual(10 * MIN);
    expect(e.state.status).toBe('stable');
    expect(transitions.some((x) => x.prompt)).toBe(false);
  });

  it('rising PERCLOS + yawns + long blinks: worsening only after the persistence time, then persistent', () => {
    const { transitions } = run(worsening, 30 * MIN);
    const w = transitions.find((x) => x.to === 'worsening');
    expect(w).toBeDefined();
    expect(w!.t).toBeGreaterThan(onset + 60_000);
    expect(w!.prompt).toBe(true);
    expect(w!.indicators.length).toBeGreaterThanOrEqual(2);
    const p = transitions.find((x) => x.to === 'persistent');
    expect(p).toBeDefined();
    expect(p!.t - w!.t).toBeGreaterThanOrEqual(5 * MIN);
    // Second prompt within the 10 min cooldown is not spoken.
    if (p!.t - w!.t < 10 * MIN) expect(p!.prompt).toBe(false);
  });

  it('clears with hysteresis once the signs fall back, without flicker', () => {
    const recover = 22 * MIN;
    const p: Profile = {
      perclos: (t) => (t >= recover ? 0.03 : worsening.perclos(t)),
      yawnEveryMs: (t) => (t >= recover ? null : worsening.yawnEveryMs!(t)),
      longBlinkEveryMs: (t) => (t >= recover ? null : worsening.longBlinkEveryMs!(t)),
    };
    const { transitions, e } = run(p, 45 * MIN);
    const tos = transitions.map((x) => x.to);
    expect(tos).toContain('worsening');
    expect(e.state.status).toBe('stable');
    // insufficient → stable → worsening → (persistent) → stable: never more than one round trip.
    expect(tos.filter((x) => x === 'worsening').length).toBe(1);
  });

  it('poor face coverage gives insufficient_data, never "stable" or zero fatigue', () => {
    const { e, transitions } = run({ ...worsening, faceFrac: () => 0.5 }, 30 * MIN);
    expect(transitions).toEqual([]);
    expect(e.state.status).toBe('insufficient_data');
    expect(e.state.confidence).toBe('low');
  });

  it('one indicator group alone (eye closure, even strong) does not warn', () => {
    const { transitions } = run(
      {
        perclos: worsening.perclos,
        longBlinkEveryMs: worsening.longBlinkEveryMs,
        fatigue: (t) => (t < onset ? 5 : 5 + (t - onset) / 10_000),
      },
      30 * MIN,
    );
    expect(transitions.some((x) => x.to === 'worsening')).toBe(false);
  });

  it('correlated eye signals share one group: adding blink length does not raise the score above the eye maximum', () => {
    const base = {
      fromT: 0,
      toT: 1,
      lengthMs: 1,
      coverage: 1,
      perclosMax: null,
      yawnsPerMin: 0,
      nodsPerMin: 0,
      blinkCount: 20,
      fatigueMean: null,
      fatigueMax: null,
      fatigueSlopePerMin: null,
    };
    const prior = { ...base, perclosMean: 0.04, longBlinksPerMin: 0, blinkMedianMs: 200 };
    const a = trendEvidence(
      { ...base, perclosMean: 0.2, longBlinksPerMin: 0, blinkMedianMs: 200 },
      prior,
      null,
    );
    const b = trendEvidence({ ...base, perclosMean: 0.2, longBlinksPerMin: 2, blinkMedianMs: 600 }, prior, 4);
    expect(a.groups.eye).toBe(1);
    expect(b.score).toBe(a.score);
    // ...but as indicators, eye-closure time and normal blink length are separate measurements.
    expect(b.indicators).toEqual(['eye_closure', 'blink_duration']);
  });

  it('missing PERCLOS is left out, not read as zero', () => {
    const base = {
      fromT: 0,
      toT: 1,
      lengthMs: 1,
      coverage: 1,
      perclosMax: null,
      nodsPerMin: 0,
      blinkCount: 0,
      blinkMedianMs: null,
      fatigueMean: null,
      fatigueMax: null,
      fatigueSlopePerMin: null,
    };
    const ev = trendEvidence(
      { ...base, perclosMean: null, longBlinksPerMin: 0, yawnsPerMin: 0 },
      { ...base, perclosMean: 0.3, longBlinksPerMin: 0, yawnsPerMin: 0 },
      null,
    );
    // A null recent PERCLOS against a high prior must not count as an improvement or a rise.
    expect(ev.groups.eye).toBe(0);
    expect(ev.groups.scoreSlope).toBeNull();
  });
});
