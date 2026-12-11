/**
 * Face recognition network for telling apart the drivers who share one phone (Patil, 11 Dec
 * 2026: "improve face recognition"). It is face-api.js's FaceRecognitionNet (a ResNet-34 style
 * network trained by dlib; 128 numbers per face, Euclidean distance < 0.6 = same person on the
 * LFW benchmark), re-implemented here on the app's own TensorFlow.js core so no second copy of
 * TensorFlow.js is loaded. Weights: public/models/face_recognition (scripts/fetch-models.mjs).
 *
 * Privacy: the face crop is drawn into an off-screen canvas in memory and discarded; the 128
 * numbers ("face code") are kept only in the driver profile on this phone. Never uploaded.
 * Any failure (no WebGL, missing weights) leaves the app on face proportions (faceSignature.ts).
 */
import type { Point } from './features';

type Runtime = typeof import('./tfjsRuntime');
type TF = Runtime['tf'];
type T4 = ReturnType<TF['zeros']>;

export type FaceIdStatus = 'loading' | 'ready' | 'failed';

export const FACE_ID_SIZE = 150;
/** MediaPipe points that span the same face area as face-api's 68 landmarks (brows + jawline). */
const BOX_POINTS = [
  70, 63, 105, 66, 107, 336, 296, 334, 293, 300, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377,
  400, 378, 379, 365, 397, 288, 361, 323, 454,
];
/** face-api's crop: the landmarks' bounding box grown by 20 % of its width and height. */
const BOX_PADDING = 0.2;
const MEAN_RGB = [122.782, 117.001, 104.298];

/** Crop rectangle (pixels) for a face, as face-api.js aligns it; null if the face is degenerate. */
export function faceIdBox(lm: Point[], width: number, height: number) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of BOX_POINTS) {
    const p = lm[i];
    if (!p) return null;
    x0 = Math.min(x0, p.x * width);
    x1 = Math.max(x1, p.x * width);
    y0 = Math.min(y0, p.y * height);
    y1 = Math.max(y1, p.y * height);
  }
  const w = x1 - x0;
  const h = y1 - y0;
  if (!(w > 8 && h > 8)) return null;
  return {
    x: x0 - (w * BOX_PADDING) / 2,
    y: y0 - (h * BOX_PADDING) / 2,
    w: w * (1 + BOX_PADDING),
    h: h * (1 + BOX_PADDING),
  };
}

/** Euclidean distance between two face codes. */
export function faceIdDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export class FaceIdModel {
  status: FaceIdStatus = 'loading';
  error: string | null = null;
  latencyMs = 0;
  private rt: Runtime | null = null;
  private w: Record<string, T4> | null = null;
  private ctx: Ctx2D | null = null;
  private busy = false;

  async load(base = `${import.meta.env.BASE_URL}models/face_recognition/`): Promise<void> {
    try {
      this.rt = await import('./tfjsRuntime');
      await this.rt.initBackend();
      const res = await fetch(`${base}face_recognition_model-weights_manifest.json`);
      if (!res.ok) throw new Error(`weights manifest HTTP ${res.status}`);
      const manifest = await res.json();
      this.w = (await this.rt.tf.io.loadWeights(manifest, base)) as unknown as Record<string, T4>;
      this.ctx = makeContext();
      if (!this.ctx) throw new Error('no 2D canvas');
      // Warm-up: the first run compiles the WebGL shaders.
      const { tf } = this.rt;
      tf.tidy(() => this.forward(tf.zeros([1, FACE_ID_SIZE, FACE_ID_SIZE, 3]))).dispose();
      this.status = 'ready';
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  /**
   * Face code (128 numbers) of the face in this frame. Resolves null while the model is not
   * ready, while a previous request still runs, or if the face is too small or cut off.
   */
  async describe(
    frame: CanvasImageSource,
    width: number,
    height: number,
    lm: Point[],
  ): Promise<number[] | null> {
    if (this.status !== 'ready' || !this.ctx || !this.rt || this.busy) return null;
    const box = faceIdBox(lm, width, height);
    if (!box) return null;
    this.busy = true;
    try {
      const N = FACE_ID_SIZE;
      const ctx = this.ctx;
      // Pad to a square (centred) and scale to 150 × 150, like face-api's toBatchTensor(150, true).
      const side = Math.max(box.w, box.h);
      const k = N / side;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, N, N);
      ctx.drawImage(
        frame,
        box.x,
        box.y,
        box.w,
        box.h,
        ((side - box.w) / 2) * k,
        ((side - box.h) / 2) * k,
        box.w * k,
        box.h * k,
      );
      const px = ctx.getImageData(0, 0, N, N).data;
      const rgb = new Float32Array(N * N * 3);
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
        rgb[j] = px[i];
        rgb[j + 1] = px[i + 1];
        rgb[j + 2] = px[i + 2];
      }
      const { tf } = this.rt;
      const t0 = performance.now();
      const out = tf.tidy(() => this.forward(tf.tensor4d(rgb, [1, N, N, 3])));
      const v = Array.from(await out.data());
      out.dispose();
      const dt = performance.now() - t0;
      this.latencyMs = this.latencyMs ? 0.8 * this.latencyMs + 0.2 * dt : dt;
      return v.every(Number.isFinite) ? v : null;
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** Frees the weights (end of trip). Any later describe() resolves null. */
  dispose() {
    if (this.w) for (const t of Object.values(this.w)) t.dispose();
    this.w = null;
    this.status = 'failed';
    this.error = 'disposed';
  }

  /** face-api.js FaceRecognitionNet.forwardInput, on raw RGB 0–255 input [1, 150, 150, 3]. */
  private forward(input: T4): T4 {
    const tf = this.rt!.tf;
    const W = this.w!;
    type P = Parameters<TF['conv2d']>;
    const conv = (x: T4, name: string, stride: number, relu: boolean, padding: 'same' | 'valid' = 'same') => {
      let o = tf.conv2d(x as P[0], W[`${name}/conv/filters`] as P[1], stride, padding) as T4;
      o = tf.add(o, W[`${name}/conv/bias`]);
      o = tf.add(tf.mul(o, W[`${name}/scale/weights`]), W[`${name}/scale/biases`]);
      return relu ? tf.relu(o) : o;
    };
    const residual = (x: T4, name: string) =>
      tf.relu(tf.add(conv(conv(x, `${name}/conv1`, 1, true), `${name}/conv2`, 1, false), x));
    const residualDown = (x: T4, name: string) => {
      let o = conv(conv(x, `${name}/conv1`, 2, true, 'valid'), `${name}/conv2`, 1, false);
      let pooled = tf.avgPool(x as Parameters<TF['avgPool']>[0], 2, 2, 'valid') as T4;
      const [, ph, pw, pc] = pooled.shape;
      if (ph !== o.shape[1] || pw !== o.shape[2]) {
        const [, oh, ow, oc] = o.shape as number[];
        o = tf.concat([o, tf.zeros([1, 1, ow, oc])], 1);
        o = tf.concat([o, tf.zeros([1, oh + 1, 1, oc])], 2);
      }
      if (pc !== o.shape[3]) pooled = tf.concat([pooled, tf.zeros(pooled.shape)], 3);
      return tf.relu(tf.add(pooled, o));
    };
    const mean = tf.tensor1d(MEAN_RGB);
    let x = tf.div(tf.sub(input, mean), 256) as T4;
    x = conv(x, 'conv32_down', 2, true, 'valid');
    x = tf.maxPool(x as Parameters<TF['maxPool']>[0], 3, 2, 'valid') as T4;
    for (const n of ['conv32_1', 'conv32_2', 'conv32_3']) x = residual(x, n);
    x = residualDown(x, 'conv64_down');
    for (const n of ['conv64_1', 'conv64_2', 'conv64_3']) x = residual(x, n);
    x = residualDown(x, 'conv128_down');
    for (const n of ['conv128_1', 'conv128_2']) x = residual(x, n);
    x = residualDown(x, 'conv256_down');
    for (const n of ['conv256_1', 'conv256_2']) x = residual(x, n);
    x = residualDown(x, 'conv256_down_out');
    const pooled = tf.mean(x, [1, 2]);
    return tf.matMul(pooled as Parameters<TF['matMul']>[0], W.fc as Parameters<TF['matMul']>[1]) as T4;
  }
}

function makeContext(): Ctx2D | null {
  const N = FACE_ID_SIZE;
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(N, N).getContext('2d', { willReadFrequently: true });
  }
  if (typeof document === 'undefined') return null;
  const c = Object.assign(document.createElement('canvas'), { width: N, height: N });
  return c.getContext('2d', { willReadFrequently: true });
}
