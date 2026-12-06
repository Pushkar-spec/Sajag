/**
 * Driving-event model (1D-CNN, docs/MODELS_AND_TRAINING.md §3): class probabilities for one
 * (100, 6) vehicle-frame window (modelWindow.ts). It only ADDS events the rules miss
 * (modelEvents.ts); the rules stay the detector of record and the fallback. Any failure (no
 * WebGL, download error, slow phone) switches it off and the app runs on the rules alone.
 * Never touches sensors, audio or the network beyond loading its own files.
 */
import * as T from '../../config/thresholds';
import { MODEL_CHANNELS } from './modelWindow';

type Runtime = typeof import('../face/tfjsRuntime');
type Model = Awaited<ReturnType<Runtime['loadGraphModel']>>;

export type DrivingModelStatus = 'loading' | 'ready' | 'failed' | 'slow';

/** Order of the model's outputs (ml/artifacts/models/manifest.json). */
export const DRIVING_CLASSES = ['normal', 'harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve'] as const;
export type DrivingClass = (typeof DRIVING_CLASSES)[number];

export class DrivingEventModel {
  status: DrivingModelStatus = 'loading';
  error: string | null = null;
  /** Moving average of one inference, ms. */
  latencyMs = 0;
  runs = 0;
  private rt: Runtime | null = null;
  private model: Model | null = null;

  async load(url = `${import.meta.env.BASE_URL}models/driving_events/model.json`): Promise<void> {
    try {
      this.rt = await import('../face/tfjsRuntime');
      await this.rt.initBackend();
      this.model = await this.rt.loadGraphModel(url);
      this.infer(new Float32Array(T.DRIVING_MODEL_WINDOW * MODEL_CHANNELS)); // warm-up
      this.status = 'ready';
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  /** Class probabilities for one window, or null while the model is off. */
  classify = (window: Float32Array): number[] | null => {
    if (this.status !== 'ready') return null;
    try {
      const t0 = performance.now();
      const p = this.infer(window);
      const dt = performance.now() - t0;
      this.latencyMs = this.runs === 0 ? dt : 0.9 * this.latencyMs + 0.1 * dt;
      this.runs += 1;
      if (this.runs >= 10 && this.latencyMs > T.DRIVING_MODEL_MAX_LATENCY_MS) this.status = 'slow';
      return p;
    } catch (e) {
      this.status = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
      return null;
    }
  };

  private infer(window: Float32Array): number[] {
    const { tf } = this.rt!;
    const model = this.model!;
    const y = tf.tidy(() => {
      const x = tf.tensor3d(window, [1, T.DRIVING_MODEL_WINDOW, MODEL_CHANNELS]);
      return model.predict(x) as ReturnType<typeof tf.tensor>;
    });
    const out = Array.from(y.dataSync());
    y.dispose();
    return out;
  }

  dispose() {
    this.model?.dispose();
    this.model = null;
    this.status = 'failed';
  }
}
