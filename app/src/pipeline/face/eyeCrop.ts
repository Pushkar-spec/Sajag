/**
 * Eye crops for the eye-state model, made the same way as the training crops
 * (ml/eye_yawn/crops.py, ml/artifacts/models/crop_spec.json): bounding box of the eye contour in
 * pixels, a square around its centre with side = max(w, h) × 1.2, resized to 64×64, greyscale
 * (0.299 R + 0.587 G + 0.114 B) replicated to 3 channels, values 0–255. Outside the frame is 0.
 * Pure geometry and pixel maths: the canvas work lives in EyeStateModel.
 */
import type { Point } from './features';

export const RIGHT_EYE_CONTOUR = [
  33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246,
] as const;
export const LEFT_EYE_CONTOUR = [
  362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398,
] as const;
export const EYE_CROP_SIZE = 64;
export const EYE_CROP_EXPAND = 0.2;

/** Square crop box in frame pixels: centre and side. */
export interface CropBox {
  cx: number;
  cy: number;
  side: number;
}

/** Same as crops.py `square_box`: landmarks are normalised, so scale by the frame size first. */
export function squareBox(
  lm: Point[],
  idx: readonly number[],
  width: number,
  height: number,
  expand: number,
): CropBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of idx) {
    const x = lm[i].x * width;
    const y = lm[i].y * height;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return {
    cx: (x0 + x1) / 2,
    cy: (y0 + y1) / 2,
    side: Math.max(Math.max(x1 - x0, y1 - y0) * (1 + expand), 2),
  };
}

export function eyeBoxes(lm: Point[], width: number, height: number): [CropBox, CropBox] {
  return [
    squareBox(lm, LEFT_EYE_CONTOUR, width, height, EYE_CROP_EXPAND),
    squareBox(lm, RIGHT_EYE_CONTOUR, width, height, EYE_CROP_EXPAND),
  ];
}

/** RGBA pixels → greyscale 0–255 repeated to 3 channels (HWC), written into `out` from `offset`. */
export function rgbaToGrey3(rgba: ArrayLike<number>, out: Float32Array, offset = 0): void {
  for (let i = 0, j = offset; i < rgba.length; i += 4, j += 3) {
    const g = Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
    out[j] = g;
    out[j + 1] = g;
    out[j + 2] = g;
  }
}
