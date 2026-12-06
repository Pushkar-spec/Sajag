import { describe, expect, it } from 'vitest';
import spec from '../../../../ml/artifacts/models/crop_spec.json';
import fixtures from './__fixtures__/landmarks.json';
import {
  EYE_CROP_EXPAND,
  EYE_CROP_SIZE,
  LEFT_EYE_CONTOUR,
  RIGHT_EYE_CONTOUR,
  eyeBoxes,
  rgbaToGrey3,
} from './eyeCrop';

const pts = (fixtures.cases[0].landmarks as number[][]).map(([x, y]) => ({ x, y }));

describe('eye crops match the training crops (ml/eye_yawn/crops.py)', () => {
  it('uses the exported crop spec', () => {
    expect([...LEFT_EYE_CONTOUR]).toEqual(spec.eye.left);
    expect([...RIGHT_EYE_CONTOUR]).toEqual(spec.eye.right);
    expect(EYE_CROP_SIZE).toBe(spec.eye.size);
    expect(EYE_CROP_EXPAND).toBe(spec.eye.expand);
  });

  it('square boxes equal square_box() in Python for a 640×480 frame', () => {
    // Values from crops.square_box on fixture case 0 (left, right): (cx, cy, side) in pixels.
    const [l, r] = eyeBoxes(pts, 640, 480);
    expect(l.cx).toBeCloseTo(356.3786, 3);
    expect(l.cy).toBeCloseTo(264.186, 3);
    expect(l.side).toBeCloseTo(668.7982, 3);
    expect(r.cx).toBeCloseTo(310.5392, 3);
    expect(r.cy).toBeCloseTo(230.3618, 3);
    expect(r.side).toBeCloseTo(739.8474, 3);
  });

  it('greyscale is 0.299 R + 0.587 G + 0.114 B, rounded, in all 3 channels', () => {
    const rgba = [10, 200, 30, 255, 255, 0, 0, 255, 0, 0, 255, 255, 123, 45, 67, 255];
    const out = new Float32Array(4 * 3 + 3);
    rgbaToGrey3(rgba, out, 3);
    expect(Array.from(out.slice(3))).toEqual([124, 124, 124, 76, 76, 76, 29, 29, 29, 71, 71, 71]);
  });
});
