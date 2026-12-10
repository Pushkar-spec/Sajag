/**
 * TrueDepthSource: the live source for the iOS app with iPhone TrueDepth face tracking.
 * Face features come from ARKit through the native plugin (numbers only, ~30 Hz) and are
 * published as `face` samples; motion and GPS come from the same LiveSource code as the PWA,
 * with the web camera off (ARKit owns the front camera while it runs).
 *
 * Must never: receive, store or upload camera images (the plugin sends none), or decide alerts.
 * The optional metrics log (night test) stays on the phone until the user exports it.
 */
import { SajagTrueDepth, type TrueDepthFrame, type TrueDepthStatus } from '../native/trueDepth';
import { NativeClock, trueDepthFeatures } from '../pipeline/face/trueDepth';
import { TD_MAX_RATE_HZ } from '../config/thresholds';
import type { FaceFeatures } from '../types';
import { LiveSource, type LiveOptions } from './LiveSource';
import type { SampleBus, SignalSource } from './SampleBus';

type Handle = { remove: () => Promise<void> };

/** Rolling tracking-quality numbers for the debug panel and the low-light study. */
export interface TrueDepthStats {
  framesPerSec: number;
  /** Fraction of frames in the last 10 s in which ARKit tracked a face. */
  trackedRatio10s: number;
  ambientIntensity: number | null;
  lastStatus: TrueDepthStatus['status'] | null;
}

const STATS_WINDOW_MS = 10_000;

export class TrueDepthSource implements SignalSource {
  readonly kind = 'live' as const;
  readonly video = null;
  readonly face = 'truedepth' as const;
  private readonly sensors: LiveSource;
  private readonly clock = new NativeClock();
  private handles: Handle[] = [];
  private window: { t: number; tracked: boolean }[] = [];
  private lastAmbient: number | null = null;
  private lastStatus: TrueDepthStatus['status'] | null = null;
  /** Opt-in metrics log (one JSON object per frame), numbers only. */
  private log: string[] | null = null;
  private logT0 = 0;

  constructor(opts: LiveOptions = {}) {
    this.sensors = new LiveSource({ ...opts, camera: false });
  }

  get motionSeen() {
    return this.sensors.motionSeen;
  }

  async start(bus: SampleBus): Promise<void> {
    this.handles.push(
      await SajagTrueDepth.addListener('faceMetrics', (frame) => this.onFrame(bus, frame)),
      await SajagTrueDepth.addListener('trackingStatus', (s) => {
        this.lastStatus = s.status;
      }),
    );
    await SajagTrueDepth.startTracking({ maxRateHz: TD_MAX_RATE_HZ });
    await this.sensors.start(bus);
  }

  private onFrame(bus: SampleBus, frame: TrueDepthFrame) {
    const t = this.clock.toSession(frame.timestamp, performance.now());
    const features = trueDepthFeatures(frame, t);
    this.track(features);
    if (this.log) this.log.push(logRow(features, t - this.logT0));
    bus.publish({ kind: 'face', t, features });
  }

  private track(f: FaceFeatures) {
    this.window.push({ t: f.t, tracked: f.faceFound });
    while (this.window.length && this.window[0].t < f.t - STATS_WINDOW_MS) this.window.shift();
    this.lastAmbient = f.ambientIntensity ?? null;
  }

  stats(): TrueDepthStats {
    const n = this.window.length;
    const span = n > 1 ? this.window[n - 1].t - this.window[0].t : 0;
    return {
      framesPerSec: span > 0 ? ((n - 1) * 1000) / span : 0,
      trackedRatio10s: n ? this.window.filter((w) => w.tracked).length / n : 0,
      ambientIntensity: this.lastAmbient,
      lastStatus: this.lastStatus,
    };
  }

  startLog() {
    this.log = [];
    this.logT0 = performance.now();
  }

  /** Adds a condition marker to the log, e.g. "cabin light off" (typed by the tester). */
  mark(label: string) {
    if (this.log)
      this.log.push(JSON.stringify({ t: Math.round(performance.now() - this.logT0), mark: label }));
  }

  get logging() {
    return this.log != null;
  }

  /** Stops the log and returns it as JSONL (null if it was not running). */
  stopLog(): string | null {
    const out = this.log ? this.log.join('\n') + '\n' : null;
    this.log = null;
    return out;
  }

  stop() {
    this.sensors.stop();
    void SajagTrueDepth.stopTracking().catch(() => undefined);
    for (const h of this.handles) void h.remove().catch(() => undefined);
    this.handles = [];
  }
}

const r3 = (x: number | null | undefined) =>
  x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000;

/** One line of the night-test log: session-relative ms and ARKit numbers. Never an image. */
export function logRow(f: FaceFeatures, tRel: number): string {
  return JSON.stringify({
    t: Math.round(tRel),
    tracked: f.faceFound,
    eye: r3(f.eyeClosure),
    jaw: r3(f.jawOpen),
    yaw: r3(f.yawDeg),
    pitch: r3(f.pitchDeg),
    roll: r3(f.rollDeg),
    ambient: r3(f.ambientIntensity),
  });
}
