/**
 * Driver recognition by face proportions (Patil, 11 Dec 2026). During the 10 s calibration the
 * driver looks ahead with a neutral face; we measure ratios of distances between rigid face
 * landmarks (eye corners, nose, chin, cheekbones, jaw) divided by the outer-eye-corner distance.
 * Their median over the calibration is the signature. Numbers only: no image, no face embedding,
 * nothing leaves the phone. It tells apart the few people who share one phone; it is NOT an
 * identity check and is not validated on real faces yet (the threshold is a starting value).
 */
import { median } from './robustStats';

interface P3 {
  x: number;
  y: number;
  z?: number;
}

/** MediaPipe Face Mesh indices. Normaliser first: outer eye corners. */
export const SHAPE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [33, 263], // outer eye corners (normaliser)
  [133, 362], // inner eye corners
  [33, 133], // right eye width
  [362, 263], // left eye width
  [168, 1], // nose bridge to tip
  [1, 152], // nose tip to chin
  [168, 152], // bridge to chin
  [10, 152], // forehead to chin
  [234, 454], // face width at the cheekbones
  [172, 397], // jaw width
  [98, 327], // nose width
  [61, 291], // mouth width (neutral face during calibration)
  [1, 13], // nose tip to upper lip
  [10, 168], // forehead to bridge
];

export const SIGNATURE = {
  /** Frames with a face, near the calibrated neutral pose, needed for a signature. */
  minFrames: 30,
  maxPoseDeg: 8,
  /**
   * Mean |ln(ratio)| below this = same driver. Starting value: landmark jitter averaged over a
   * calibration is well under 1 %, typical proportions differ between people by several %. Tune
   * with real people (the debug panel shows the distance of every match).
   */
  matchThreshold: 0.03,
  /** Trips averaged into a stored signature (later trips keep adapting it slowly). */
  maxCount: 10,
};

/** Face proportions of one frame (3D distances, x and z scaled by the frame's aspect ratio). */
export function shapeVector(lm: P3[], aspect = 1): number[] | null {
  const d = ([a, b]: readonly [number, number]) => {
    const p = lm[a];
    const q = lm[b];
    if (!p || !q) return NaN;
    return Math.hypot((p.x - q.x) * aspect, p.y - q.y, ((p.z ?? 0) - (q.z ?? 0)) * aspect);
  };
  const norm = d(SHAPE_PAIRS[0]);
  if (!(norm > 0)) return null;
  const v = SHAPE_PAIRS.slice(1).map((pair) => d(pair) / norm);
  return v.every((x) => Number.isFinite(x) && x > 0) ? v : null;
}

/** Per-dimension median of the calibration's shape vectors, or null with too few frames. */
export function signatureFrom(vectors: number[][]): number[] | null {
  if (vectors.length < SIGNATURE.minFrames) return null;
  const n = vectors[0].length;
  if (!vectors.every((v) => v.length === n)) return null;
  const sig = Array.from({ length: n }, (_, i) => median(vectors.map((v) => v[i])) ?? NaN);
  return sig.every((x) => Number.isFinite(x) && x > 0) ? sig : null;
}

/** Mean absolute log-ratio between two signatures (0 = identical proportions). */
export function signatureDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(Math.log(a[i] / b[i]));
  return s / a.length;
}

export interface DriverMatch<T> {
  profile: T;
  distance: number;
}

/** The closest profile with a signature, whatever the distance. */
export function nearestDriver<T extends { faceSignature?: { v: number[] } }>(
  sig: number[],
  profiles: T[],
): DriverMatch<T> | null {
  let best: DriverMatch<T> | null = null;
  for (const p of profiles) {
    if (!p.faceSignature) continue;
    const distance = signatureDistance(sig, p.faceSignature.v);
    if (!best || distance < best.distance) best = { profile: p, distance };
  }
  return best;
}

/** The closest profile with a signature, if within the match threshold. */
export function matchDriver<T extends { faceSignature?: { v: number[] } }>(
  sig: number[],
  profiles: T[],
): DriverMatch<T> | null {
  const best = nearestDriver(sig, profiles);
  return best && best.distance <= SIGNATURE.matchThreshold ? best : null;
}

/** Running average of a stored signature with this trip's (count capped so it keeps adapting). */
export function updateSignature(
  prev: { version: 1; v: number[]; n: number } | undefined,
  sig: number[],
): { version: 1; v: number[]; n: number } {
  if (!prev || prev.v.length !== sig.length) return { version: 1, v: [...sig], n: 1 };
  const n = Math.min(prev.n, SIGNATURE.maxCount - 1);
  return { version: 1, v: prev.v.map((x, i) => (x * n + sig[i]) / (n + 1)), n: n + 1 };
}
