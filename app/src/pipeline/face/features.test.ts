import { describe, expect, it } from 'vitest';
import fixtures from './__fixtures__/landmarks.json';
import { ear, headPoseFromMatrix, mar } from './features';

describe('EAR / MAR match the Python reference (ml/reference/features.py)', () => {
  for (const [i, c] of fixtures.cases.entries()) {
    it(`case ${i}`, () => {
      const lm = c.landmarks.map(([x, y]) => ({ x, y }));
      expect(ear(lm, c.aspect)).toBeCloseTo(c.ear, 3);
      expect(mar(lm, c.aspect)).toBeCloseTo(c.mar, 3);
    });
  }
});

describe('headPoseFromMatrix', () => {
  const rotX = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    // column-major 4x4
    return [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
  };
  const rotY = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
  };
  it('identity is neutral', () => {
    const p = headPoseFromMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(Math.abs(p.yawDeg)).toBeLessThan(1e-9);
    expect(Math.abs(p.pitchDeg)).toBeLessThan(1e-9);
  });
  it('recovers pitch magnitude and yaw', () => {
    expect(Math.abs(headPoseFromMatrix(rotX(20)).pitchDeg)).toBeCloseTo(20, 6);
    expect(headPoseFromMatrix(rotY(35)).yawDeg).toBeCloseTo(35, 6);
  });
});
