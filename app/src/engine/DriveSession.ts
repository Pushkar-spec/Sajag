/**
 * DriveSession: runs one trip end to end on a SignalSource (live or replay):
 * auto-calibration (10 s) → live monitoring → trip summary. Glues the FaceTracker, Engine,
 * Alert Manager, optional SessionRecorder and IndexedDB. Owns no detection logic itself.
 */
import * as T from '../config/thresholds';
import {
  addFrame,
  addMotion,
  addSpeed,
  createCalibrationBuffer,
  finishCalibration,
  progress,
} from '../calibration/calibrator';
import {
  addTdFrame,
  createTdCalibBuffer,
  finishTdCalibration,
  tdStepProgress,
  type TdCalibBuffer,
} from '../calibration/trueDepthCalibration';
import { AlertManager } from '../alerts/AlertManager';
import { EyeStateModel, type EyeModelStatus } from '../pipeline/face/EyeStateModel';
import { FaceTracker } from '../pipeline/face/FaceTracker';
import { SpeedLimitService } from '../pipeline/speed/speedLimit';
import { SampleBus, type SignalSource } from '../sources/SampleBus';
import { SessionRecorder } from '../sources/SessionRecorder';
import type { TrueDepthSource, TrueDepthStats } from '../sources/TrueDepthSource';
import { tdEyeLogFields } from '../pipeline/face/tdEye';
import { SajagTrueDepth } from '../native/trueDepth';
import { idbLimitCache, putEvent, putTrip, saveCalibration } from '../sync/db';
import type { CalibrationProfile, FaceFeatures, Language, RiskState, Sample, TripSummary } from '../types';
import { Engine, type EngineSnapshot } from './Engine';

export type Phase = 'loading' | 'calibrating' | 'driving' | 'ended' | 'error';
/** Calibration step: 'look' for every source; TrueDepth adds two short guided steps. */
export type CalibStep = 'look' | 'eyes_closed' | 'mouth_open';

export interface SessionView {
  phase: Phase;
  calibProgress: number;
  calibHint: string | null;
  calibWarnings: string[];
  calibStep: CalibStep;
  /** Face sensor of this trip. */
  faceSource: 'camera' | 'truedepth';
  /** TrueDepth only: tracking quality for the debug panel / night test. */
  trueDepth: (TrueDepthStats & { logging: boolean }) | null;
  /** TrueDepth only: this driver's calibrated cut-offs. */
  trueDepthProfile: CalibrationProfile['trueDepth'] | null;
  snapshot: EngineSnapshot | null;
  face: FaceFeatures | null;
  fps: number;
  error: string | null;
  summary: TripSummary | null;
  sos: RiskState | null;
  recording: boolean;
  motionSeen: boolean;
  /** Eye-state model: 'off' when disabled in Settings; threshold is set by calibration. */
  eyeModel: {
    status: EyeModelStatus | 'off';
    threshold: number | null;
    latencyMs: number;
    backend: string | null;
  };
}

export interface DriveSessionOptions {
  source: SignalSource;
  language: Language;
  onView: (v: SessionView) => void;
  onSos?: (state: RiskState, tripId: string, pos: { lat: number | null; lon: number | null }) => void;
  onTripEnd?: () => void;
  /** Load the eye-state model as a second opinion on eye closure (default true). */
  eyeModel?: boolean;
  /** TrueDepth trips: which eye-closure logic decides (default 'adaptive'; both always run). */
  tdEyeLogic?: 'adaptive' | 'simple';
}

export class DriveSession {
  readonly bus = new SampleBus();
  readonly tracker = new FaceTracker();
  readonly alerts: AlertManager;
  readonly recorder = new SessionRecorder();
  private limits = new SpeedLimitService(idbLimitCache);
  /** Evaluation report of the last finished trip (replay mode uses it for E2/E3). */
  report: ReturnType<Engine['evalReport']> | null = null;
  private engine: Engine | null = null;
  private eyeModel: EyeStateModel | null = null;
  private calib = createCalibrationBuffer();
  /** TrueDepth guided steps, after the look-ahead step succeeded. */
  private td: {
    buf: TdCalibBuffer;
    base: CalibrationProfile;
    look: FaceFeatures[];
    warnings: string[];
  } | null = null;
  private unsub: (() => void) | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private viewTimer: ReturnType<typeof setInterval> | null = null;
  private lastFrameProcessed = 0;
  private stoppedSince: number | null = null;
  private wallOffset = Date.now() - performance.now();
  private onVisibility = () => {
    if (document.visibilityState === 'visible' && this.view.phase === 'driving') void this.lockScreen();
  };
  view: SessionView = {
    phase: 'loading',
    calibProgress: 0,
    calibHint: null,
    calibWarnings: [],
    calibStep: 'look',
    faceSource: 'camera',
    trueDepth: null,
    trueDepthProfile: null,
    snapshot: null,
    face: null,
    fps: 0,
    error: null,
    summary: null,
    sos: null,
    recording: false,
    motionSeen: false,
    eyeModel: { status: 'off', threshold: null, latencyMs: 0, backend: null },
  };

  constructor(private readonly opts: DriveSessionOptions) {
    this.alerts = new AlertManager({
      language: opts.language,
      onSos: (state) => {
        this.update({ sos: state });
        if (this.engine) opts.onSos?.(state, this.engine.tripId, this.engine.snapshot().position);
      },
    });
  }

  private get replay() {
    return this.opts.source.kind === 'replay';
  }

  private get trueDepthSource(): TrueDepthSource | null {
    return this.opts.source.face === 'truedepth' ? (this.opts.source as TrueDepthSource) : null;
  }

  private update(p: Partial<SessionView>) {
    this.view = { ...this.view, ...p };
    this.opts.onView(this.view);
  }

  /** Call from the Start tap: unlocks audio, then loads the model and starts the source. */
  async start() {
    this.alerts.unlock();
    const td = this.trueDepthSource != null;
    if (td) this.update({ faceSource: 'truedepth' });
    try {
      // The eye model loads in the background: the trip never waits for it, and if it is not
      // ready before calibration ends it stays off for this trip (rules only).
      // TrueDepth trips never load it: it needs RGB eye crops, and ARKit sends numbers only.
      if (this.opts.eyeModel !== false && !td) {
        const m = new EyeStateModel();
        this.eyeModel = m;
        void m.load().then(() => {
          // Only useful if it can join this trip's calibration; otherwise save the battery.
          const early = this.view.phase === 'loading' || this.view.phase === 'calibrating';
          if (m.status === 'ready' && this.eyeModel === m && early) this.tracker.eyeModel = m;
        });
      }
      if (!td) await this.tracker.init();
      this.unsub = this.bus.subscribe((s) => this.onSample(s));
      // Replay wall clock: map session time 0 to "now" so night factor etc. follow the clock.
      if (this.replay) this.wallOffset = Date.now();
      await this.opts.source.start(this.bus);
      await this.lockScreen();
      document.addEventListener('visibilitychange', this.onVisibility);
      this.update({ phase: 'calibrating' });
      this.viewTimer = setInterval(() => this.publishSnapshot(), 200);
    } catch (e) {
      this.update({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async lockScreen() {
    try {
      this.wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {
      /* best effort */
    }
  }

  private wallClock = (t: number) => new Date(this.wallOffset + t);

  private onSample(s: Sample) {
    if (s.kind === 'frame') return this.onFrame(s.t, s.frame);
    if (s.kind === 'face') return this.onFeatures(s.features);
    if (s.kind === 'motion' && !this.view.motionSeen) this.update({ motionSeen: true });
    if (this.recorder.active) this.recorder.add(s);
    if (this.view.phase === 'calibrating') {
      if (s.kind === 'motion') addMotion(this.calib, s.accG);
      else addSpeed(this.calib, s.speedKmh);
      return;
    }
    if (!this.engine) return;
    if (s.kind === 'motion') this.engine.handleMotion(s);
    else {
      if ((s.speedKmh ?? 0) < 1) this.stoppedSince ??= s.t;
      else this.stoppedSince = null;
      this.engine.handleGeo(s);
    }
  }

  private onFrame(t: number, video: HTMLVideoElement) {
    // Battery: when stopped for > 60 s, process faces at 5 fps (live only).
    if (
      !this.replay &&
      this.stoppedSince != null &&
      t - this.stoppedSince > T.IDLE_AFTER_STOPPED_MS &&
      t - this.lastFrameProcessed < 1000 / T.IDLE_FACE_FPS
    ) {
      return;
    }
    this.lastFrameProcessed = t;
    const f = this.tracker.process(video, t);
    if (!f) return;
    this.onFeatures(f);
  }

  /** One frame of face features, from MediaPipe (camera) or ARKit (TrueDepth). */
  private onFeatures(f: FaceFeatures) {
    const t = f.t;
    this.view.face = f;
    if (this.view.phase === 'calibrating' && this.td) return this.onTdCalibFrame(f);
    if (this.view.phase === 'calibrating') {
      addFrame(this.calib, f);
      const p = progress(this.calib, t);
      if (p >= 1) this.finishCalibration();
      else if (Math.abs(p - this.view.calibProgress) > 0.02) this.update({ calibProgress: p });
      return;
    }
    this.engine?.handleFace(f);
    const td = this.trueDepthSource;
    if (td?.logging && this.engine) {
      const fields = tdEyeLogFields(this.engine.tdEyeState());
      if (fields) td.annotate(fields);
    }
  }

  private finishCalibration() {
    const look = this.calib.frames;
    const r = finishCalibration(this.calib, new Date(), { ignoreMotionGates: this.replay });
    this.calib = createCalibrationBuffer();
    if (!r.ok) {
      this.alerts.say(r.quality === 'moving' ? 'calib_stop' : 'calib_face', true);
      this.update({ calibProgress: 0, calibHint: r.hint });
      return;
    }
    if (this.trueDepthSource) {
      // TrueDepth: two short guided steps measure this driver's closed-eye and yawn levels.
      this.td = { buf: createTdCalibBuffer(), base: r.profile, look, warnings: r.warnings };
      this.alerts.say('calib_eyes_closed', true);
      this.update({ calibStep: 'eyes_closed', calibProgress: 0, calibHint: null });
      return;
    }
    this.beginDriving(r.profile, r.warnings);
  }

  private onTdCalibFrame(f: FaceFeatures) {
    const td = this.td!;
    const step = addTdFrame(td.buf, f);
    if (step === 'next') {
      this.alerts.say('calib_mouth_open', true);
      this.update({ calibStep: 'mouth_open', calibProgress: 0 });
      return;
    }
    if (step === 'continue') {
      const p = tdStepProgress(td.buf, f.t);
      if (Math.abs(p - this.view.calibProgress) > 0.02) this.update({ calibProgress: p });
      return;
    }
    this.td = null;
    const r = finishTdCalibration(td.base, td.look, td.buf);
    if (!r.ok) {
      this.alerts.say('calib_face', true);
      this.update({ calibStep: 'look', calibProgress: 0, calibHint: r.hint });
      return;
    }
    // r.profile.trueDepth is the same object: the chosen logic travels with the profile.
    r.trueDepth.logic = this.opts.tdEyeLogic ?? 'adaptive';
    this.update({ trueDepthProfile: r.trueDepth });
    this.beginDriving(r.profile, [...td.warnings, ...r.warnings]);
  }

  private beginDriving(profile: CalibrationProfile, warnings: string[]) {
    this.alerts.say('calib_done', true);
    if (!this.replay) void saveCalibration(profile);
    this.startEngine(profile);
    this.update({
      phase: 'driving',
      calibStep: 'look',
      calibProgress: 1,
      calibHint: null,
      calibWarnings: warnings,
      eyeModel: { ...this.eyeModelView(), threshold: profile.eyeModelThreshold ?? null },
    });
  }

  private startEngine(profile: CalibrationProfile) {
    this.engine = new Engine({
      profile,
      replay: this.replay,
      wallClock: this.wallClock,
      speedLimit: (lat, lon) => this.limits.current(lat, lon),
      onEvent: (e) => void putEvent(e).catch(() => undefined),
      onAction: (a, st) => this.alerts.handle(a, st),
      onForwardLearned: (fwd) => {
        if (!this.replay) void saveCalibration({ ...profile, forwardPhone: fwd });
      },
    });
  }

  private eyeModelView(): SessionView['eyeModel'] {
    const m = this.eyeModel;
    return {
      status: m?.status ?? 'off',
      threshold: this.view.eyeModel.threshold,
      latencyMs: Math.round(m?.latencyMs ?? 0),
      backend: m?.backend ?? null,
    };
  }

  private publishSnapshot() {
    const td = this.trueDepthSource;
    this.update({
      snapshot: this.engine?.snapshot() ?? null,
      fps: td ? td.stats().framesPerSec : this.tracker.fps,
      trueDepth: td ? { ...td.stats(), logging: td.logging } : null,
      recording: this.recorder.active,
      eyeModel: this.eyeModelView(),
    });
  }

  imOk() {
    this.engine?.imOk(this.engine.snapshot().t);
    this.alerts.stopAlarm();
    this.update({ sos: null });
    this.publishSnapshot();
  }

  startRecording() {
    const stream = (this.opts.source as { stream?: MediaStream | null }).stream;
    if (stream) {
      this.recorder.start(stream);
      this.update({ recording: true });
    }
  }

  /** TrueDepth night test: start / stop the on-device metrics log (numbers only). */
  startTrueDepthLog() {
    this.trueDepthSource?.startLog();
    this.publishSnapshot();
  }

  markTrueDepthLog(label: string) {
    this.trueDepthSource?.mark(label);
  }

  /** Screen face light for TrueDepth trips: 0 = off … 3 = high. */
  async setFaceLight(level: number) {
    const td = this.trueDepthSource;
    if (!td) return;
    try {
      await td.setFaceLight(level);
    } finally {
      this.publishSnapshot();
    }
  }

  /** Saves the log to the app's Documents folder (Files app) and returns its path. */
  async stopTrueDepthLog(): Promise<string | null> {
    const text = this.trueDepthSource?.stopLog() ?? null;
    this.publishSnapshot();
    if (!text) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { path } = await SajagTrueDepth.saveLog({ name: `sajag-truedepth-${stamp}.jsonl`, text });
    return path;
  }

  async stopRecording() {
    const rec = await this.recorder.stop();
    this.update({ recording: false });
    return rec;
  }

  async end(): Promise<TripSummary | null> {
    if (this.viewTimer) clearInterval(this.viewTimer);
    this.unsub?.();
    this.opts.source.stop();
    this.alerts.dispose();
    this.tracker.close();
    this.tracker.eyeModel = null;
    this.eyeModel?.dispose();
    this.eyeModel = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    await this.wakeLock?.release().catch(() => undefined);
    let summary: TripSummary | null = null;
    if (this.engine) {
      summary = this.engine.finish();
      this.report = this.engine.evalReport();
      for (const e of this.engine.allEvents()) await putEvent(e).catch(() => undefined);
      if (!this.replay) await putTrip(summary).catch(() => undefined);
    }
    this.update({ phase: 'ended', summary });
    this.opts.onTripEnd?.();
    return summary;
  }
}
