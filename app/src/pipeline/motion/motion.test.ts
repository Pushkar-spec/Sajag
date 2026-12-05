import { describe, expect, it } from 'vitest';
import { G_MS2 } from '../../config/thresholds';
import type { DetectorEvent, MotionSample, Vec3 } from '../../types';
import { createAxisState, learnForward, linearAcc, toVehicleFrame } from './axis';
import { createMotionState, flushMotion, stepMotion } from './events';

const g = G_MS2;

describe('gravity axis fix', () => {
  it('maps a tilted phone into the vehicle frame', () => {
    // Phone tilted back 30° in portrait: gravity mostly along +Y with some +Z.
    const a = (30 * Math.PI) / 180;
    const up: Vec3 = [0, Math.cos(a), Math.sin(a)];
    const ax = createAxisState([up[0] * g, up[1] * g, up[2] * g]);
    // Default forward = phone −Z projected onto the horizontal plane.
    const fwdPhone: Vec3 = [0, Math.sin(a), -Math.cos(a)];
    const v = toVehicleFrame([fwdPhone[0] * 0.5 * g, fwdPhone[1] * 0.5 * g, fwdPhone[2] * 0.5 * g], ax);
    expect(v.fwdG).toBeCloseTo(0.5, 3);
    expect(Math.abs(v.latG)).toBeLessThan(1e-6);
    expect(Math.abs(v.upG)).toBeLessThan(1e-6);
  });

  it('learns the forward axis from pulling away', () => {
    const ax = createAxisState([0, 0, g]); // phone flat, screen up
    for (let i = 0; i < 50; i++) learnForward(ax, [0.2 * g, 0, 0]);
    expect(ax.forwardLearned).toBe(true);
    expect(ax.forward[0]).toBeCloseTo(1, 6);
    expect(toVehicleFrame([-0.5 * g, 0, 0], ax).fwdG).toBeCloseTo(-0.5, 6);
  });

  it('removes gravity when only accelerationIncludingGravity is available', () => {
    const s: MotionSample = { kind: 'motion', t: 0, acc: null, accG: [1, g, 0], gyro: [0, 0, 0] };
    const a = linearAcc(s, [0, 1, 0]);
    expect(a).toEqual([1, 0, 0]);
  });
});

/** Feeds a vehicle-frame profile at 60 Hz. */
function feed(ms: number, f: (t: number) => { fwdG?: number; latG?: number; upG?: number }) {
  const s = createMotionState();
  const out: DetectorEvent[] = [];
  let n = 0;
  for (let t = 0; t <= ms; t += 1000 / 60) {
    const v = f(t);
    out.push(...stepMotion(s, t, { fwdG: v.fwdG ?? 0, latG: v.latG ?? 0, upG: v.upG ?? 0 }, () => `m${++n}`));
  }
  out.push(...flushMotion(s));
  return out;
}

describe('driving event rules', () => {
  it('harsh brake when a_fwd < −0.4 g for ≥ 300 ms', () => {
    const evs = feed(3000, (t) => (t >= 1000 && t < 1800 ? { fwdG: -0.55 } : {}));
    expect(evs.map((e) => e.type)).toEqual(['harsh_brake']);
    expect(evs[0].peakValue!).toBeLessThan(-0.4);
  });

  it('ignores a 100 ms spike', () => {
    expect(feed(3000, (t) => (t >= 1000 && t < 1100 ? { fwdG: -0.9 } : {}))).toHaveLength(0);
  });

  it('rapid acceleration over +0.3 g', () => {
    expect(feed(3000, (t) => (t >= 1000 && t < 1800 ? { fwdG: 0.4 } : {})).map((e) => e.type)).toEqual([
      'rapid_accel',
    ]);
  });

  it('pothole: vertical jolt dominates, no harsh brake', () => {
    const evs = feed(3000, (t) => (t >= 1000 && t < 1400 ? { fwdG: -0.5, upG: 1.2 } : {}));
    expect(evs).toHaveLength(0);
  });

  it('one-directional lateral load is a sharp turn', () => {
    expect(feed(6000, (t) => (t >= 1000 && t < 2500 ? { latG: 0.5 } : {})).map((e) => e.type)).toEqual([
      'sharp_turn',
    ]);
  });

  it('lateral sign flip within 2 s is a single swerve', () => {
    const evs = feed(6000, (t) =>
      t >= 1000 && t < 1600 ? { latG: 0.5 } : t >= 2000 && t < 2600 ? { latG: -0.5 } : {},
    );
    expect(evs.map((e) => e.type)).toEqual(['swerve']);
  });
});
