import { describe, expect, it } from 'vitest';
import type { DetectorEvent, FaceFeatures, TdEyeCalibration, TrueDepthCalibration } from '../../types';
import { createFaceState, stepFace } from './episodes';
import {
  createTdAdaptiveState,
  createTdSimpleState,
  stepTdAdaptive,
  stepTdSimple,
  tdReliability,
  type TdAdaptiveState,
} from './tdEye';

const cal: TrueDepthCalibration = {
  blinkOpen: 0.05,
  blinkClosed: 0.85,
  eyeClosedThreshold: 0.69,
  jawNeutral: 0.02,
  jawYawn: 0.7,
  yawnJawThreshold: 0.36,
};
const eye = (o: Partial<TdEyeCalibration> = {}): TdEyeCalibration => ({
  open: 0.05,
  closed: 0.85,
  blinkAmp: 0.7,
  noise: 0.04,
  usable: true,
  ...o,
});
/** Calibrated in good light, per eye (natural blinks peaked ~0.75 there). */
const calEyes: TrueDepthCalibration = { ...cal, left: eye(), right: eye() };
const DT = 1000 / 60;

/** Deterministic standard-normal noise (LCG + Box–Muller). */
function gauss(seed = 1) {
  let x = seed;
  const u = () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x + 1) / 2147483649;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** Natural blink shape: closes in 50 ms, holds 60 ms, reopens in 80 ms (0 … 1). */
function blinkShape(dt: number): number {
  if (dt < 0 || dt > 190) return 0;
  if (dt < 50) return dt / 50;
  if (dt < 110) return 1;
  return 1 - (dt - 110) / 80;
}

interface Scene {
  /** Open level, closed level and natural-blink peak at time t (raw ARKit units). */
  open: (t: number) => number;
  closed: (t: number) => number;
  blinkPeak: (t: number) => number;
  /** Blink every `blinkEveryMs` (offset 700 ms); long closures as [start, end) ms. */
  blinkEveryMs: number;
  closures: [number, number][];
  /** Noise σ per eye (raw units), and eyes that do not move at all ("stuck"). */
  noiseL: number;
  noiseR: number;
  stuckL?: boolean;
  seed?: number;
}

function sceneFrames(sc: Scene, ms: number) {
  const gL = gauss(sc.seed ?? 1);
  const gR = gauss((sc.seed ?? 1) + 101);
  const out: { t: number; l: number; r: number; truth: boolean }[] = [];
  for (let t = 0; t <= ms; t += DT) {
    const inClosure = sc.closures.some(([a, b]) => t >= a && t < b);
    const phase = (t - 700) % sc.blinkEveryMs;
    const shape = t >= 700 ? blinkShape(phase) : 0;
    const open = sc.open(t);
    const v = inClosure ? sc.closed(t) : open + (sc.blinkPeak(t) - open) * shape;
    const clip = (x: number) => Math.min(1, Math.max(0, x));
    out.push({
      t,
      l: clip((sc.stuckL ? open : v) + sc.noiseL * gL()),
      r: clip(v + sc.noiseR * gR()),
      truth: inClosure,
    });
  }
  return out;
}

/** Runs both logics; returns per-frame decisions and the long (≥ 1 s) closures each found. */
function runBoth(frames: ReturnType<typeof sceneFrames>, c: TrueDepthCalibration) {
  const a = createTdAdaptiveState();
  const s = createTdSimpleState();
  const adaptive: boolean[] = [];
  const simple: boolean[] = [];
  for (const f of frames) {
    adaptive.push(stepTdAdaptive(a, f.t, f.l, f.r, c));
    simple.push(stepTdSimple(s, f.t, (f.l + f.r) / 2, c));
  }
  return { a, adaptive, simple, longA: longRuns(frames, adaptive), longS: longRuns(frames, simple) };
}

/** [start, end) of closed runs lasting ≥ 1 s. */
function longRuns(frames: { t: number }[], closed: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  closed.forEach((c, i) => {
    if (c && start == null) start = frames[i].t;
    if (!c && start != null) {
      if (frames[i].t - start >= 1000) out.push([start, frames[i].t]);
      start = null;
    }
  });
  return out;
}

// ------------------------------------------------------------------ simple (11 Dec morning)

function feedSimple(values: (t: number) => number, ms: number) {
  const s = createTdSimpleState();
  const closed: boolean[] = [];
  for (let t = 0; t <= ms; t += DT) closed.push(stepTdSimple(s, t, values(t), cal));
  return { s, closed };
}

/** Deterministic noise in [-1, 1]. */
function noise(seed = 1) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x / 2147483648) * 2 - 1;
  };
}

describe('TrueDepth eye, simple logic (kept as the fallback)', () => {
  it('ignores a one-frame spike', () => {
    const { closed } = feedSimple((t) => (Math.abs(t - 500) < DT / 2 ? 0.95 : 0.05), 1000);
    expect(closed.some(Boolean)).toBe(false);
  });

  it('hysteresis: a closed eye wobbling between 0.55 and 0.75 stays closed', () => {
    const { closed } = feedSimple((t) => (t < 200 ? 0.05 : t < 400 ? 0.9 : t % 100 < 50 ? 0.55 : 0.75), 1500);
    const after = closed.slice(Math.ceil(450 / DT));
    expect(after.every(Boolean)).toBe(true);
  });

  it('the open level follows dimmer light, so a drifted open eye is not "closed"', () => {
    const r = noise(7);
    const { s, closed } = feedSimple(() => 0.3 + 0.12 * r() + (r() > 0.97 ? 0.3 : 0), 40_000);
    expect(s.openLevel).toBeGreaterThan(0.25);
    expect(s.openLevel).toBeLessThan(0.35);
    const late = closed.slice(Math.ceil(20_000 / DT));
    expect(late.filter(Boolean).length / late.length).toBeLessThan(0.01);
  });

  it('a drowsy driver with long closures cannot drag the open level up past the cap', () => {
    const { s, closed } = feedSimple((t) => (t % 10_000 < 6000 ? 0.85 : 0.05), 60_000);
    expect(s.openLevel).toBeLessThanOrEqual(0.05 + 0.5 * 0.8 + 1e-9);
    expect(closed[Math.ceil(52_000 / DT)]).toBe(true);
  });

  it('the open level may fall freely in brighter light', () => {
    const { s } = feedSimple(() => 0.01, 40_000);
    expect(s.openLevel).toBeCloseTo(0.01, 6);
  });
});

// ------------------------------------------------------------------ adaptive (11 Dec evening)

const goodLight: Scene = {
  open: () => 0.05,
  closed: () => 0.9,
  blinkPeak: () => 0.8,
  blinkEveryMs: 3500,
  closures: [[30_000, 32_500]],
  noiseL: 0.02,
  noiseR: 0.02,
};

describe('TrueDepth eye, adaptive logic', () => {
  it('good light: finds the long closure, no false ones, fast smoothing, reliable', () => {
    const frames = sceneFrames(goodLight, 45_000);
    const { a, longA } = runBoth(frames, calEyes);
    expect(longA).toHaveLength(1);
    expect(longA[0][0]).toBeGreaterThanOrEqual(30_000);
    expect(longA[0][0]).toBeLessThan(30_150);
    expect(a.windowFrames).toBe(3);
    expect(tdReliability(a, 45_000).level).toBe('good');
    // Each eye's natural blinks were seen and both eyes respond.
    expect(a.L.amps.length).toBeGreaterThanOrEqual(3);
    expect(a.shareL).toBeGreaterThan(0.4);
    expect(a.shareL).toBeLessThan(0.6);
  });

  it('ignores a one-frame spike in both eyes', () => {
    const a = createTdAdaptiveState();
    let any = false;
    for (let t = 0; t <= 2000; t += DT) {
      const v = Math.abs(t - 1000) < DT / 2 ? 0.95 : 0.05;
      any ||= stepTdAdaptive(a, t, v, v, calEyes);
    }
    expect(any).toBe(false);
  });

  it('dim-light range squeeze: closures that only reach 0.6 are still found (simple misses them)', () => {
    // Calibrated in good light; then the light drops: open eyes read 0.30, closed eyes only 0.60,
    // natural blinks peak at 0.55. The simple logic's cut-off stays near 0.74.
    const dim = (t: number) => t >= 20_000;
    const scene: Scene = {
      open: (t) => (dim(t) ? 0.3 : 0.05),
      closed: (t) => (dim(t) ? 0.6 : 0.9),
      blinkPeak: (t) => (dim(t) ? 0.55 : 0.8),
      blinkEveryMs: 3000,
      closures: [[80_000, 82_500]],
      noiseL: 0.03,
      noiseR: 0.03,
      seed: 5,
    };
    const frames = sceneFrames(scene, 95_000);
    const { a, longA, longS, adaptive } = runBoth(frames, calEyes);
    expect(longA).toHaveLength(1);
    expect(longA[0][0]).toBeGreaterThanOrEqual(80_000);
    expect(longS).toHaveLength(0);
    // No false closed frames while the eyes were open in the dim part after the open level settled.
    const openDim = frames.flatMap((f, i) => (f.t > 50_000 && !f.truth ? [adaptive[i]] : []));
    // Natural blinks are short real closures; anything beyond them would be false.
    expect(openDim.filter(Boolean).length / openDim.length).toBeLessThan(0.03);
    expect(a.L.closedLevel).toBeLessThan(0.75);
  });

  it('light change does not create false long closures while the open level catches up', () => {
    const dim = (t: number) => t >= 15_000;
    const scene: Scene = {
      open: (t) => (dim(t) ? 0.32 : 0.05),
      closed: () => 0.85,
      blinkPeak: (t) => (dim(t) ? 0.6 : 0.8),
      blinkEveryMs: 3000,
      closures: [],
      noiseL: 0.05,
      noiseR: 0.05,
      seed: 9,
    };
    const frames = sceneFrames(scene, 60_000);
    const { longA } = runBoth(frames, calEyes);
    expect(longA).toHaveLength(0);
  });

  it('one eye in shadow (noisy): leans on the clean eye; fewer false closures than simple', () => {
    const scene: Scene = { ...goodLight, noiseL: 0.3, noiseR: 0.03, closures: [[40_000, 42_500]], seed: 3 };
    const frames = sceneFrames(scene, 50_000);
    const { a, longA, adaptive, simple } = runBoth(frames, calEyes);
    expect(a.shareL).toBeLessThan(0.2);
    expect(longA).toHaveLength(1);
    const falseRate = (d: boolean[]) =>
      frames.filter((f, i) => f.t > 10_000 && !f.truth && d[i] && blinkShape((f.t - 700) % 3500) === 0)
        .length / frames.length;
    expect(falseRate(adaptive)).toBeLessThanOrEqual(falseRate(simple));
  });

  it('one eye stuck open: after a few blinks the moving eye decides, so a closure is found', () => {
    const scene: Scene = { ...goodLight, stuckL: true, closures: [[40_000, 42_500]], seed: 4 };
    const frames = sceneFrames(scene, 50_000);
    const { a, longA, longS } = runBoth(frames, calEyes);
    expect(a.shareL).toBeLessThanOrEqual(0.15);
    expect(longA).toHaveLength(1);
    expect(longS).toHaveLength(0); // the mean of a stuck-open and a closed eye stays below the cut
  });

  it('noisy light: smoothing grows (≤ 300 ms) until the reading is clean again', () => {
    const scene: Scene = { ...goodLight, noiseL: 0.2, noiseR: 0.2, closures: [[40_000, 42_500]], seed: 11 };
    const frames = sceneFrames(scene, 50_000);
    const { a, longA, longS } = runBoth(frames, calEyes);
    expect(a.windowFrames).toBeGreaterThan(3);
    expect(a.windowFrames).toBeLessThanOrEqual(18);
    expect(a.noiseValue).toBeLessThan(0.1);
    expect(longA).toHaveLength(1);
    expect(longA[0][0]).toBeGreaterThanOrEqual(39_900);
    expect(longS.length).toBeGreaterThanOrEqual(1);
  });

  it('too noisy to clean up within 300 ms: reliability says so, still no false long closures', () => {
    // Open eyes read 0.3 (dim), with heavy noise (σ 0.3 in each eye).
    const scene: Scene = {
      ...goodLight,
      open: () => 0.3,
      noiseL: 0.3,
      noiseR: 0.3,
      closures: [],
      seed: 12,
    };
    const frames = sceneFrames(scene, 40_000);
    const { a, longA } = runBoth(frames, calEyes);
    expect(a.windowFrames).toBe(18);
    expect(['fair', 'poor']).toContain(tdReliability(a, 40_000).level);
    expect(tdReliability(a, 40_000).reason).toBe('noise');
    expect(longA).toHaveLength(0);
  });

  it('a drowsy driver (eyes closed 60 % of the time) keeps every long closure', () => {
    const scene: Scene = {
      ...goodLight,
      closures: Array.from({ length: 6 }, (_, i) => [i * 10_000 + 2000, i * 10_000 + 8000]),
      seed: 6,
    };
    const frames = sceneFrames(scene, 60_000);
    const { longA } = runBoth(frames, calEyes);
    expect(longA.length).toBe(6);
  });

  it('droopy lids (60 % closed, below P80) with blinks on top are not latched as "closed"', () => {
    // A blink during a droop crosses P80; a fixed 0.5 reopen level would then hold "closed"
    // until the droop ends (found in the stress simulation, 11 Dec). The noise-sized band does not.
    const g = gauss(21);
    const a = createTdAdaptiveState();
    const frames: { t: number }[] = [];
    const closed: boolean[] = [];
    for (let t = 0; t <= 90_000; t += DT) {
      const droop = t > 20_000 && t % 12_000 > 6000 && t % 12_000 < 10_000;
      const base = droop ? 0.05 + 0.6 * 0.8 : 0.05;
      const v = base + (0.8 - base) * blinkShape((t - 737) % 3300) + 0.03 * g();
      frames.push({ t });
      closed.push(stepTdAdaptive(a, t, v, v, calEyes));
    }
    expect(longRuns(frames, closed)).toHaveLength(0);
  });

  it('a flat reading with no blinks for 30 s is flagged as possibly stuck', () => {
    const a: TdAdaptiveState = createTdAdaptiveState();
    for (let t = 0; t <= 35_000; t += DT) stepTdAdaptive(a, t, 0.05, 0.05, calEyes);
    expect(tdReliability(a, 35_000)).toEqual({ level: 'fair', reason: 'no_blinks' });
  });

  it('an eye marked unusable in calibration is never used', () => {
    const c = { ...calEyes, left: eye({ usable: false }) };
    const a = createTdAdaptiveState();
    let closedSeen = false;
    for (let t = 0; t <= 3000; t += DT) {
      // Left reads "closed" all the time (bad eye), right is open: never closed.
      closedSeen ||= stepTdAdaptive(a, t, 0.9, 0.05, c);
    }
    expect(a.shareL).toBe(0);
    expect(closedSeen).toBe(false);
  });
});

// ------------------------------------------------------------------ through the episode detector

describe('episodes with TrueDepth eyes (dim-light noise)', () => {
  const profile = {
    earClosedThreshold: NaN,
    marClosed: NaN,
    neutralYawDeg: 0,
    neutralPitchDeg: 0,
    trueDepth: cal,
  };
  const frame = (t: number, eyeClosure: number): FaceFeatures => ({
    t,
    faceFound: true,
    ear: NaN,
    mar: NaN,
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    pEyesClosed: null,
    pYawn: null,
    source: 'truedepth',
    eyeClosure,
    jawOpen: 0.02,
  });
  let n = 0;

  for (const logic of ['adaptive', 'simple'] as const) {
    it(`${logic}: noisy open eyes give no long blinks, and a real 2.5 s closure is a microsleep`, () => {
      const r = noise(3);
      const s = createFaceState();
      const events: DetectorEvent[] = [];
      const p = { ...profile, trueDepth: { ...cal, logic } };
      for (let t = 0; t <= 60_000; t += DT) {
        const closedNow = t >= 50_000 && t < 52_500;
        const v = closedNow ? 0.8 + 0.05 * r() : 0.28 + 0.12 * r() + (r() > 0.98 ? 0.35 : 0);
        events.push(...stepFace(s, frame(t, v), { speedKmh: 50, profile: p, newId: () => `e${++n}` }));
      }
      expect(s.tdEye.logic).toBe(logic);
      expect(events.filter((e) => e.type === 'long_blink')).toHaveLength(0);
      const ms = events.filter((e) => e.type === 'microsleep' && e.final);
      expect(ms).toHaveLength(1);
      expect(ms[0].durationMs).toBeGreaterThan(2300);
    });
  }
});

describe('TrueDepth eye, glance guard (ARKit gaze-down value)', () => {
  /**
   * Calibrated in good light, dim from 20 s: open eyes read 0.30, natural blinks peak at 0.55, so
   * the closed level has followed the squeeze to its floor (0.62) by 60 s. A look down at the
   * dashboard lowers the lid as well: eyeBlink 0.57, which on its own reads like a closed eye.
   */
  function dimScene(opts: {
    glance?: [number, number];
    closure?: [number, number];
    closedAt?: number;
    gazeDownInClosure?: [number, number];
    withGaze: boolean;
  }) {
    const g = gauss(9);
    const a = createTdAdaptiveState();
    const frames: { t: number }[] = [];
    const closed: boolean[] = [];
    const within = (t: number, r?: [number, number]) => r != null && t >= r[0] && t < r[1];
    for (let t = 0; t <= 95_000; t += DT) {
      const dim = t >= 20_000;
      const open = dim ? 0.3 : 0.05;
      const peak = dim ? 0.55 : 0.8;
      const shape = t >= 700 ? blinkShape((t - 700) % 3000) : 0;
      let v = open + (peak - open) * shape;
      let look = 0.1;
      // The gaze moves first; the lid follows 50 ms later and comes back up 100 ms after the gaze.
      if (within(t, opts.glance)) look = 0.55;
      if (opts.glance && t >= opts.glance[0] + 50 && t < opts.glance[1] + 100) v = open + 0.27;
      if (within(t, opts.closure)) v = opts.closedAt ?? 0.62;
      if (within(t, opts.gazeDownInClosure)) look = 0.55;
      const l = v + 0.01 * g();
      const r = v + 0.01 * g();
      frames.push({ t });
      closed.push(stepTdAdaptive(a, t, l, r, calEyes, opts.withGaze ? look + 0.01 * g() : null));
    }
    return longRuns(frames, closed);
  }

  it('very dim light: a 1.5 s look down at the dashboard is not a closure; a real closure still is', () => {
    const scene = {
      glance: [60_000, 61_500] as [number, number],
      closure: [80_000, 82_500] as [number, number],
    };
    const guarded = dimScene({ ...scene, withGaze: true });
    expect(guarded).toHaveLength(1);
    expect(guarded[0][0]).toBeGreaterThanOrEqual(80_000);
    // Without ARKit's gaze value the same glance reads as a closed eye: why the guard exists.
    const noGaze = dimScene({ ...scene, withGaze: false });
    expect(noGaze).toHaveLength(2);
    expect(noGaze[0][0]).toBeLessThan(62_000);
  });

  it('a gaze-down reading that starts during a closure never cuts the closure short', () => {
    // 0.57 is a closed eye at the squeezed floor (0.4) but not at the guarded floor (0.5).
    const runs = dimScene({
      closure: [80_000, 82_500],
      closedAt: 0.57,
      gazeDownInClosure: [80_600, 83_000],
      withGaze: true,
    });
    expect(runs).toHaveLength(1);
    expect(runs[0][1] - runs[0][0]).toBeGreaterThanOrEqual(2000);
  });
});
