/**
 * DriveSession: runs one trip end to end on a SignalSource (live or replay):
 * driver recognition (first 2 s) → calibration (10 s, new drivers only) → live monitoring →
 * trip summary. Glues the FaceTracker, Engine, Alert Manager, optional SessionRecorder and
 * IndexedDB. Owns no detection logic itself.
 *
 * Who is driving (live trips): the first seconds of the calibration screen recognise the face; a
 * known driver skips the rest and starts with their saved calibration. During the trip the face
 * is re-checked every ~12 s in the background; when another person takes over, the previous
 * driver's data is saved and the new driver's (or a new profile with a background calibration)
 * is loaded without any prompt. Face codes stay on the phone (personalization/driverId.ts).
 */
import * as T from '../config/thresholds';
import {
  addFrame,
  addMotion,
  addGeo,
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
import type { TrueDepthSource, TrueDepthStats } from '../sources/TrueDepthSource';
import { tdEyeLogFields } from '../pipeline/face/tdEye';
import { SajagTrueDepth } from '../native/trueDepth';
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
import { createProfile, mergeTrip } from '../personalization/baselineEngine';
import { nearestDriver, SIGNATURE, signatureFrom, updateSignature } from '../personalization/faceSignature';
import { faceCutoffs, rememberCalibration } from '../personalization/faceCutoffs';
import {
  DriverCheckClock,
  DriverWatch,
  fromSaved,
  isDifferentDriver,
  meanCode,
  recogniseDriver,
  RefineWindow,
  refineSaved,
  toSaved,
  updateDescriptor,
  type FaceIdentity,
} from '../personalization/driverId';
import { FaceIdModel, faceIdDistance } from '../pipeline/face/FaceIdModel';
import { median } from '../lib/math';
import { setLearning, type LearningSettings } from '../config/learning';
import { uuid } from '../lib/math';
import { listBaselines, loadBaseline, saveBaseline } from '../personalization/baselineRepository';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import type { PersonalBaselineProfile, SavedCalibration } from '../types';
import type { CalibrationProfile, FaceFeatures, Language, RiskState, Sample, TripSummary } from '../types';
import { Engine, type EngineSnapshot } from './Engine';

export type Phase = 'loading' | 'calibrating' | 'driving' | 'ended' | 'error';
/** Calibration step: 'look' for every source; TrueDepth adds two short guided steps. */
export type CalibStep = 'look' | 'eyes_closed' | 'mouth_open';

export interface SessionView {
  phase: Phase;
  calibProgress: number;
  /** 'recognising': the first seconds of the calibration screen, looking for a known face. */
  calibStage: 'recognising' | 'calibrating';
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
  /** Advanced intelligence record of the finished trip (null when every flag is off). */
  intelligence: TripIntelligence | null;
  /** Who the trip belongs to (personal baseline), decided at the end of calibration. */
  driver: DriverView | null;
  /** Eye and yawn cut-offs in use this trip (debug panel); null before calibration ends. */
  cutoffs: CutoffView | null;
  /** Face recognition network status ('off': replay or not learning drivers). */
  faceId: 'loading' | 'ready' | 'failed' | 'off';
  /** Eye-state model: 'off' when disabled in Settings; threshold is set by calibration. */
  eyeModel: {
    status: EyeModelStatus | 'off';
    threshold: number | null;
    latencyMs: number;
    backend: string | null;
  };
}

export interface DriverView {
  /** recognised: face proportions matched; enrolled: first face for an existing profile;
   *  new: a face not seen before; fallback: no usable face measurement; chosen: "Not me";
   *  none: this trip is not learned. */
  how: 'recognised' | 'enrolled' | 'new' | 'fallback' | 'chosen' | 'none';
  profileId: string | null;
  name: string | null;
  /** Distance to the nearest stored driver (debug, for tuning the threshold). */
  distance: number | null;
  /** What the distance measures: face code (network) or face proportions. */
  by: 'face' | 'shape' | null;
  /** Last background check: face-code distance to the current driver (debug). */
  checkDistance: number | null;
  /** Other drivers on this phone, for "Not me". */
  others: { profileId: string; name: string }[];
}

export interface CutoffView {
  /** 'usual': the driver's stored calibrations keep today's measurement near their usual;
   *  'saved': a recognised driver's saved calibration (no 10 s calibration this trip). */
  source: 'today' | 'usual' | 'saved';
  /** Driving learned into the saved calibration, in minutes (refined up to 60). */
  learnedMin: number | null;
  /** Today's measurement was unusual and was pulled back toward the usual. */
  adjusted: boolean;
  /** The driver's calibrations stored before this trip. */
  trips: number;
  todayEarOpen: number;
  usualEarOpen: number | null;
  /** EAR below this = eye closed. */
  earClosed: number;
  /** Mouth ratio above this = yawn. */
  yawnMar: number;
}

const UNUSUAL_CALIBRATION =
  'Your eyes or mouth measured differently from usual during setup, so Sajag is using your usual values.';

export interface DriveSessionOptions {
  source: SignalSource;
  /** Name typed at setup: used for the first driver profile on this phone. */
  ownerName?: string;
  /** Learning times from Settings (missing = defaults); applied once when the session starts. */
  learning?: Partial<LearningSettings>;
  language: Language;
  onView: (v: SessionView) => void;
  onSos?: (state: RiskState, tripId: string, pos: { lat: number | null; lon: number | null }) => void;
  onTripEnd?: () => void;
  /** Load the eye-state model as a second opinion on eye closure (default true). */
  eyeModel?: boolean;
  /** TrueDepth trips: which eye-closure logic decides (default 'adaptive'; both always run). */
  tdEyeLogic?: 'adaptive' | 'simple';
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
    calibStage: 'recognising',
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
    intelligence: null,
    driver: null,
    cutoffs: null,
    faceId: 'off',
    eyeModel: { status: 'off', threshold: null, latencyMs: 0, backend: null },
  };
  private baseline: PersonalBaselineProfile | null = null;
  /** All driver profiles on this phone (loaded at start) and this trip's face signature. */
  private profiles: PersonalBaselineProfile[] = [];
  private tripSignature: number[] | null = null;
  /** Calibration in use for the current driver (neutral pose + eye and mouth cut-offs). */
  private tripCal: CalibrationProfile | null = null;
  /** This trip's own 10 s calibration, before it is kept near the usual (null: none taken). */
  private freshCal: CalibrationProfile | null = null;
  /** Face recognition network (null: replay or not learning drivers). */
  private faceId: FaceIdModel | null = null;
  /** Face codes taken during the calibration screen. */
  private calCodes: number[][] = [];
  private lastCodeReqT = -Infinity;
  private recogDecided = false;
  /** Current driver's face code measured this trip (running mean). */
  private tripCode: { version: 1; v: number[]; n: number } | undefined;
  /** Current driver's saved calibration, refined every 5 min during their first hour. */
  private saved: SavedCalibration | null = null;
  private refine = new RefineWindow();
  private watch = new DriverWatch();
  private checkClock = new DriverCheckClock();
  /** Face codes of the checks that said "a different person" (confirmations of a switch). */
  private newFaceCodes: number[][] = [];
  private newFaceSince: number | null = null;
  private checking = false;
  /** Recent frontal face proportions and frames (background check and calibration). */
  private recentShapes: number[][] = [];
  private recentFrames: FaceFeatures[] = [];
  /** A new driver took over but no background calibration was possible yet. */
  private needsCal = false;
  private lastLumaT = -Infinity;
  private lumaCanvas: HTMLCanvasElement | null = null;

  private get flags(): SajagFeatureFlags {
    return this.opts.intelligence?.flags ?? DEFAULT_FLAGS;
  }

  /** The driver was recognised by face at the start of this trip (their trips may be learned). */
  private faceConfirmed = false;

  constructor(private readonly opts: DriveSessionOptions) {
    setLearning(opts.learning);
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

  private get trueDepthSource(): TrueDepthSource | null {
    return this.opts.source.face === 'truedepth' ? (this.opts.source as TrueDepthSource) : null;
  }

  /**
   * Live camera trip that learns per-driver profiles (recognition, background checks). TrueDepth
   * trips send numbers only (no RGB image, no landmarks), so they cannot recognise faces.
   */
  private get learnsDrivers() {
    return this.flags.personalizedBaseline && !this.replay && !this.trueDepthSource;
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
          // Only useful if it can join this trip's calibration, or the recognised driver has a
          // saved threshold; otherwise save the battery.
          const early = this.view.phase === 'loading' || this.view.phase === 'calibrating';
          const saved = this.tripCal?.eyeModelThreshold != null;
          if (m.status === 'ready' && this.eyeModel === m && (early || saved)) this.tracker.eyeModel = m;
        });
      }
      // Personal baseline: loaded before calibration ends; a missing or invalid record = off.
      const id = this.opts.intelligence?.baselineProfileId;
      if (this.flags.personalizedBaseline) {
        if (this.replay) {
          // A replay never learns: the chosen profile is only used to compare.
          if (id) this.baseline = await loadBaseline(id).catch(() => null);
        } else if (!td) {
          this.profiles = await listBaselines().catch(() => []);
          this.tracker.collectShape = true;
          // Face recognition network: loads in the background; until it is ready (or if it
          // fails) drivers are told apart by face proportions alone.
          this.faceId = new FaceIdModel();
          void this.faceId.load();
        }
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
    if (s.kind === 'face') return this.onTdFeatures(s.features);
    if (s.kind === 'motion' && !this.view.motionSeen) this.update({ motionSeen: true });
    if (this.recorder.active) this.recorder.add(s);
    if (this.view.phase === 'calibrating') {
      if (s.kind === 'motion') addMotion(this.calib, s.accG);
      else addGeo(this.calib, s);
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
      if (this.learnsDrivers) {
        this.requestCalibrationCode(video, f, t);
        if (!this.recogDecided && this.tryRecognise(t)) return;
      }
      const p = progress(this.calib, t);
      if (p >= 1) this.finishCalibration();
      else if (Math.abs(p - this.view.calibProgress) > 0.02) this.update({ calibProgress: p });
      return;
    }
    this.engine?.handleFace(f);
    if (this.learnsDrivers && this.engine) this.trackDriver(video, f, t);
  }

  /** One frame of face features from ARKit (TrueDepth). No video: no recognition, no luma. */
  private onTdFeatures(f: FaceFeatures) {
    this.view.face = f;
    if (this.view.phase === 'calibrating' && this.td) return this.onTdCalibFrame(f);
    if (this.view.phase === 'calibrating') {
      addFrame(this.calib, f);
      const p = progress(this.calib, f.t);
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

  /** Face code of a frontal calibration frame, a few times a second (at most 8). */
  private requestCalibrationCode(video: HTMLVideoElement, f: FaceFeatures, t: number) {
    const m = this.faceId;
    const lm = this.tracker.lastLandmarks;
    if (!m || m.status !== 'ready' || !lm || !f.faceFound) return;
    if (this.calCodes.length >= 8 || t - this.lastCodeReqT < 250) return;
    const faces = this.calib.frames.filter((x) => x.faceFound);
    if (Math.abs(f.yawDeg - median(faces.map((x) => x.yawDeg))) > T.FACE_ID_MAX_POSE_DEG) return;
    if (Math.abs(f.pitchDeg - median(faces.map((x) => x.pitchDeg))) > T.FACE_ID_MAX_POSE_DEG) return;
    this.lastCodeReqT = t;
    void m.describe(video, video.videoWidth, video.videoHeight, lm).then((c) => {
      if (c && this.view.phase === 'calibrating') this.calCodes.push(c);
    });
  }

  /**
   * The first seconds of the calibration screen: a driver recognised by face code, with a saved
   * calibration, skips the rest of the calibration. Waits up to FACE_ID_RECOGNISE_MAX_MS for the
   * face model; otherwise (or for a new or uncertain face) the 10 s calibration simply goes on.
   */
  private tryRecognise(t: number): boolean {
    const startT = this.calib.startT;
    if (startT == null) return false;
    const elapsed = t - startT;
    if (elapsed < T.FACE_ID_RECOGNISE_MS) return false;
    const anyone = this.profiles.some((p) => p.faceDescriptor && p.savedCalibration);
    const enough = this.calCodes.length >= T.FACE_ID_MIN_CODES;
    const modelFailed = !this.faceId || this.faceId.status === 'failed';
    if (anyone && !enough && !modelFailed && elapsed < T.FACE_ID_RECOGNISE_MAX_MS) return false;
    this.recogDecided = true;
    const r =
      anyone && enough
        ? recogniseDriver({ code: meanCode(this.calCodes), signature: null }, this.profiles)
        : null;
    if (
      r &&
      r.by === 'face' &&
      r.sure &&
      r.profile.savedCalibration &&
      this.startKnownDriver(r.profile, r.distance)
    )
      return true;
    this.update({ calibStage: 'calibrating' });
    return false;
  }

  /** Known driver: today's head pose and phone mount from the first seconds, saved eye/mouth values. */
  private startKnownDriver(p: PersonalBaselineProfile, distance: number): boolean {
    const today = finishCalibration(this.calib, new Date(), { ignoreMotionGates: true });
    if (!today.ok) {
      // Too few face frames so far: try again on the next frame while recognition time remains.
      const startT = this.calib.startT ?? 0;
      const last = this.calib.frames[this.calib.frames.length - 1]?.t ?? startT;
      if (last - startT < T.FACE_ID_RECOGNISE_MAX_MS) this.recogDecided = false;
      return false;
    }
    const saved = p.savedCalibration!;
    const cal = fromSaved(saved, today.profile);
    const frames = this.calib.frames;
    this.calib = createCalibrationBuffer();
    this.baseline = p;
    this.faceConfirmed = true;
    this.saved = saved;
    this.tripCal = cal;
    this.freshCal = null;
    const code = meanCode(this.calCodes);
    this.tripCode = code ? { version: 1, v: code, n: 1 } : undefined;
    this.tripSignature = this.signatureOf(frames, cal);
    this.alerts.say('calib_done', true);
    void saveCalibration(cal);
    this.startEngine(cal);
    this.update({
      phase: 'driving',
      calibProgress: 1,
      calibHint: null,
      calibWarnings: today.warnings.filter((w) => !w.startsWith('AI eye check')),
      driver: this.driverView('recognised', distance, 'face'),
      cutoffs: this.savedCutoffView(cal),
      eyeModel: { ...this.eyeModelView(), threshold: cal.eyeModelThreshold ?? null },
    });
    if (cal.eyeModelThreshold != null && this.eyeModel?.status === 'ready')
      this.tracker.eyeModel = this.eyeModel;
    return true;
  }

  private signatureOf(frames: FaceFeatures[], cal: CalibrationProfile): number[] | null {
    return signatureFrom(
      frames
        .filter(
          (f) =>
            f.faceFound &&
            f.shape &&
            Math.abs(f.yawDeg - cal.neutralYawDeg) <= SIGNATURE.maxPoseDeg &&
            Math.abs(f.pitchDeg - cal.neutralPitchDeg) <= SIGNATURE.maxPoseDeg,
        )
        .map((f) => f.shape!),
    );
  }

  private savedCutoffView(cal: CalibrationProfile): CutoffView {
    return {
      source: 'saved',
      adjusted: false,
      trips: this.baseline?.calibrationHistory?.earOpen.length ?? 0,
      todayEarOpen: cal.earOpen,
      usualEarOpen: this.saved?.baseEarOpen ?? null,
      earClosed: cal.earClosedThreshold,
      yawnMar: cal.marClosed + T.YAWN_MAR_DELTA,
      learnedMin: this.saved ? Math.round(this.saved.learnedMs / 60_000) : null,
    };
  }

  /**
   * Live trip, every face frame: refine a new driver's calibration every 5 minutes, and every
   * ~12 s check in the background that the same person is still driving.
   */
  private trackDriver(video: HTMLVideoElement, f: FaceFeatures, t: number) {
    const cal = this.tripCal;
    if (!cal || !this.engine) return;
    // Face back after a gap: someone may have changed seats. Forget the frames from before the gap
    // (they may be the previous driver); the check clock now checks again quickly.
    if (this.checkClock.seen(t, f.faceFound)) {
      this.recentFrames = [];
      this.recentShapes = [];
    }
    this.recentFrames.push(f);
    while (this.recentFrames.length && this.recentFrames[0].t < t - T.CALIBRATION_DURATION_MS)
      this.recentFrames.shift();
    const frontal =
      f.faceFound &&
      Math.abs(f.yawDeg - cal.neutralYawDeg) <= T.FACE_ID_MAX_POSE_DEG &&
      Math.abs(f.pitchDeg - cal.neutralPitchDeg) <= T.FACE_ID_MAX_POSE_DEG;
    if (frontal && f.shape) {
      this.recentShapes.push(f.shape);
      if (this.recentShapes.length > SIGNATURE.minFrames) this.recentShapes.shift();
    }
    if (!this.baseline) return; // "Don't learn this trip"

    // 5-minute refinement of the saved calibration (first hour of a driver's driving).
    if (this.saved && this.saved.learnedMs < T.CAL_REFINE_MAX_MS) {
      this.refine.add(f, cal);
      if (this.refine.full(t)) {
        const next = refineSaved(this.saved, {
          ear: this.refine.ear,
          mar: this.refine.mar,
          ms: t - (this.refine.startT ?? t),
          tainted: this.refine.tainted,
        });
        if (next !== this.saved) {
          this.saved = next;
          this.tripCal = fromSaved(next, cal);
          this.engine.setCalibration(this.tripCal);
          this.update({ cutoffs: this.savedCutoffView(this.tripCal) });
        }
        this.refine.reset();
      }
    }

    // Background driver check: every 12 s, or every 2 s after a face gap or a first "different".
    const checkable =
      f.faceFound &&
      Math.abs(f.yawDeg - cal.neutralYawDeg) <= T.FACE_ID_CHECK_POSE_DEG &&
      Math.abs(f.pitchDeg - cal.neutralPitchDeg) <= T.FACE_ID_CHECK_POSE_DEG;
    if (this.checking || !checkable || !this.checkClock.due(t, this.watch.pending)) return;
    const signature = signatureFrom(this.recentShapes);
    const m = this.faceId;
    const lm = this.tracker.lastLandmarks;
    if (m?.status === 'ready' && lm) {
      this.checking = true;
      void m
        .describe(video, video.videoWidth, video.videoHeight, lm)
        .then((code) => this.checkDriver({ code, signature }))
        .finally(() => (this.checking = false));
    } else this.checkDriver({ code: null, signature });
  }

  private checkDriver(now: FaceIdentity) {
    if (this.view.phase !== 'driving' || !this.engine || !this.baseline) return;
    const ref: FaceIdentity = {
      code: this.tripCode?.v ?? this.baseline.faceDescriptor?.v ?? null,
      signature: this.tripSignature ?? this.baseline.faceSignature?.v ?? null,
    };
    const others = this.profiles.filter((p) => p.profileId !== this.baseline?.profileId);
    const different = isDifferentDriver(ref, now, others);
    if (different === true && now.code) this.newFaceCodes.push(now.code);
    else if (different === false) this.newFaceCodes = [];
    // When the new face was first seen: the new driver's calibration may only use later frames.
    if (different === true) this.newFaceSince ??= this.recentFrames.at(-1)?.t ?? null;
    else if (different === false) this.newFaceSince = null;
    if (different === false) {
      this.checkClock.settle();
      // Same person: keep their face code and proportions up to date for this trip.
      if (now.code) this.tripCode = updateDescriptor(this.tripCode, now.code);
      if (!this.tripSignature && now.signature) this.tripSignature = now.signature;
    }
    if (this.needsCal) this.calibrateInBackground();
    const checkDistance = ref.code && now.code ? faceIdDistance(ref.code, now.code) : null;
    if (this.watch.step(different)) {
      // The new face as the mean of the checks that confirmed it (one code alone is noisier).
      const code = meanCode(this.newFaceCodes) ?? now.code;
      this.newFaceCodes = [];
      void this.switchDriver({ code, signature: now.signature });
    } else if (this.view.driver) this.update({ driver: { ...this.view.driver, checkDistance } });
  }

  /** Calibration from the last 10 s of frames (car may be moving; the mount stays as it was). */
  private recentCalibration(): CalibrationProfile | null {
    const b = createCalibrationBuffer();
    for (const x of this.recentFrames) addFrame(b, x);
    const r = finishCalibration(b, new Date(), { ignoreMotionGates: true });
    if (!r.ok || !this.tripCal) return null;
    return { ...r.profile, gravityPhone: this.tripCal.gravityPhone, forwardPhone: this.tripCal.forwardPhone };
  }

  /**
   * Another person is driving. Saves the previous driver's face data and calibration, then loads
   * the new driver's saved data, or makes a new profile with a background calibration. Nothing is
   * announced; the driver chip and the live numbers simply follow the new driver.
   */
  private async switchDriver(now: FaceIdentity) {
    const old = this.baseline;
    // The outgoing driver's face data and calibration, taken before any trip state changes.
    let outgoing = old ? this.withIdentity(old) : null;
    // Frames from before the new face was first seen belong to the previous driver.
    const since = this.newFaceSince;
    if (since != null) this.recentFrames = this.recentFrames.filter((f) => f.t >= since);
    this.newFaceSince = null;
    const r = this.returningDriver(now, old);
    let p = r?.profile ?? null;
    if (!p) {
      p = createProfile(`Driver ${this.profiles.length + 1}`, uuid(), new Date());
      this.profiles.push(p);
    }
    // Ends the outgoing driver's part of the trip (their own driving statistics) and starts the
    // new driver's from zero; must run before the new calibration restarts the sample collector.
    const learning = this.engine?.switchDriver(p) ?? null;
    if (outgoing && learning) outgoing = mergeTrip(outgoing, learning);
    this.baseline = p;
    this.tripCode = now.code ? { version: 1, v: now.code, n: 1 } : undefined;
    this.tripSignature = now.signature;
    this.freshCal = null;
    this.saved = p.savedCalibration ?? null;
    this.refine.reset();
    this.watch.reset();
    this.checkClock.settle();
    const today = this.recentCalibration();
    this.needsCal = !today && !p.savedCalibration;
    if (p.savedCalibration) this.applyCalibration(fromSaved(p.savedCalibration, today ?? this.tripCal!));
    else if (today) {
      this.freshCal = today;
      this.saved = toSaved(today);
      this.applyCalibration(today);
    }
    this.update({ driver: this.driverView(r ? 'recognised' : 'new', r?.distance ?? null, r?.by ?? null) });
    // Store both drivers now: the outgoing one with this trip's part, the new one so a crash or a
    // closed tab cannot lose them. The in-memory list is updated first, so a quick switch back
    // finds the outgoing driver's newest face code and calibration.
    // A new driver is stored with their face code at once, so they are recognised next time
    // even if this trip never ends normally.
    const fresh = r ? null : this.withIdentity(p);
    if (outgoing) this.replaceProfile(outgoing);
    if (fresh) this.replaceProfile(fresh);
    await Promise.all([outgoing ? saveBaseline(outgoing) : null, fresh ? saveBaseline(fresh) : null]).catch(
      () => undefined,
    );
  }

  /**
   * Which stored driver just took over, if any. Normal recognition first; failing that, the
   * nearest stored driver within the "different person" distance: we already know it is not the
   * current driver, and a mid-trip face code is noisier than the calibration's, so a returning
   * driver must not end up as a duplicate "Driver N".
   */
  private returningDriver(now: FaceIdentity, current: PersonalBaselineProfile | null) {
    const pool = this.profiles.filter((p) => p.profileId !== current?.profileId);
    const r = recogniseDriver(now, pool);
    if (r || !now.code) return r;
    const ranked = pool
      .filter((p) => p.faceDescriptor)
      .map((p) => ({ profile: p, distance: faceIdDistance(now.code!, p.faceDescriptor!.v) }))
      .sort((a, b) => a.distance - b.distance);
    const [best, second] = ranked;
    if (!best || best.distance > T.FACE_ID_SWITCH_DIST) return null;
    if (second && second.distance - best.distance < T.FACE_ID_AMBIGUOUS_GAP) return null;
    return { ...best, by: 'face' as const, sure: false };
  }

  private replaceProfile(p: PersonalBaselineProfile) {
    this.profiles = this.profiles.map((x) => (x.profileId === p.profileId ? p : x));
  }

  private calibrateInBackground() {
    const today = this.recentCalibration();
    if (!today) return;
    this.needsCal = false;
    this.freshCal = today;
    this.saved = toSaved(today);
    this.applyCalibration(today);
  }

  private applyCalibration(cal: CalibrationProfile) {
    this.tripCal = cal;
    this.engine?.setCalibration(cal, { newDriver: true });
    if (this.saved?.learnedMs) this.update({ cutoffs: this.savedCutoffView(cal) });
    else this.cutoffsFor(cal);
  }

  /** The driver's profile with this trip's face data and calibration folded in. */
  private withIdentity(p: PersonalBaselineProfile): PersonalBaselineProfile {
    let next = p;
    if (this.tripSignature)
      next = { ...next, faceSignature: updateSignature(next.faceSignature, this.tripSignature) };
    if (this.tripCode)
      next = { ...next, faceDescriptor: updateDescriptor(next.faceDescriptor, this.tripCode.v) };
    // Only a real 10 s (or background) calibration joins the history of usual values.
    if (this.freshCal)
      next = { ...next, calibrationHistory: rememberCalibration(next.calibrationHistory, this.freshCal) };
    if (this.saved) next = { ...next, savedCalibration: this.saved };
    return next;
  }

  private finishCalibration() {
    const r = finishCalibration(this.calib, new Date(), { ignoreMotionGates: this.replay });
    const frames = this.calib.frames;
    this.calib = createCalibrationBuffer();
    if (!r.ok) {
      this.alerts.say(r.quality === 'moving' ? 'calib_stop' : 'calib_face', true);
      // The next attempt looks for a known face again.
      this.recogDecided = false;
      this.update({ calibProgress: 0, calibStage: 'recognising', calibHint: r.hint });
      return;
    }
    if (this.trueDepthSource) {
      // TrueDepth: two short guided steps measure this driver's closed-eye and yawn levels.
      this.td = { buf: createTdCalibBuffer(), base: r.profile, look: frames, warnings: r.warnings };
      this.alerts.say('calib_eyes_closed', true);
      this.update({ calibStep: 'eyes_closed', calibStage: 'calibrating', calibProgress: 0, calibHint: null });
      return;
    }
    this.beginDriving(r.profile, r.warnings, frames);
  }

  private beginDriving(profile: CalibrationProfile, warnings: string[], frames: FaceFeatures[] = []) {
    const r = { profile, warnings };
    this.alerts.say('calib_done', true);
    if (!this.replay) void saveCalibration(r.profile);
    if (this.learnsDrivers) this.identifyDriver(frames, r.profile);
    this.freshCal = r.profile;
    const cut = this.cutoffsFor(r.profile);
    this.tripCal = cut.profile;
    // A driver's first full calibration becomes their saved calibration (next trip skips it).
    if (this.learnsDrivers && this.baseline)
      this.saved = this.baseline.savedCalibration ?? toSaved(cut.profile);
    this.startEngine(cut.profile);
    this.update({
      phase: 'driving',
      calibStage: 'calibrating',
      calibStep: 'look',
      calibProgress: 1,
      calibHint: null,
      calibWarnings: cut.adjusted ? [...r.warnings, UNUSUAL_CALIBRATION] : r.warnings,
      eyeModel: { ...this.eyeModelView(), threshold: r.profile.eyeModelThreshold ?? null },
    });
  }

  /**
   * Recognise the driver from the calibration's face proportions: a known face loads its profile,
   * the first face seen for a profile without one enrols it, and a new face gets a new profile.
   * Without a usable measurement, the only / last-used profile is kept.
   */
  private identifyDriver(frames: FaceFeatures[], cal: CalibrationProfile) {
    const shapes = frames
      .filter(
        (f) =>
          f.faceFound &&
          f.shape &&
          Math.abs(f.yawDeg - cal.neutralYawDeg) <= SIGNATURE.maxPoseDeg &&
          Math.abs(f.pitchDeg - cal.neutralPitchDeg) <= SIGNATURE.maxPoseDeg,
      )
      .map((f) => f.shape!);
    const sig = signatureFrom(shapes);
    this.tripSignature = sig;
    const code = this.calCodes.length >= T.FACE_ID_MIN_CODES ? meanCode(this.calCodes) : null;
    this.tripCode = code ? { version: 1, v: code, n: 1 } : undefined;
    let how: DriverView['how'];
    let distance: number | null = null;
    let by: DriverView['by'] = null;
    let p: PersonalBaselineProfile | null = null;
    if (sig || code) {
      const m = recogniseDriver({ code, signature: sig }, this.profiles);
      const coded = this.profiles.filter((x) => x.faceDescriptor);
      if (code && coded.length) {
        distance = Math.min(...coded.map((x) => faceIdDistance(code, x.faceDescriptor!.v)));
        by = 'face';
      } else if (sig) {
        distance = nearestDriver(sig, this.profiles)?.distance ?? null;
        by = 'shape';
      }
      if (m) {
        p = m.profile;
        how = 'recognised';
        distance = m.distance;
        by = m.by;
      } else {
        p = this.profiles.find((x) => !x.faceSignature && !x.faceDescriptor) ?? null;
        how = p ? 'enrolled' : 'new';
      }
    } else {
      const active = this.opts.intelligence?.baselineProfileId;
      p = this.profiles.find((x) => x.profileId === active) ?? this.profiles[0] ?? null;
      how = 'fallback';
    }
    if (!p) {
      // The phone owner's name (from setup) names the first driver; later faces are "Driver N".
      const owner = this.opts.ownerName?.trim();
      const name = this.profiles.length === 0 && owner ? owner : `Driver ${this.profiles.length + 1}`;
      p = createProfile(name, uuid(), new Date());
      this.profiles.push(p);
      if (how === 'fallback') how = 'new';
    }
    this.baseline = p;
    // Recognised (or enrolled / new) by face: the trip is this driver's and may be learned. With no
    // face measurement, only when this is the one driver on the phone.
    this.faceConfirmed = how !== 'fallback' || this.profiles.length === 1;
    this.update({ driver: this.driverView(how, distance, by) });
  }

  private driverView(
    how: DriverView['how'],
    distance: number | null,
    by: DriverView['by'] = null,
  ): DriverView {
    const b = this.baseline;
    return {
      how,
      profileId: b?.profileId ?? null,
      name: b?.driverLocalId ?? null,
      distance,
      by,
      checkDistance: null,
      others: this.profiles
        .filter((p) => p.profileId !== b?.profileId)
        .map((p) => ({ profileId: p.profileId, name: p.driverLocalId })),
    };
  }

  /** "Not me": put this trip on another driver, a new driver ('new'), or nobody (null). */
  setDriver(choice: string | 'new' | null) {
    if (this.replay) return;
    let p: PersonalBaselineProfile | null = null;
    if (choice === 'new') {
      p = createProfile(`Driver ${this.profiles.length + 1}`, uuid(), new Date());
      this.profiles.push(p);
    } else if (choice) {
      p = this.profiles.find((x) => x.profileId === choice) ?? null;
    }
    this.baseline = p;
    this.engine?.setBaseline(p);
    this.watch.reset();
    this.refine.reset();
    // The eye and yawn cut-offs follow the driver: their saved calibration, else this trip's.
    const base = this.freshCal ?? this.tripCal;
    if (base && this.engine) {
      if (p?.savedCalibration) {
        this.saved = p.savedCalibration;
        this.tripCal = fromSaved(p.savedCalibration, base);
        this.update({ cutoffs: this.savedCutoffView(this.tripCal) });
      } else {
        this.tripCal = this.cutoffsFor(base).profile;
        this.saved = p ? toSaved(this.tripCal) : null;
      }
      this.engine.setCalibration(this.tripCal);
    }
    this.update({ driver: this.driverView(p ? 'chosen' : 'none', null) });
  }

  /**
   * This trip's calibration, kept near the current driver's usual eye and mouth values once
   * enough of their trips are stored (personalization/faceCutoffs.ts). A replay always uses its
   * own calibration, so its result never depends on what this phone has learned.
   */
  private cutoffsFor(cal: CalibrationProfile) {
    const cut = faceCutoffs(cal, this.replay ? null : this.baseline?.calibrationHistory);
    this.update({
      cutoffs: {
        source: cut.source,
        adjusted: cut.adjusted,
        trips: cut.trips,
        todayEarOpen: cal.earOpen,
        usualEarOpen: cut.usualEarOpen,
        earClosed: cut.profile.earClosedThreshold,
        yawnMar: cut.profile.marClosed + T.YAWN_MAR_DELTA,
        learnedMin: null,
      },
    });
    return cut;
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
        ? {
            flags: intel.flags,
            baseline: this.baseline,
            // Fixed 12 Dec: Home always passes false, so before this no trip was ever learned.
            driverConfirmed: intel.driverConfirmed || (this.faceConfirmed && this.baseline != null),
          }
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
    const td = this.trueDepthSource;
    const snap = this.engine?.snapshot() ?? null;
    // A refinement window with any warning above "low" is not learned (eyes may be drowsy).
    if (snap && (snap.level >= 2 || !['none', 'low'].includes(snap.warning.mode))) this.refine.tainted = true;
    this.update({
      snapshot: snap,
      fps: td ? td.stats().framesPerSec : this.tracker.fps,
      trueDepth: td ? { ...td.stats(), logging: td.logging } : null,
      recording: this.recorder.active,
      faceId: this.faceId?.status ?? 'off',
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
    if (this.baseline && !this.replay) {
      let next = this.baseline;
      // After a driver change this is only the last driver's part of the trip; each earlier
      // driver's part was learned into their own profile when they handed over.
      if (learning && record.baseline) {
        next = mergeTrip(next, learning);
        record.baseline.statusAfter = next.status;
      }
      // Remember this trip's face code, proportions, calibration and the refined saved calibration.
      next = this.withIdentity(next);
      await saveBaseline(next);
      this.baseline = next;
      this.replaceProfile(next);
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
    this.faceId?.dispose();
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
