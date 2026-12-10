/**
 * Input of the driving-event 1D-CNN (docs/MODELS_AND_TRAINING.md §3): the TypeScript port of
 * `phone_to_model_input` and the 50 Hz resampling in ml/driving_events/preprocess.py.
 *
 * Each motion sample is rotated into the vehicle frame (forward, lateral, up) for acceleration
 * (g) and rotation rate (deg/s), then every channel goes through the same 5 Hz one-pole low-pass
 * the rules use. Once a second the last 2 s are resampled onto a 50 Hz grid: a (100, 6) window,
 * row-major. Pure: no sensor, DOM or TF.js access.
 */
import * as T from '../../config/thresholds';
import { dot } from '../../lib/math';
import type { Vec3 } from '../../types';
import { LowPass, type AxisState } from './axis';

export const MODEL_CHANNELS = 6;

export interface ModelWindowState {
  lp: LowPass[];
  t: number[];
  /** Flat (n, 6) filtered channels, parallel to `t`. */
  x: number[];
}

export function createModelWindowState(): ModelWindowState {
  return {
    lp: Array.from({ length: MODEL_CHANNELS }, () => new LowPass(T.MOTION_LOWPASS_HZ)),
    t: [],
    x: [],
  };
}

/**
 * Browser `DeviceMotionEvent.rotationRate` is (alpha, beta, gamma) = rates about the phone's
 * (z, x, y) axes: reorder to (x, y, z) before rotating.
 */
export const gyroToXyz = (g: Vec3): Vec3 => [g[1], g[2], g[0]];

/** Rotates one phone-frame sample into the vehicle frame and low-passes it (6 channels). */
export function vehicleChannels(
  s: ModelWindowState,
  t: number,
  linAccMs2: Vec3,
  gyroXyzDegS: Vec3,
  ax: Pick<AxisState, 'forward' | 'lateral' | 'up'>,
): number[] {
  const raw = [
    dot(linAccMs2, ax.forward) / T.G_MS2,
    dot(linAccMs2, ax.lateral) / T.G_MS2,
    dot(linAccMs2, ax.up) / T.G_MS2,
    dot(gyroXyzDegS, ax.forward),
    dot(gyroXyzDegS, ax.lateral),
    dot(gyroXyzDegS, ax.up),
  ];
  return raw.map((v, c) => s.lp[c].step(t, v));
}

/** Adds one sample to the rolling buffer (keeps a little more than one window). */
export function pushSample(
  s: ModelWindowState,
  t: number,
  linAccMs2: Vec3,
  gyroXyzDegS: Vec3,
  ax: Pick<AxisState, 'forward' | 'lateral' | 'up'>,
) {
  const ch = vehicleChannels(s, t, linAccMs2, gyroXyzDegS, ax);
  s.t.push(t);
  s.x.push(...ch);
  const keepFrom = t - windowSpanMs() - 500;
  let drop = 0;
  while (drop < s.t.length && s.t[drop] < keepFrom) drop++;
  if (drop > 0) {
    s.t.splice(0, drop);
    s.x.splice(0, drop * MODEL_CHANNELS);
  }
}

/** Time from the first to the last grid point of one window (1980 ms at 50 Hz). */
export const windowSpanMs = () => ((T.DRIVING_MODEL_WINDOW - 1) * 1000) / T.DRIVING_MODEL_FS_HZ;

/**
 * The (100, 6) model input ending at `tEnd`, linearly interpolated onto a 50 Hz grid, or null if
 * the buffer does not cover the window or has a gap longer than DRIVING_MODEL_MAX_GAP_MS.
 */
export function buildWindow(s: ModelWindowState, tEnd: number): Float32Array | null {
  const n = T.DRIVING_MODEL_WINDOW;
  const step = 1000 / T.DRIVING_MODEL_FS_HZ;
  const t0 = tEnd - windowSpanMs();
  const ts = s.t;
  if (ts.length < 2 || ts[0] > t0 + 1e-6 || ts[ts.length - 1] < tEnd - 1e-6) return null;
  let j = 0;
  while (j + 1 < ts.length && ts[j + 1] <= t0) j++;
  for (let k = j; k + 1 < ts.length && ts[k] <= tEnd; k++) {
    if (ts[k + 1] - ts[k] > T.DRIVING_MODEL_MAX_GAP_MS) return null;
  }
  const out = new Float32Array(n * MODEL_CHANNELS);
  for (let i = 0; i < n; i++) {
    const tg = t0 + i * step;
    while (j + 1 < ts.length && ts[j + 1] < tg) j++;
    const ta = ts[j];
    const tb = ts[Math.min(j + 1, ts.length - 1)];
    const w = tb > ta ? Math.min(1, Math.max(0, (tg - ta) / (tb - ta))) : 0;
    for (let c = 0; c < MODEL_CHANNELS; c++) {
      const a = s.x[j * MODEL_CHANNELS + c];
      const b = s.x[Math.min(j + 1, ts.length - 1) * MODEL_CHANNELS + c];
      out[i * MODEL_CHANNELS + c] = a + w * (b - a);
    }
  }
  return out;
}

/** Peak values of one window, for the physical floor on model events. */
export interface WindowPeaks {
  minFwd: number;
  maxFwd: number;
  minLat: number;
  maxLat: number;
}

export function windowPeaks(w: Float32Array): WindowPeaks {
  const p = { minFwd: Infinity, maxFwd: -Infinity, minLat: Infinity, maxLat: -Infinity };
  for (let i = 0; i < w.length; i += MODEL_CHANNELS) {
    p.minFwd = Math.min(p.minFwd, w[i]);
    p.maxFwd = Math.max(p.maxFwd, w[i]);
    p.minLat = Math.min(p.minLat, w[i + 1]);
    p.maxLat = Math.max(p.maxLat, w[i + 1]);
  }
  return p;
}
