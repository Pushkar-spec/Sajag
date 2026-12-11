import { describe, expect, it } from 'vitest';
import type { DetectorEvent, FaceFeatures, TrueDepthCalibration } from '../../types';
import { createFaceState, stepFace } from './episodes';
import { createTdEyeState, stepTdEye } from './tdEye';

const cal: TrueDepthCalibration = {
  blinkOpen: 0.05,
  blinkClosed: 0.85,
  eyeClosedThreshold: 0.69,
  jawNeutral: 0.02,
  jawYawn: 0.7,
  yawnJawThreshold: 0.36,
};
const DT = 1000 / 60;

/** Deterministic noise in [-1, 1]. */
function noise(seed = 1) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x / 2147483648) * 2 - 1;
  };
}

function feed(values: (t: number) => number, ms: number) {
  const s = createTdEyeState();
  const closed: boolean[] = [];
  for (let t = 0; t <= ms; t += DT) closed.push(stepTdEye(s, t, values(t), cal));
  return { s, closed };
}

describe('TrueDepth eye conditioning', () => {
  it('ignores a one-frame spike', () => {
    const { closed } = feed((t) => (Math.abs(t - 500) < DT / 2 ? 0.95 : 0.05), 1000);
    expect(closed.some(Boolean)).toBe(false);
  });

  it('hysteresis: a closed eye wobbling between 0.55 and 0.75 stays closed', () => {
    const { closed } = feed((t) => (t < 200 ? 0.05 : t < 400 ? 0.9 : t % 100 < 50 ? 0.55 : 0.75), 1500);
    const after = closed.slice(Math.ceil(450 / DT));
    expect(after.every(Boolean)).toBe(true);
  });

  it('the open level follows dimmer light, so a drifted open eye is not "closed"', () => {
    // Dim light: open-eye readings drift up to ~0.30 ± 0.12 (would cross 0.69? no) and a few
    // reach 0.70, which the fixed calibration cut-off (0.69) would call closed.
    const r = noise(7);
    const { s, closed } = feed(() => 0.3 + 0.12 * r() + (r() > 0.97 ? 0.3 : 0), 40_000);
    expect(s.openLevel).toBeGreaterThan(0.25);
    expect(s.openLevel).toBeLessThan(0.35);
    const late = closed.slice(Math.ceil(20_000 / DT));
    expect(late.filter(Boolean).length / late.length).toBeLessThan(0.01);
  });

  it('a drowsy driver with long closures cannot drag the open level up past the cap', () => {
    // Eyes closed 60 % of the time: the median is "closed", but the cap holds.
    const { s, closed } = feed((t) => (t % 10_000 < 6000 ? 0.85 : 0.05), 60_000);
    expect(s.openLevel).toBeLessThanOrEqual(0.05 + 0.5 * 0.8 + 1e-9);
    const i = Math.ceil(52_000 / DT); // inside a closure late in the run
    expect(closed[i]).toBe(true);
  });

  it('the open level may fall freely in brighter light', () => {
    const { s } = feed(() => 0.01, 40_000);
    expect(s.openLevel).toBeCloseTo(0.01, 6);
  });
});

describe('episodes with conditioned TrueDepth eyes (dim-light noise)', () => {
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

  it('noisy open eyes give no long blinks, and a real 2.5 s closure is still a microsleep', () => {
    const r = noise(3);
    const s = createFaceState();
    const events: DetectorEvent[] = [];
    for (let t = 0; t <= 60_000; t += DT) {
      const closedNow = t >= 50_000 && t < 52_500;
      const v = closedNow ? 0.8 + 0.05 * r() : 0.28 + 0.12 * r() + (r() > 0.98 ? 0.35 : 0);
      events.push(...stepFace(s, frame(t, v), { speedKmh: 50, profile, newId: () => `e${++n}` }));
    }
    expect(events.filter((e) => e.type === 'long_blink')).toHaveLength(0);
    const ms = events.filter((e) => e.type === 'microsleep' && e.final);
    expect(ms).toHaveLength(1);
    expect(ms[0].durationMs).toBeGreaterThan(2300);
  });
});
