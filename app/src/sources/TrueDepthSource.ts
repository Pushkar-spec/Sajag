/**
 * TrueDepthSource: the live source for the iOS app with iPhone TrueDepth face tracking.
 * Face features come from ARKit through the native plugin (numbers only, up to 60 Hz) and are
 * published as `face` samples; motion and GPS come from the same LiveSource code as the PWA,
 * with the web camera off (ARKit owns the front camera while it runs).
 *
 * Low light (11 Dec evening): optional night camera mode (a slower video format, so each frame
 * can expose longer, plus HDR where offered; 'auto' switches once at the start if the exposure is
 * already maxed out) and an optional screen "face light" (screen brightness + a warm ring drawn by
 * the drive screen). Both only change how much light ARKit gets; neither changes a threshold.
 *
 * Must never: receive, store or upload camera images (the plugin sends none), or decide alerts.
 * The optional metrics log (night test) stays on the phone until the user exports it.
 */
import {
  SajagTrueDepth,
  type TrueDepthCameraInfo,
  type TrueDepthFrame,
  type TrueDepthStatus,
} from '../native/trueDepth';
import { NativeClock, trueDepthFeatures } from '../pipeline/face/trueDepth';
import {
  TD_FACE_LIGHT_BRIGHTNESS,
  TD_MAX_RATE_HZ,
  TD_NIGHT_DECIDE_MS,
  TD_NIGHT_EXPOSURE_FILL,
} from '../config/thresholds';
import { median } from '../lib/math';
import type { FaceFeatures } from '../types';
import { LiveSource, type LiveOptions } from './LiveSource';
import type { SampleBus, SignalSource } from './SampleBus';

type Handle = { remove: () => Promise<void> };

/** Night camera setting: 'auto' decides once in the first 1.5 s from the camera's exposure. */
export type NightCameraSetting = 'auto' | 'on' | 'off';

export interface TrueDepthOptions extends LiveOptions {
  nightCamera?: NightCameraSetting;
}

/** Rolling tracking-quality numbers for the debug panel and the low-light study. */
export interface TrueDepthStats {
  framesPerSec: number;
  /** Fraction of frames in the last 10 s in which ARKit tracked a face. */
  trackedRatio10s: number;
  ambientIntensity: number | null;
  lastStatus: TrueDepthStatus['status'] | null;
  /** Last frame's exposure time (ms) and ARKit image-noise level (0–1). */
  exposureMs: number | null;
  grain: number | null;
  /** Video format in use (null until tracking starts). */
  camera: TrueDepthCameraInfo | null;
  nightCamera: NightCameraSetting;
  /** Face light level 0 (off) … 3 (high). */
  faceLight: number;
}

const STATS_WINDOW_MS = 10_000;

export class TrueDepthSource implements SignalSource {
  readonly kind = 'live' as const;
  readonly video = null;
  readonly face = 'truedepth' as const;
  private readonly sensors: LiveSource;
  private readonly clock = new NativeClock();
  private readonly nightCamera: NightCameraSetting;
  private handles: Handle[] = [];
  private window: { t: number; tracked: boolean }[] = [];
  private lastAmbient: number | null = null;
  private lastExposure: number | null = null;
  private lastGrain: number | null = null;
  private lastStatus: TrueDepthStatus['status'] | null = null;
  private camera: TrueDepthCameraInfo | null = null;
  private faceLight = 0;
  /** Night camera 'auto': exposures of the first TD_NIGHT_DECIDE_MS, decided once. */
  private autoStart: number | null = null;
  private autoExposures: number[] = [];
  private autoDone = false;
  /** Opt-in metrics log (one JSON object per frame), numbers only. */
  private log: string[] | null = null;
  private logT0 = 0;
  /** This frame's log row: the drive session adds the eye decision before it is written. */
  private pending: Record<string, unknown> | null = null;

  constructor(opts: TrueDepthOptions = {}) {
    const { nightCamera = 'auto', ...live } = opts;
    this.nightCamera = nightCamera;
    this.autoDone = nightCamera !== 'auto';
    this.sensors = new LiveSource({ ...live, camera: false });
  }

  get motionSeen() {
    return this.sensors.motionSeen;
  }

  /** Demo speed (drive screen slider): same as the camera trip, handled by the sensor source. */
  get simulatedSpeedKmh(): number | null {
    return this.sensors.simulatedSpeedKmh;
  }

  setSimulatedSpeed(kmh: number | null) {
    this.sensors.setSimulatedSpeed(kmh);
  }

  async start(bus: SampleBus): Promise<void> {
    this.handles.push(
      await SajagTrueDepth.addListener('faceMetrics', (frame) => this.onFrame(bus, frame)),
      await SajagTrueDepth.addListener('trackingStatus', (s) => {
        this.lastStatus = s.status;
      }),
    );
    const info = await SajagTrueDepth.startTracking({
      maxRateHz: TD_MAX_RATE_HZ,
      lowLight: this.nightCamera === 'on',
    });
    this.camera = info ?? null;
    await this.sensors.start(bus);
  }

  private onFrame(bus: SampleBus, frame: TrueDepthFrame) {
    const t = this.clock.toSession(frame.timestamp, performance.now());
    const features = trueDepthFeatures(frame, t);
    this.track(features);
    this.autoNightCamera(features);
    if (this.log) {
      this.flushPending();
      this.pending = logFields(features, t - this.logT0);
    }
    bus.publish({ kind: 'face', t, features });
  }

  private track(f: FaceFeatures) {
    this.window.push({ t: f.t, tracked: f.faceFound });
    while (this.window.length && this.window[0].t < f.t - STATS_WINDOW_MS) this.window.shift();
    this.lastAmbient = f.ambientIntensity ?? null;
    this.lastExposure = f.exposureMs ?? null;
    this.lastGrain = f.grain ?? null;
  }

  /**
   * Night camera 'auto': if the exposure already fills ≥ TD_NIGHT_EXPOSURE_FILL of the frame time
   * over the first TD_NIGHT_DECIDE_MS, the camera cannot gather more light at this frame rate, so
   * switch once to night mode. Decided once per trip (no flapping while driving).
   */
  private autoNightCamera(f: FaceFeatures) {
    if (this.autoDone || !this.camera) return;
    this.autoStart ??= f.t;
    if (f.exposureMs != null) this.autoExposures.push(f.exposureMs);
    if (f.t - this.autoStart < TD_NIGHT_DECIDE_MS) return;
    this.autoDone = true;
    const frameMs = 1000 / Math.max(1, this.camera.fps);
    if (this.autoExposures.length < 10) return;
    if (median(this.autoExposures) < TD_NIGHT_EXPOSURE_FILL * frameMs) return;
    void SajagTrueDepth.setCameraMode({ lowLight: true })
      .then((info) => {
        if (info) this.camera = info;
      })
      .catch(() => undefined);
  }

  /** Screen face light: 0 = off (brightness restored) … 3 = high. */
  async setFaceLight(level: number) {
    const l = Math.min(TD_FACE_LIGHT_BRIGHTNESS.length - 1, Math.max(0, Math.round(level)));
    this.faceLight = l;
    await SajagTrueDepth.setFaceLight({ brightness: l === 0 ? null : TD_FACE_LIGHT_BRIGHTNESS[l] });
  }

  stats(): TrueDepthStats {
    const n = this.window.length;
    const span = n > 1 ? this.window[n - 1].t - this.window[0].t : 0;
    return {
      framesPerSec: span > 0 ? ((n - 1) * 1000) / span : 0,
      trackedRatio10s: n ? this.window.filter((w) => w.tracked).length / n : 0,
      ambientIntensity: this.lastAmbient,
      lastStatus: this.lastStatus,
      exposureMs: this.lastExposure,
      grain: this.lastGrain,
      camera: this.camera,
      nightCamera: this.nightCamera,
      faceLight: this.faceLight,
    };
  }

  startLog() {
    this.log = [];
    this.pending = null;
    this.logT0 = performance.now();
    this.log.push(
      JSON.stringify({
        t: 0,
        info: 'sajag-truedepth-log-v2',
        camera: this.camera,
        nightCamera: this.nightCamera,
        faceLight: this.faceLight,
      }),
    );
  }

  /** Adds the drive session's eye decision for the current frame to its log row. */
  annotate(fields: Record<string, unknown>) {
    if (this.pending) Object.assign(this.pending, fields);
  }

  private flushPending() {
    if (this.log && this.pending) this.log.push(JSON.stringify(this.pending));
    this.pending = null;
  }

  /** Adds a condition marker to the log, e.g. "cabin light off" (typed by the tester). */
  mark(label: string) {
    if (!this.log) return;
    this.flushPending();
    this.log.push(
      JSON.stringify({
        t: Math.round(performance.now() - this.logT0),
        mark: label,
        camera: this.camera,
        faceLight: this.faceLight,
      }),
    );
  }

  get logging() {
    return this.log != null;
  }

  /** Stops the log and returns it as JSONL (null if it was not running). */
  stopLog(): string | null {
    this.flushPending();
    const out = this.log ? this.log.join('\n') + '\n' : null;
    this.log = null;
    return out;
  }

  stop() {
    this.sensors.stop();
    // stopTracking also puts the screen brightness back if the face light was on.
    void SajagTrueDepth.stopTracking().catch(() => undefined);
    for (const h of this.handles) void h.remove().catch(() => undefined);
    this.handles = [];
  }
}

const r3 = (x: number | null | undefined) =>
  x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000;

/** One frame of the night-test log: session-relative ms and ARKit numbers. Never an image. */
export function logFields(f: FaceFeatures, tRel: number): Record<string, unknown> {
  return {
    t: Math.round(tRel),
    tracked: f.faceFound,
    eye: r3(f.eyeClosure),
    eyeL: r3(f.eyeClosureL),
    eyeR: r3(f.eyeClosureR),
    look: r3(f.eyeLookDown),
    jaw: r3(f.jawOpen),
    yaw: r3(f.yawDeg),
    pitch: r3(f.pitchDeg),
    roll: r3(f.rollDeg),
    ambient: r3(f.ambientIntensity),
    exp: r3(f.exposureMs),
    grain: r3(f.grain),
  };
}
