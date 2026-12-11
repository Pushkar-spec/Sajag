import { describe, expect, it } from 'vitest';
import { rng } from '../../intelligence/eval/simulator';
import {
  matchDriver,
  SHAPE_PAIRS,
  shapeVector,
  SIGNATURE,
  signatureDistance,
  signatureFrom,
  updateSignature,
} from '../faceSignature';

type P = { x: number; y: number; z: number };
const IDS = [...new Set(SHAPE_PAIRS.flat())];

/** A synthetic 3D face: each landmark used gets a position; `scale` stretches the face vertically. */
function face(seed: number, vStretch = 1): Map<number, P> {
  const r = rng(seed).next;
  const m = new Map<number, P>();
  for (const i of IDS) m.set(i, { x: r() - 0.5, y: (r() - 0.5) * vStretch, z: (r() - 0.5) * 0.3 });
  return m;
}

/** Landmarks of `f` rotated by yaw/pitch, scaled, moved, with random jitter (as MediaPipe sees it). */
function view(
  f: Map<number, P>,
  o: { yaw?: number; pitch?: number; s?: number; jitter?: number; seed?: number },
) {
  const r = rng(o.seed ?? 1).next;
  const cy = Math.cos(((o.yaw ?? 0) * Math.PI) / 180);
  const sy = Math.sin(((o.yaw ?? 0) * Math.PI) / 180);
  const cp = Math.cos(((o.pitch ?? 0) * Math.PI) / 180);
  const sp = Math.sin(((o.pitch ?? 0) * Math.PI) / 180);
  const s = o.s ?? 0.3;
  const lm: P[] = [];
  for (const [i, p] of f) {
    const x1 = p.x * cy + p.z * sy;
    const z1 = -p.x * sy + p.z * cy;
    const y2 = p.y * cp - z1 * sp;
    const z2 = p.y * sp + z1 * cp;
    const j = () => (r() - 0.5) * 2 * (o.jitter ?? 0);
    lm[i] = { x: 0.5 + s * x1 + j(), y: 0.5 + s * y2 + j(), z: s * z2 + j() };
  }
  return lm;
}

const calibrate = (f: Map<number, P>, seed: number, o: { yaw?: number; s?: number } = {}) =>
  signatureFrom(
    Array.from({ length: 60 }, (_, k) =>
      shapeVector(view(f, { ...o, pitch: (k % 5) - 2, jitter: 0.002, seed: seed * 1000 + k })),
    ).filter((v): v is number[] => v != null),
  )!;

describe('face signature', () => {
  it('ignores position, size and head turn (3D distances)', () => {
    const f = face(7);
    const a = shapeVector(view(f, {}))!;
    const b = shapeVector(view(f, { yaw: 8, pitch: -6, s: 0.45 }))!;
    expect(signatureDistance(a, b)).toBeLessThan(1e-9);
  });

  it('the same face on two trips matches, despite landmark jitter and a different distance', () => {
    const f = face(11);
    const trip1 = calibrate(f, 1);
    const trip2 = calibrate(f, 2, { yaw: 5, s: 0.4 });
    expect(signatureDistance(trip1, trip2)).toBeLessThan(SIGNATURE.matchThreshold / 2);
    const m = matchDriver(trip2, [{ id: 'a', faceSignature: { v: trip1 } }]);
    expect(m?.profile.id).toBe('a');
  });

  it('a face 10 % longer is a different driver', () => {
    const base = face(21);
    const longer = new Map([...base].map(([i, p]) => [i, { ...p, y: p.y * 1.1 }]));
    const d = signatureDistance(calibrate(base, 3), calibrate(longer, 4));
    expect(d).toBeGreaterThan(SIGNATURE.matchThreshold);
  });

  it('picks the closest of several drivers and needs enough frames', () => {
    const a = face(31);
    const b = face(32);
    const profiles = [
      { id: 'a', faceSignature: { v: calibrate(a, 5) } },
      { id: 'b', faceSignature: { v: calibrate(b, 6) } },
    ];
    expect(matchDriver(calibrate(b, 7), profiles)?.profile.id).toBe('b');
    expect(signatureFrom([[1, 2]])).toBeNull();
  });

  it('the stored signature is a capped running average', () => {
    let s = updateSignature(undefined, [1, 1]);
    for (let i = 0; i < 50; i++) s = updateSignature(s, [2, 2]);
    expect(s.n).toBe(SIGNATURE.maxCount);
    expect(s.v[0]).toBeGreaterThan(1.99);
  });
});
