import { describe, expect, it } from 'vitest';
import type { TrueDepthFrame } from '../../native/trueDepth';
import type { DetectorEvent, FaceFeatures, TrueDepthCalibration } from '../../types';
import { createFaceState, stepFace, temporalMetrics } from './episodes';
import { headPoseFromArkitMatrix, NativeClock, trueDepthFeatures } from './trueDepth';

/** Column-major 4×4 from a 3×3 row-major rotation. */
function mat(r: number[][]): number[] {
  const m = new Array(16).fill(0);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) m[col * 4 + row] = r[row][col];
  m[15] = 1;
  return m;
}
const rad = (d: number) => (d * Math.PI) / 180;
const rotX = (d: number) =>
  mat([
    [1, 0, 0],
    [0, Math.cos(rad(d)), -Math.sin(rad(d))],
    [0, Math.sin(rad(d)), Math.cos(rad(d))],
  ]);
const rotY = (d: number) =>
  mat([
    [Math.cos(rad(d)), 0, Math.sin(rad(d))],
    [0, 1, 0],
    [-Math.sin(rad(d)), 0, Math.cos(rad(d))],
  ]);
const rotZ = (d: number) =>
  mat([
    [Math.cos(rad(d)), -Math.sin(rad(d)), 0],
    [Math.sin(rad(d)), Math.cos(rad(d)), 0],
    [0, 0, 1],
  ]);
const IDENTITY = mat([
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]);

const arFrame = (o: Partial<TrueDepthFrame> & { blink?: number; jaw?: number } = {}): TrueDepthFrame => ({
  timestamp: 100,
  seq: 1,
  tracked: true,
  blendShapes: {
    eyeBlinkLeft: o.blink ?? 0.05,
    eyeBlinkRight: o.blink ?? 0.05,
    eyeSquintLeft: 0,
    eyeSquintRight: 0,
    eyeWideLeft: 0,
    eyeWideRight: 0,
    jawOpen: o.jaw ?? 0.02,
    mouthClose: 0,
  },
  faceTransform: IDENTITY,
  ambientIntensity: 800,
  ambientColorTemperature: 5000,
  cameraTracking: 'normal',
  ...o,
});

describe('TrueDepth adapter', () => {
  it('head pose: identity is frontal; nodding down is negative pitch like the camera path', () => {
    const id = headPoseFromArkitMatrix(IDENTITY);
    expect([id.yawDeg, id.pitchDeg, id.rollDeg].map((x) => x + 0)).toEqual([0, 0, 0]);
    // Face +z (out of the face) tipped towards −y (down) = positive rotation about x.
    const down = headPoseFromArkitMatrix(rotX(20));
    expect(down.pitchDeg).toBeCloseTo(-20, 6);
    expect(headPoseFromArkitMatrix(rotY(35)).yawDeg).toBeCloseTo(35, 6);
    expect(headPoseFromArkitMatrix(rotZ(-25)).rollDeg).toBeCloseTo(-25, 6);
  });

  it('keeps ARKit coefficients in their own fields and never fakes EAR / MAR', () => {
    const f = trueDepthFeatures(arFrame({ blink: 0.4, jaw: 0.3 }), 1234);
    expect(f).toMatchObject({
      t: 1234,
      faceFound: true,
      source: 'truedepth',
      jawOpen: 0.3,
      ambientIntensity: 800,
    });
    expect(f.eyeClosure).toBeCloseTo(0.4, 9);
    expect(Number.isNaN(f.ear)).toBe(true);
    expect(Number.isNaN(f.mar)).toBe(true);
    expect(f.pEyesClosed).toBeNull();
  });

  it('averages the two eyes, so a one-eyed wink counts half', () => {
    const fr = arFrame();
    fr.blendShapes!.eyeBlinkLeft = 1;
    fr.blendShapes!.eyeBlinkRight = 0;
    expect(trueDepthFeatures(fr, 0).eyeClosure).toBe(0.5);
  });

  it('an untracked frame (e.g. too dark for ARKit) is "no face", with the light level kept', () => {
    const f = trueDepthFeatures(
      arFrame({ tracked: false, blendShapes: null, faceTransform: null, ambientIntensity: 3 }),
      5,
    );
    expect(f.faceFound).toBe(false);
    expect(f.ambientIntensity).toBe(3);
    expect(f.eyeClosure).toBeNull();
  });

  it('rejects malformed frames instead of guessing', () => {
    expect(trueDepthFeatures(arFrame({ faceTransform: [1, 2, 3] }), 0).faceFound).toBe(false);
  });

  it('native clock: keeps ARKit frame spacing, ignores bridge jitter, never goes backwards', () => {
    const c = new NativeClock();
    const a = c.toSession(10.0, 5000 + 8); // 8 ms bridge delay
    const b = c.toSession(10.1, 5100 + 30); // 30 ms delay on this one
    expect(b - a).toBeCloseTo(100, 6);
    const d = c.toSession(10.2, 5200 + 2); // smaller delay: offset corrected downwards
    expect(d).toBeGreaterThanOrEqual(b);
  });
});

// ------------------------------------------------------------ temporal detector on TrueDepth data

const td: TrueDepthCalibration = {
  blinkOpen: 0.05,
  blinkClosed: 0.85,
  eyeClosedThreshold: 0.69,
  jawNeutral: 0.02,
  jawYawn: 0.7,
  yawnJawThreshold: 0.36,
};
const profile = {
  earClosedThreshold: NaN,
  marClosed: NaN,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  trueDepth: td,
};
let n = 0;

const tdFrame = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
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
  eyeClosure: 0.05,
  jawOpen: 0.02,
  ...o,
});

function run(ms: number, fn: (t: number) => Partial<FaceFeatures>, p: object = profile) {
  const s = createFaceState();
  const events: DetectorEvent[] = [];
  let t = 0;
  for (; t <= ms; t += 1000 / 30) {
    events.push(
      ...stepFace(s, tdFrame(t, fn(t)), {
        speedKmh: 50,
        profile: p as typeof profile,
        newId: () => `td-${++n}`,
      }),
    );
  }
  return { s, events, t };
}
const finals = (evs: DetectorEvent[], type: string) => evs.filter((e) => e.type === type && e.final);

describe('episodes on TrueDepth frames', () => {
  it('a 2.5 s closure is a microsleep (same 2 s rule as the camera path)', () => {
    const { events } = run(6000, (t) => (t >= 1000 && t < 3500 ? { eyeClosure: 0.9 } : {}));
    expect(finals(events, 'microsleep')).toHaveLength(1);
    expect(finals(events, 'microsleep')[0].durationMs).toBeGreaterThanOrEqual(2450);
  });

  it('a 1.5 s closure is a long blink; a partial closure below the P80 cut-off is not a closure', () => {
    expect(
      finals(run(5000, (t) => (t >= 1000 && t < 2500 ? { eyeClosure: 0.9 } : {})).events, 'long_blink'),
    ).toHaveLength(1);
    const half = run(5000, (t) => (t >= 1000 && t < 4000 ? { eyeClosure: 0.6 } : {}));
    expect(half.events).toHaveLength(0);
  });

  it('a TrueDepth frame is never "closed" without a TrueDepth calibration', () => {
    const noTd = { ...profile, trueDepth: null };
    const { events, s } = run(5000, (t) => (t >= 1000 ? { eyeClosure: 1 } : {}), noTd);
    expect(events).toHaveLength(0);
    expect(s.closedCount).toBe(0);
  });

  it('a 3 s wide jaw is a yawn, with the peak in jawOpen units; 1 s of talking is not', () => {
    const { events } = run(6000, (t) => (t >= 1000 && t < 4000 ? { jawOpen: 0.65 } : {}));
    const y = finals(events, 'yawn');
    expect(y).toHaveLength(1);
    expect(y[0].peakValue).toBe(0.65);
    expect(run(6000, (t) => (t >= 1000 && t < 2000 ? { jawOpen: 0.65 } : {})).events).toHaveLength(0);
  });

  it('no yawn detection when the yawn step of calibration failed', () => {
    const p = { ...profile, trueDepth: { ...td, jawYawn: null, yawnJawThreshold: null } };
    expect(run(6000, (t) => (t >= 1000 && t < 4000 ? { jawOpen: 0.9 } : {}), p).events).toHaveLength(0);
  });

  it('head nod from ARKit pitch uses the shared HEAD_NOD rule', () => {
    const { events } = run(4000, (t) => (t >= 1000 && t < 1800 ? { pitchDeg: -25 } : {}));
    expect(finals(events, 'head_nod')).toHaveLength(1);
  });
});

describe('temporal metrics', () => {
  it('blink rate, closure durations and PERCLOS over a 60 s window', () => {
    // 20 blinks per minute of 200 ms each, plus one 1.5 s long blink at 30 s.
    const { s, t } = run(61_000, (t) => {
      if (t >= 30_000 && t < 31_500) return { eyeClosure: 0.9 };
      return t % 3000 < 200 ? { eyeClosure: 0.9 } : {};
    });
    const m = temporalMetrics(s, t);
    expect(m.blinksPerMin).toBeGreaterThanOrEqual(19);
    expect(m.blinksPerMin).toBeLessThanOrEqual(21);
    expect(m.longestClosureMs).toBeGreaterThanOrEqual(1450);
    expect(m.meanClosureMs).toBeGreaterThan(150);
    // ~20 × 0.2 s + ~1.3 s extra of 60 s closed ≈ 9 %.
    expect(m.perclos).toBeGreaterThan(0.07);
    expect(m.perclos).toBeLessThan(0.11);
    expect(m.currentClosureMs).toBe(0);
  });

  it('reports null (not zero) until there is enough face history', () => {
    const { s, t } = run(10_000, () => ({}));
    const m = temporalMetrics(s, t);
    expect(m.perclos).toBeNull();
    expect(m.blinksPerMin).toBeNull();
  });

  it('yawn duration and the ongoing yawn', () => {
    const { s, t } = run(12_000, (t) => ((t >= 1000 && t < 4000) || t >= 10_000 ? { jawOpen: 0.7 } : {}));
    const m = temporalMetrics(s, t);
    expect(m.yawns).toBe(1);
    expect(m.meanYawnMs).toBeGreaterThanOrEqual(2950);
    expect(m.currentYawnMs).toBeGreaterThanOrEqual(1950);
  });
});
