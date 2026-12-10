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
import { AlertManager } from '../alerts/AlertManager';
import { EyeStateModel, type EyeModelStatus } from '../pipeline/face/EyeStateModel';
import { FaceTracker } from '../pipeline/face/FaceTracker';
import { SpeedLimitService } from '../pipeline/speed/speedLimit';
import { SampleBus, type SignalSource } from '../sources/SampleBus';
import { SessionRecorder } from '../sources/SessionRecorder';
import {
  idbLimitCache,
  putAlertRecords,
  putEvent,
  putTrip,
  putTripIntelligence,
  saveCalibration,
} from '../sync/db';
import { DEFAULT_FLAGS, intelligenceConfig, type SajagFeatureFlags } from '../config/intelligence';
import { mergeTrip } from '../personalization/baselineEngine';
import { loadBaseline, saveBaseline } from '../personalization/baselineRepository';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import type { PersonalBaselineProfile } from '../types';
import type { CalibrationProfile, FaceFeatures, Language, RiskState, Sample, TripSummary } from '../types';
import { Engine, type EngineSnapshot } from './Engine';

export type Phase = 'loading' | 'calibrating' | 'driving' | 'ended' | 'error';

export interface SessionView {
  phase: Phase;
  calibProgress: number;
  calibHint: string | null;
  calibWarnings: string[];
  snapshot: EngineSnapshot | null;
  face: FaceFeatures | null;
  fps: number;
  error: string | null;
  summary: TripSummary | null;
  sos: RiskState | null;
  recording: boolean;
  motionSeen: boolean;
  /** Advanced intelligence record of the finished trip (null when every flag is off). */
  intelligence: TripIntelligence | null;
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
  /** Advanced intelligence flags and the confirmed local driver profile. Absent = all off. */
  intelligence?: {
    flags: SajagFeatureFlags;
    baselineProfileId: string | null;
    driverConfirmed: boolean;
    l1Voice: boolean;
    l1Haptic: boolean;
  };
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
    snapshot: null,
    face: null,
    fps: 0,
    error: null,
    summary: null,
    sos: null,
    recording: false,
    motionSeen: false,
    intelligence: null,
    eyeModel: { status: 'off', threshold: null, latencyMs: 0, backend: null },
  };
  private baseline: PersonalBaselineProfile | null = null;
  private lastLumaT = -Infinity;
  private lumaCanvas: HTMLCanvasElement | null = null;

  private get flags(): SajagFeatureFlags {
    return this.opts.intelligence?.flags ?? DEFAULT_FLAGS;
  }

  constructor(private readonly opts: DriveSessionOptions) {
    const intel = opts.intelligence;
    this.alerts = new AlertManager({
      adaptive: intel
        ? { enabled: intel.flags.adaptiveAlertDelivery, l1Voice: intel.l1Voice, l1Haptic: intel.l1Haptic }
        : undefined,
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

  private update(p: Partial<SessionView>) {
    this.view = { ...this.view, ...p };
    this.opts.onView(this.view);
  }

  /** Call from the Start tap: unlocks audio, then loads the model and starts the source. */
  async start() {
    this.alerts.unlock();
    try {
      // The eye model loads in the background: the trip never waits for it, and if it is not
      // ready before calibration ends it stays off for this trip (rules only).
      if (this.opts.eyeModel !== false) {
        const m = new EyeStateModel();
        this.eyeModel = m;
        void m.load().then(() => {
          // Only useful if it can join this trip's calibration; otherwise save the battery.
          const early = this.view.phase === 'loading' || this.view.phase === 'calibrating';
          if (m.status === 'ready' && this.eyeModel === m && early) this.tracker.eyeModel = m;
        });
      }
      // Personal baseline: loaded before calibration ends; a missing or invalid record = off.
      const id = this.opts.intelligence?.baselineProfileId;
      if (this.flags.personalizedBaseline && id) this.baseline = await loadBaseline(id).catch(() => null);
      await this.tracker.init();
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
    if (
      this.flags.contextAwareRisk &&
      this.engine &&
      t - this.lastLumaT >= intelligenceConfig.context.lightingSampleMs
    ) {
      this.lastLumaT = t;
      const luma = this.frameLuma(video);
      if (luma != null) this.engine.handleLuma(t, luma);
    }
    const f = this.tracker.process(video, t);
    if (!f) return;
    this.view.face = f;
    if (this.view.phase === 'calibrating') {
      addFrame(this.calib, f);
      const p = progress(this.calib, t);
      if (p >= 1) this.finishCalibration();
      else if (Math.abs(p - this.view.calibProgress) > 0.02) this.update({ calibProgress: p });
      return;
    }
    this.engine?.handleFace(f);
  }

  private finishCalibration() {
    const r = finishCalibration(this.calib, new Date(), { ignoreMotionGates: this.replay });
    this.calib = createCalibrationBuffer();
    if (!r.ok) {
      this.alerts.say(r.quality === 'moving' ? 'calib_stop' : 'calib_face', true);
      this.update({ calibProgress: 0, calibHint: r.hint });
      return;
    }
    this.alerts.say('calib_done', true);
    if (!this.replay) void saveCalibration(r.profile);
    this.startEngine(r.profile);
    this.update({
      phase: 'driving',
      calibProgress: 1,
      calibHint: null,
      calibWarnings: r.warnings,
      eyeModel: { ...this.eyeModelView(), threshold: r.profile.eyeModelThreshold ?? null },
    });
  }

  /** Mean brightness of a 16×12 thumbnail of the frame (0–255), or null if unavailable. */
  private frameLuma(video: HTMLVideoElement): number | null {
    try {
      this.lumaCanvas ??= Object.assign(document.createElement('canvas'), { width: 16, height: 12 });
      const g = this.lumaCanvas.getContext('2d', { willReadFrequently: true });
      if (!g || !video.videoWidth) return null;
      g.drawImage(video, 0, 0, 16, 12);
      const px = g.getImageData(0, 0, 16, 12).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      return sum / (px.length / 4);
    } catch {
      return null;
    }
  }

  private startEngine(profile: CalibrationProfile) {
    const intel = this.opts.intelligence;
    this.engine = new Engine({
      profile,
      intelligence: intel
        ? { flags: intel.flags, baseline: this.baseline, driverConfirmed: intel.driverConfirmed }
        : undefined,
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
    this.update({
      snapshot: this.engine?.snapshot() ?? null,
      fps: this.tracker.fps,
      recording: this.recorder.active,
      eyeModel: this.eyeModelView(),
    });
  }

  /**
   * Trip-end intelligence: folds an eligible trip into the personal baseline, and stores the
   * trip record and alert delivery records on the phone (replays store nothing).
   */
  private async finishIntelligence(): Promise<TripIntelligence | null> {
    const out = this.engine?.finishIntelligence();
    if (!out) return null;
    const { record, learning } = out;
    if (this.flags.adaptiveAlertDelivery) {
      const recs = this.alerts.log.records;
      record.alerts = {
        policyVersion: intelligenceConfig.adaptiveAlerts.policyVersion,
        delivered: recs.length,
        acknowledged: recs.filter((r) => r.outcome === 'acknowledged').length,
        expired: recs.filter((r) => r.outcome === 'expired').length,
        escalated: recs.filter((r) => r.outcome === 'escalated').length,
        conservativeFallbacks: this.alerts.policyFallbacks,
      };
      if (!this.replay) await putAlertRecords(recs, intelligenceConfig.adaptiveAlerts.maxHistory);
    }
    if (learning && this.baseline && record.baseline) {
      const next = mergeTrip(this.baseline, learning);
      record.baseline.statusAfter = next.status;
      await saveBaseline(next);
      this.baseline = next;
    }
    if (!this.replay) await putTripIntelligence(record);
    return record;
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
    let intelligence: TripIntelligence | null = null;
    if (this.engine) {
      summary = this.engine.finish();
      this.report = this.engine.evalReport();
      for (const e of this.engine.allEvents()) await putEvent(e).catch(() => undefined);
      if (!this.replay) await putTrip(summary).catch(() => undefined);
      intelligence = await this.finishIntelligence().catch(() => null);
    }
    this.update({ phase: 'ended', summary, intelligence });
    this.opts.onTripEnd?.();
    return summary;
  }
}
