/**
 * Per-frame face features from MediaPipe Face Landmarker output: EAR, MAR and head pose
 * (docs/SCORING_AND_ALERTS.md §2). Pure math: never touches the DOM, camera or network.
 */
import { PITCH_SIGN } from '../../config/thresholds';

export type Point = { x: number; y: number; z?: number };

export const RIGHT_EYE = [33, 160, 158, 133, 153, 144] as const;
export const LEFT_EYE = [362, 385, 387, 263, 373, 380] as const;
export const MOUTH_VERTICAL: ReadonlyArray<readonly [number, number]> = [
  [82, 87],
  [13, 14],
  [312, 317],
];
export const MOUTH_CORNERS = [78, 308] as const;

/**
 * Landmarks are normalised to [0,1] by image width and height. Distances are measured in pixel
 * space (x·w, y·h) so ratios are not distorted by a non-square frame.
 */
function dist(a: Point, b: Point, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

export function eyeAspectRatio(lm: Point[], idx: readonly number[], aspect = 1): number {
  const [p1, p2, p3, p4, p5, p6] = idx.map((i) => lm[i]);
  const horiz = dist(p1, p4, aspect);
  if (horiz < 1e-9) return 0;
  return (dist(p2, p6, aspect) + dist(p3, p5, aspect)) / (2 * horiz);
}

export function ear(lm: Point[], aspect = 1): number {
  return (eyeAspectRatio(lm, LEFT_EYE, aspect) + eyeAspectRatio(lm, RIGHT_EYE, aspect)) / 2;
}

export function mar(lm: Point[], aspect = 1): number {
  const width = dist(lm[MOUTH_CORNERS[0]], lm[MOUTH_CORNERS[1]], aspect);
  if (width < 1e-9) return 0;
  const v = MOUTH_VERTICAL.map(([a, b]) => dist(lm[a], lm[b], aspect));
  return (v[0] + v[1] + v[2]) / 3 / width;
}

export interface HeadPose {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Euler angles from MediaPipe's 4×4 facial transformation matrix (column-major `data`).
 * Decomposition R = Rz(roll)·Ry(yaw)·Rx(pitch). Pitch is signed so that looking down is negative.
 */
export function headPoseFromMatrix(m: ArrayLike<number>): HeadPose {
  // r(row, col) for a column-major 4×4 matrix.
  const r = (row: number, col: number) => m[col * 4 + row];
  const toDeg = 180 / Math.PI;
  const pitch = Math.atan2(r(2, 1), r(2, 2));
  const yaw = Math.atan2(-r(2, 0), Math.hypot(r(2, 1), r(2, 2)));
  const roll = Math.atan2(r(1, 0), r(0, 0));
  return { yawDeg: yaw * toDeg, pitchDeg: PITCH_SIGN * pitch * toDeg, rollDeg: roll * toDeg };
}
