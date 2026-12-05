/**
 * Gravity axis fix (docs/ARCHITECTURE.md §3, M2 axis_fix).
 * Converts phone-frame acceleration into the vehicle frame (forward, lateral, up) in g, so a
 * phone mounted at any angle gives the same brake / turn numbers. Pure: no sensor access.
 *
 * - Up axis: normalised mean of accelerationIncludingGravity while the car is still (calibration).
 * - Forward axis: learned automatically as the dominant horizontal acceleration while GPS speed
 *   rises from a stop. Until then we assume a portrait dashboard mount with the screen facing
 *   the driver (phone −Z points forward), which is the mount we ask users to use.
 */
import * as T from '../../config/thresholds';
import { add, cross, dot, normalize, norm, scale, sub } from '../../lib/math';
import type { MotionSample, Vec3 } from '../../types';

export interface AxisState {
  up: Vec3;
  forward: Vec3;
  lateral: Vec3;
  forwardLearned: boolean;
  learnSum: Vec3;
  learnCount: number;
}

/** Projects `v` onto the plane orthogonal to unit vector `n`. */
const reject = (v: Vec3, n: Vec3): Vec3 => sub(v, scale(n, dot(v, n)));

export function createAxisState(gravityPhone: Vec3, forwardPhone: Vec3 | null = null): AxisState {
  const up = normalize(gravityPhone);
  let fwd = forwardPhone ? normalize(reject(forwardPhone, up)) : normalize(reject([0, 0, -1], up));
  // Phone lying flat: −Z is parallel to up, fall back to +Y (top of phone) as forward.
  if (norm(fwd) < 0.5) fwd = normalize(reject([0, 1, 0], up));
  return {
    up,
    forward: fwd,
    lateral: normalize(cross(up, fwd)),
    forwardLearned: forwardPhone != null,
    learnSum: [0, 0, 0],
    learnCount: 0,
  };
}

/** Linear acceleration (gravity removed) in m/s², phone frame. */
export function linearAcc(s: MotionSample, up: Vec3): Vec3 {
  if (s.acc) return s.acc;
  return reject(s.accG, up); // crude: drop the gravity-aligned component
}

export interface VehicleAcc {
  fwdG: number;
  latG: number;
  upG: number;
}

export function toVehicleFrame(a: Vec3, ax: AxisState): VehicleAcc {
  return {
    fwdG: dot(a, ax.forward) / T.G_MS2,
    latG: dot(a, ax.lateral) / T.G_MS2,
    upG: dot(a, ax.up) / T.G_MS2,
  };
}

/**
 * Feeds one sample into forward-axis learning. Call only while the car is pulling away from a
 * stop (speed low and rising). Returns true when the forward axis has just been learned.
 */
export function learnForward(ax: AxisState, a: Vec3): boolean {
  if (ax.forwardLearned) return false;
  const h = reject(a, ax.up);
  if (norm(h) / T.G_MS2 < T.FORWARD_LEARN_MIN_G) return false;
  ax.learnSum = add(ax.learnSum, h);
  ax.learnCount += 1;
  if (ax.learnCount >= T.FORWARD_LEARN_SAMPLES) {
    ax.forward = normalize(ax.learnSum);
    ax.lateral = normalize(cross(ax.up, ax.forward));
    ax.forwardLearned = true;
    return true;
  }
  return false;
}

/** One-pole IIR low-pass filter, cut-off in Hz. */
export class LowPass {
  private y: number | null = null;
  private lastT: number | null = null;
  constructor(private readonly cutoffHz: number) {}
  step(t: number, x: number): number {
    if (this.y == null || this.lastT == null) {
      this.y = x;
      this.lastT = t;
      return x;
    }
    const dt = Math.max(0, (t - this.lastT) / 1000);
    this.lastT = t;
    const rc = 1 / (2 * Math.PI * this.cutoffHz);
    const alpha = dt / (rc + dt);
    this.y = this.y + alpha * (x - this.y);
    return this.y;
  }
}
