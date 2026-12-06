/**
 * Eye-state model (MobileNetV2 α0.75, docs/MODELS_AND_TRAINING.md §2): p_closed from 64×64 crops
 * of both eyes, averaged. A second opinion only: the EAR rule stays the detector, and the model
 * can only veto a borderline closure (episodes.ts isEyeClosed). Any failure (no WebGL, download
 * error, slow phone) leaves pEyesClosed null, so the app runs on rules alone.
 * Frames are read in memory only: crops never leave this module.
 */
import * as T from '../../config/thresholds';
import { EYE_CROP_SIZE, eyeBoxes, rgbaToGrey3 } from './eyeCrop';
import type { Point } from './features';

type Runtime = typeof import('./tfjsRuntime');
type Model = Awaited<ReturnType<Runtime['loadGraphModel']>>;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export type EyeModelStatus = 'loading' | 'ready' | 'failed' | 'slow';

const N = EYE_CROP_SIZE;

export class EyeStateModel {
  status: EyeModelStatus = 'loading';
  backend: string | null = null;
  error: string | null = null;
  /** Moving average of one inference (both eyes), ms. */
  latencyMs = 0;
  private rt: Runtime | null = null;
  private model: Model | null = null;
  private ctx: Ctx2D | null = null;
  private readonly input = new Float32Array(2 * N * N * 3);
  private lastRunT = -Infinity;
  private lastP: number | null = null;
  private runs = 0;

  async load(url = `${import.meta.env.BASE_URL}models/eye_state/model.json`): Promise<void> {
    try {
      this.rt = await import('./tfjsRuntime');
      this.backend = await this.rt.initBackend();
      this.model = await this.rt.loadGraphModel(url);
      this.ctx = makeContext();
      this.infer(); // warm-up: the first call compiles the WebGL shaders
      this.latencyMs = 0;
      this.runs = 0;
      this.status = 'ready';
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  /** p_closed (0–1, mean of both eyes) for this frame, or null while the model is off. */
  predict(frame: CanvasImageSource, width: number, height: number, lm: Point[], t: number): number | null {
    if (this.status !== 'ready' || !this.ctx) return null;
    if (t >= this.lastRunT && t - this.lastRunT < T.EYE_MODEL_INTERVAL_MS) return this.lastP;
    try {
      const ctx = this.ctx;
      eyeBoxes(lm, width, height).forEach((b, k) => {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, N, N);
        ctx.drawImage(frame, b.cx - b.side / 2, b.cy - b.side / 2, b.side, b.side, 0, 0, N, N);
        rgbaToGrey3(ctx.getImageData(0, 0, N, N).data, this.input, k * N * N * 3);
      });
      const t0 = performance.now();
      const p = this.infer();
      const dt = performance.now() - t0;
      this.latencyMs = this.runs === 0 ? dt : 0.9 * this.latencyMs + 0.1 * dt;
      this.runs += 1;
      if (this.runs >= 10 && this.latencyMs > T.EYE_MODEL_MAX_LATENCY_MS) this.status = 'slow';
      this.lastRunT = t;
      this.lastP = p;
      return p;
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
      return null;
    }
  }

  private infer(): number {
    const { tf } = this.rt!;
    const model = this.model!;
    const p = tf.tidy(() => {
      const x = tf.tensor4d(this.input, [2, N, N, 3]);
      return tf.mean(model.predict(x) as ReturnType<typeof tf.tensor>);
    });
    const v = p.dataSync()[0];
    p.dispose();
    return v;
  }

  dispose() {
    this.model?.dispose();
    this.model = null;
    this.status = 'failed';
  }
}

function makeContext(): Ctx2D {
  const ctx =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(N, N).getContext('2d', { willReadFrequently: true })
      : Object.assign(document.createElement('canvas'), { width: N, height: N }).getContext('2d', {
          willReadFrequently: true,
        });
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'low'; // bilinear, like the training crops
  return ctx;
}
