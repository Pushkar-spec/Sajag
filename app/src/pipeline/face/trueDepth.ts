/**
 * TrueDepth adapter: turns one ARKit `faceMetrics` frame (native/trueDepth.ts) into the app's
 * per-frame FaceFeatures, so the existing temporal detector (episodes.ts), fusion and alert
 * ladder run unchanged on iPhone TrueDepth data.
 *
 * What it must never do: pretend ARKit numbers are camera measurements. ARKit blend shapes are
 * coefficients (0 = neutral … 1 = maximum movement), not an eye aspect ratio (EAR) or mouth
 * aspect ratio (MAR), and not images. So `ear` and `mar` are NaN for TrueDepth frames, the
 * coefficients travel in their own fields (`eyeClosure`, `jawOpen`), and eye / yawn decisions
 * use per-driver cut-offs from the TrueDepth calibration (calibration/trueDepthCalibration.ts).
 * The RGB eye-state model never sees TrueDepth data (`pEyesClosed` is always null here).
 *
 * Pure: no DOM, no plugin calls, no clock.
 */
import { TD_PITCH_SIGN } from '../../config/thresholds';
import type { TrueDepthFrame } from '../../native/trueDepth';
import type { FaceFeatures } from '../../types';
import type { HeadPose } from './features';

/**
 * Euler angles from ARKit's face pose in camera space (4×4, column-major; x right on screen,
 * y up, z towards the viewer; a face looking straight at the camera is the identity rotation).
 * Same decomposition as the MediaPipe path, R = Rz(roll)·Ry(yaw)·Rx(pitch). Looking down is a
 * positive rotation about x in this frame, so TD_PITCH_SIGN (−1) makes it negative like the
 * rest of the app. Verify the sign on the first device test (docs/IPHONE_TRUEDEPTH.md).
 */
export function headPoseFromArkitMatrix(m: ArrayLike<number>): HeadPose {
  const r = (row: number, col: number) => m[col * 4 + row];
  const toDeg = 180 / Math.PI;
  const pitch = Math.atan2(r(2, 1), r(2, 2));
  const yaw = Math.atan2(-r(2, 0), Math.hypot(r(2, 1), r(2, 2)));
  const roll = Math.atan2(r(1, 0), r(0, 0));
  return { yawDeg: yaw * toDeg, pitchDeg: TD_PITCH_SIGN * pitch * toDeg, rollDeg: roll * toDeg };
}

const finite01 = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : null;

const finite = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** One ARKit frame → FaceFeatures on the session clock `t` (ms). */
export function trueDepthFeatures(frame: TrueDepthFrame, t: number): FaceFeatures {
  const ambient = finite(frame.ambientIntensity);
  // Camera state travels with every frame, tracked or not (the low-light study needs both).
  const camera = { exposureMs: finite(frame.exposureMs), grain: finite01(frame.grain) };
  const bs = frame.blendShapes;
  const left = finite01(bs?.eyeBlinkLeft);
  const right = finite01(bs?.eyeBlinkRight);
  const jaw = finite01(bs?.jawOpen);
  const downL = finite01(bs?.eyeLookDownLeft);
  const downR = finite01(bs?.eyeLookDownRight);
  const m = frame.faceTransform;
  const ok = frame.tracked && left != null && right != null && Array.isArray(m) && m.length === 16;
  if (!ok) {
    return {
      t,
      faceFound: false,
      ear: NaN,
      mar: NaN,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      pEyesClosed: null,
      pYawn: null,
      source: 'truedepth',
      eyeClosure: null,
      jawOpen: null,
      ambientIntensity: ambient,
      eyeClosureL: null,
      eyeClosureR: null,
      eyeLookDown: null,
      ...camera,
    };
  }
  return {
    t,
    faceFound: true,
    ear: NaN,
    mar: NaN,
    ...headPoseFromArkitMatrix(m),
    pEyesClosed: null,
    pYawn: null,
    source: 'truedepth',
    // Mean of both eyes: a drowsy closure is two-sided; a one-eyed wink or squint is halved.
    // The per-eye values travel too: the adaptive decision (tdEye.ts) weighs each eye separately.
    eyeClosure: (left + right) / 2,
    jawOpen: jaw,
    ambientIntensity: ambient,
    eyeClosureL: left,
    eyeClosureR: right,
    eyeLookDown: downL != null && downR != null ? (downL + downR) / 2 : null,
    ...camera,
  };
}

/**
 * Maps the native clock (seconds since boot) onto the session clock (performance.now() ms).
 * Keeps the smallest observed offset, so bridge delay jitter does not stretch or squeeze
 * blink durations; durations stay on ARKit's own frame clock.
 */
export class NativeClock {
  private offset: number | null = null;
  private last = -Infinity;
  toSession(nativeS: number, arrivalMs: number): number {
    const native = nativeS * 1000;
    const off = arrivalMs - native;
    if (this.offset == null || off < this.offset) this.offset = off;
    // Never step backwards when the offset is corrected (detectors expect rising time).
    this.last = Math.max(this.last, native + this.offset);
    return this.last;
  }
}
