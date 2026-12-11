/**
 * The Sajag engine: wires the pure detectors (face, motion, speed), the fusion scores and the
 * alert ladder on one session timeline. Live and replay runs use the same Engine; only the
 * source of samples differs.
 *
 * It must never touch the camera, DOM, audio or network directly: frames are converted to
 * FaceFeatures by the FaceTracker, speed limits come from an injected lookup, events go to an
 * injected sink, and alert actions go to an injected handler (the Alert Manager).
 */
import * as T from '../config/thresholds';
import { intelligenceConfig } from '../config/intelligence';
import { LiveNorms, type LiveNormsView } from '../personalization/liveNorms';
import { haversineM, roundCoord, uuid } from '../lib/math';
import {
  createFaceState,
  countsInWindow,
  distractionMs,
  perclos,
  perclosCoverageMs,
  stepFace,
  temporalMetrics,
  type FaceState,
  type FaceTemporalMetrics,
} from '../pipeline/face/episodes';
import type { TdEyeState } from '../pipeline/face/tdEye';
import {
  createAxisState,
  learnForward,
  linearAcc,
  toVehicleFrame,
  type AxisState,
} from '../pipeline/motion/axis';
import {
  createMotionState,
  flushMotion,
  pointsFor,
  stepMotion,
  type MotionState,
} from '../pipeline/motion/events';
import { createSpeedingState, stepSpeeding, type SpeedingState } from '../pipeline/speed/speeding';
import { createSpeedChangeState, stepSpeedChange } from '../pipeline/speed/speedChange';
import { AlertLadder, type LadderAction, type OverrideKind } from '../alerts/ladder';
import { WarningModes, type WarningAction, type WarningView } from '../alerts/warningModes';
import {
  Agreement,
  DrivingScore,
  fatigueScore,
  isNight,
  riskScore,
  riskScoreWithMultiplier,
} from '../fusion/scores';
import {
  IntelligenceHub,
  type IntelligenceDeps,
  type IntelligenceSnapshot,
} from '../intelligence/IntelligenceHub';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import type { TripLearning } from '../personalization/baselineEngine';
import { buildSummary } from '../fusion/tripSummary';
import type {
  AlertLevel,
  CalibrationProfile,
  DetectorEvent,
  EventType,
  FaceFeatures,
  GeoSample,
  MotionSample,
  PersonalBaselineProfile,
  RiskEvent,
  RiskState,
  TripSummary,
} from '../types';

/** Motion events: these warn once the car is rolling; face events need WARN_MIN_SPEED_KMH. */
const DRIVING_EVENTS = new Set<EventType>(['harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve', 'speeding']);

export interface EngineDeps {
  profile: CalibrationProfile;
  tripId?: string;
  replay?: boolean;
  /** Maps a session time to wall-clock time (night factor, ISO timestamps). */
  wallClock: (t: number) => Date;
  /** Returns the current road limit in km/h for a position, or null if unknown yet. */
  speedLimit?: (
    lat: number,
    lon: number,
  ) => { limitKmh: number; advisory: boolean; roadClass?: string | null } | null;
  /**
   * Advanced intelligence (docs/ADVANCED_INTELLIGENCE.md). Absent or all flags off: the engine
   * behaves exactly as before.
   */
  intelligence?: IntelligenceDeps;
  onEvent?: (e: RiskEvent) => void;
  /** Ladder actions (records, face-missing cue) and the five warning modes' actions (sound). */
  onAction?: (a: LadderAction | WarningAction, state: RiskState) => void;
  onForwardLearned?: (forwardPhone: [number, number, number]) => void;
  newId?: () => string;
}

export interface EngineSnapshot extends RiskState {
  speedKmh: number | null;
  limitKmh: number | null;
  limitAdvisory: boolean;
  perclos: number;
  agree: boolean;
  countdownEndsAt: number | null;
  sosSent: boolean;
  face: FaceFeatures | null;
  /** Eye-closure, blink, PERCLOS, yawn and nod measurements over time (display only). */
  faceMetrics: FaceTemporalMetrics;
  vehicle: { fwdG: number; latG: number; upG: number };
  forwardLearned: boolean;
  distanceKm: number;
  /** Full-precision position: stays on the phone except inside an SOS. */
  position: { lat: number | null; lon: number | null };
  /** How long the face has been out of view (0 when it is visible). */
  noFaceMs: number;
  /** Advanced intelligence diagnostics (null when every flag is off). */
  intelligence: IntelligenceSnapshot | null;
  /** What the driver is shown right now (five warning modes). */
  warning: WarningView;
  /** Live blink rate / length vs this driver's normal, and the last sudden change. */
  personal: LiveNormsView;
}

const ALERT_TYPES = new Set<EventType>(['alert_raised', 'alert_cleared', 'im_ok', 'rest_suggested', 'sos']);
const REASON_WINDOW_MS = 30_000;

export class Engine {
  readonly tripId: string;
  private face: FaceState = createFaceState();
  private axis: AxisState;
  private motion: MotionState = createMotionState();
  private speeding: SpeedingState = createSpeedingState();
  private driving = new DrivingScore();
  private agreement = new Agreement();
  /** Scores and records levels; the SOS path belongs to the warning modes. */
  readonly ladder = new AlertLadder({ sos: false });
  readonly warnings = new WarningModes();
  /** Detector events that started since the last tick (warning modes). */
  private newTypes: EventType[] = [];
  /** Eyes seen open (face visible, no closure) since this time. */
  private openSinceT: number | null = null;
  private events = new Map<string, RiskEvent>();
  private recent: { t: number; type: EventType }[] = [];
  private newId: () => string;

  private t = 0;
  private startT: number | null = null;
  private lastTick = -Infinity;
  private lastFace: FaceFeatures | null = null;
  private speedKmh: number | null = null;
  private prevSpeedKmh: number | null = null;
  private lastStoppedT: number | null = null;
  private lat: number | null = null;
  private lon: number | null = null;
  private limit: { limitKmh: number; advisory: boolean } | null = null;
  private distanceM = 0;
  private drivingMs = 0;
  private lastGeoT: number | null = null;
  private riskSum = 0;
  private riskSamples = 0;
  private maxRisk = 0;
  private lastMicrosleepT: number | null = null;
  private pendingNewMicrosleep = false;
  /** New risk evidence since the last tick: ends I'M OK cooldowns and repeats the L1 cue. */
  private pendingEvidence = false;
  /** Last time an ongoing speeding episode counted as new evidence (or I'M OK was pressed). */
  private speedingCueT = -Infinity;
  /** "I can't see your face" warning state (spoken; separate from the scores). */
  private noFace = {
    since: null as number | null,
    seenSince: null as number | null,
    lastWarn: null as number | null,
    warnings: 0,
  };
  private pendingNoFaceMs: number | null = null;
  private faceCueT = -Infinity;
  private state: RiskState;
  mode: 'full' | 'basic' = 'basic';
  /** Advanced intelligence: observes the detectors; never changes a level (null = all off). */
  readonly intel: IntelligenceHub | null;

  constructor(private readonly deps: EngineDeps) {
    this.tripId = deps.tripId ?? uuid();
    this.newId = deps.newId ?? uuid;
    this.axis = createAxisState(deps.profile.gravityPhone, deps.profile.forwardPhone);
    this.state = { t: 0, fatigue: 0, driving: 0, risk: 0, level: 0, reasons: [], mode: this.mode };
    const flags = deps.intelligence?.flags;
    this.intel =
      deps.intelligence && flags && Object.values(flags).some(Boolean)
        ? new IntelligenceHub(deps.intelligence, deps.profile, !!deps.replay, deps.wallClock)
        : null;
    this.norms = new LiveNorms(deps.intelligence?.baseline ?? null);
  }

  /** Live blink rate / length vs this driver's normal (personalization/liveNorms.ts). */
  private norms: LiveNorms;
  private normBlinkId: string | null = null;

  private stepNorms(f: FaceFeatures) {
    this.norms.onFrame(f.t, f.faceFound);
    const c = this.face.lastClosureEnded;
    if (c && c.id !== this.normBlinkId) {
      this.normBlinkId = c.id;
      const ms = c.end - c.start;
      if (ms >= intelligenceConfig.personalization.minBlinkMs && ms < T.LONG_BLINK_MS)
        this.norms.onBlink(c.end, ms);
    }
  }

  // ------------------------------------------------------------------ inputs

  /** Read-only: the TrueDepth eye decision state (night-test log, debug). */
  tdEyeState(): TdEyeState {
    return this.face.tdEye;
  }

  handleFace(f: FaceFeatures) {
    this.advance(f.t);
    this.lastFace = f;
    const evs = stepFace(this.face, f, {
      speedKmh: this.speedKmh,
      profile: this.deps.profile,
      newId: this.newId,
    });
    for (const e of evs) {
      const isNew = !this.events.has(e.id);
      // The microsleep event repeats on every frame while the eyes stay closed, so the score's
      // hold (F_MICROSLEEP_HOLD_MS) counts from when the eyes reopen, not from the 2 s mark.
      if (e.type === 'microsleep') this.lastMicrosleepT = f.t;
      if (e.type === 'microsleep' && isNew && this.microsleepAtSpeed()) {
        this.pendingNewMicrosleep = true;
      }
      this.record(e);
      this.intel?.onDetectorEvent(e, isNew);
    }
    this.intel?.onFace(f, this.face);
    this.stepNorms(f);
    if (f.faceFound && !this.face.closure) this.openSinceT ??= f.t;
    else this.openSinceT = null;
    this.stepNoFace(f);
    this.tick(true);
  }

  /** Mean camera-frame brightness 0–255 (context explanation only). */
  handleLuma(t: number, luma: number) {
    this.intel?.onLuma(t, luma);
  }

  /**
   * Spoken warning when the camera cannot see a face: 2 s while moving, 3 s when parked, then
   * every 15 s while it stays missing (parked: at most 3 times, the driver may have left).
   * Independent of the scores and the ladder, so it works parked and right after I'M OK.
   */
  private stepNoFace(f: FaceFeatures) {
    const nf = this.noFace;
    if (f.faceFound) {
      nf.seenSince ??= f.t;
      if (f.t - nf.seenSince >= T.NO_FACE_REARM_MS) {
        nf.since = null;
        nf.lastWarn = null;
        nf.warnings = 0;
      }
      return;
    }
    nf.seenSince = null;
    nf.since ??= f.t;
    const moving = (this.speedKmh ?? 0) > T.DISTRACTION_MIN_SPEED_KMH;
    const missingMs = f.t - nf.since;
    if (missingMs < (moving ? T.NO_FACE_WARN_MOVING_MS : T.NO_FACE_WARN_PARKED_MS)) return;
    if (nf.lastWarn != null && f.t - nf.lastWarn < T.NO_FACE_REPEAT_MS) return;
    if (!moving && nf.warnings >= T.NO_FACE_PARKED_MAX_WARNINGS) return;
    nf.lastWarn = f.t;
    nf.warnings += 1;
    this.pendingNoFaceMs = missingMs;
  }

  /** How long the face has been out of view right now (0 when visible or briefly back). */
  private noFaceMs(): number {
    const nf = this.noFace;
    return nf.since != null && nf.seenSince == null ? this.t - nf.since : 0;
  }

  handleMotion(s: MotionSample) {
    this.advance(s.t);
    const a = linearAcc(s, this.axis.up);
    if (this.isPullingAway() && learnForward(this.axis, a)) {
      this.deps.onForwardLearned?.(this.axis.forward);
    }
    const v = toVehicleFrame(a, this.axis);
    for (const e of stepMotion(this.motion, s.t, v, this.newId)) {
      this.driving.add(e.t + e.durationMs, pointsFor(e.type, e.severity * T.SEVERITY_MAX_SCALE));
      this.record(e);
      this.lastMotionEventT[e.type] = s.t;
    }
    this.intel?.onMotion(s.t, s.accG, this.motion.last, this.speedKmh, this.axis.forwardLearned);
    this.tick(false);
  }

  handleGeo(g: GeoSample) {
    this.advance(g.t);
    this.intel?.onGeo(g);
    if (g.accuracyM > T.GPS_MAX_ACCURACY_M) {
      this.tick(false);
      return;
    }
    const hasPos = Number.isFinite(g.lat) && Number.isFinite(g.lon);
    if (hasPos) {
      if (this.lat != null && this.lon != null)
        this.distanceM += haversineM(this.lat, this.lon, g.lat, g.lon);
      this.lat = g.lat;
      this.lon = g.lon;
    }
    this.prevSpeedKmh = this.speedKmh;
    this.speedKmh = g.speedKmh;
    if (g.speedKmh != null && g.speedKmh < 3) this.lastStoppedT = g.t;
    if (this.lastGeoT != null && (g.speedKmh ?? 0) > T.PARKED_SPEED_KMH)
      this.drivingMs += g.t - this.lastGeoT;
    this.lastGeoT = g.t;
    if (hasPos) {
      const fresh = this.deps.speedLimit?.(g.lat, g.lon) ?? null;
      this.limit = fresh ?? this.limit;
      this.intel?.onLimit(g.t, fresh);
    }
    const sp = stepSpeeding(this.speeding, g.t, g.speedKmh, this.limit?.limitKmh ?? null, this.newId);
    this.driving.add(g.t, sp.points);
    for (const e of sp.events) this.record(e);
    // Harsh braking / rapid acceleration from the speed change (GPS or the demo slider), unless
    // the motion sensor already reported the same thing.
    for (const e of stepSpeedChange(this.speedChange, g.t, g.speedKmh, this.newId)) {
      if (g.t - (this.lastMotionEventT[e.type] ?? -Infinity) < T.SPEED_CHANGE_DEDUP_MS) continue;
      this.driving.add(e.t + e.durationMs, pointsFor(e.type, e.severity * T.SEVERITY_MAX_SCALE));
      this.record(e);
    }
    this.tick(true);
  }

  private speedChange = createSpeedChangeState();
  private lastMotionEventT: Partial<Record<EventType, number>> = {};

  /** Driver pressed I'M OK. */
  /**
   * New eye and yawn cut-offs mid-trip (the driver was corrected, so their usual values apply).
   * Only the face measurement fields are taken; the phone mount and axis stay as calibrated.
   */
  setCalibration(p: CalibrationProfile, opts: { newDriver?: boolean } = {}) {
    this.deps.profile = {
      ...this.deps.profile,
      earOpen: p.earOpen,
      earClosedThreshold: p.earClosedThreshold,
      marClosed: p.marClosed,
      // Another person sits differently and has their own eye-model threshold; the phone mount
      // (gravity, forward axis) is unchanged.
      ...(opts.newDriver
        ? {
            neutralYawDeg: p.neutralYawDeg,
            neutralPitchDeg: p.neutralPitchDeg,
            neutralRollDeg: p.neutralRollDeg,
            eyeModelThreshold: p.eyeModelThreshold,
          }
        : {}),
    };
    this.intel?.setCalibration(this.deps.profile, !!opts.newDriver);
  }

  /**
   * Another person took over mid-trip: ends the previous driver's part of the trip and returns
   * what may be learned from it for their profile (see IntelligenceHub.switchDriver).
   */
  switchDriver(baseline: PersonalBaselineProfile | null): TripLearning | null {
    this.norms = new LiveNorms(baseline);
    return this.intel?.switchDriver(baseline, this.drivingMs, this.t, this.startT ?? this.t) ?? null;
  }

  /** Driver corrected during the trip (see IntelligenceHub.setBaseline). */
  setBaseline(baseline: PersonalBaselineProfile | null) {
    this.norms = new LiveNorms(baseline);
    this.intel?.setBaseline(baseline);
  }

  imOk(t = this.t) {
    this.advance(t);
    this.speedingCueT = t;
    const actions = this.ladder.imOk(t);
    this.applyActions(actions);
    const closureMs = this.face.closure ? t - this.face.closure.start : 0;
    this.applyWarnings(this.warnings.imOk(t, closureMs));
    this.state = this.computeState(t);
  }

  // ------------------------------------------------------------------ fusion

  private advance(t: number) {
    if (this.startT == null) this.startT = t;
    this.t = Math.max(this.t, t);
  }

  private isPullingAway(): boolean {
    return (
      this.speedKmh != null &&
      this.prevSpeedKmh != null &&
      this.speedKmh > this.prevSpeedKmh &&
      this.speedKmh < 25 &&
      this.lastStoppedT != null &&
      this.t - this.lastStoppedT < 8000
    );
  }

  /**
   * A microsleep counts as "at speed" above OVERRIDE_MICROSLEEP_MIN_KMH, and also when the speed
   * is unknown (no GPS fix yet, indoors, tunnel): eyes shut for 2 s must never be met with only a
   * soft beep because the GPS is silent. A known low speed (parked) keeps the gentler cue.
   */
  private microsleepAtSpeed(): boolean {
    return this.speedKmh == null || this.speedKmh > T.OVERRIDE_MICROSLEEP_MIN_KMH;
  }

  private override(): OverrideKind | null {
    const sp = this.speedKmh ?? 0;
    if (this.face.closure?.emitted && this.microsleepAtSpeed()) return 'microsleep';
    if (distractionMs(this.face, this.t) >= T.OVERRIDE_LOOK_AWAY_MS && sp > T.OVERRIDE_LOOK_AWAY_MIN_KMH) {
      return 'look_away';
    }
    return null;
  }

  private computeState(t: number): RiskState {
    const c = countsInWindow(this.face, t);
    const F = fatigueScore({
      // Until a full window of face history exists, missing time counts as eyes open, so one
      // blink in the first frames after calibration cannot read as "100% closed" and beep.
      perclos: perclos(this.face) * Math.min(1, perclosCoverageMs(this.face) / T.PERCLOS_WINDOW_MS),
      longBlinks5min: c.longBlinks,
      yawns5min: c.yawns,
      nods5min: c.nods,
      distractionMs: distractionMs(this.face, t),
      lastMicrosleepT: this.lastMicrosleepT,
      t,
    });
    const D = this.driving.value(t);
    // Context on: the context engine applies the night / long-trip factors (once, with reasons).
    // Off, or if it failed: the existing formula, unchanged.
    const m = this.intel?.contextEnabled ? this.intel.riskMultiplier(t) : null;
    const R =
      m != null
        ? riskScoreWithMultiplier(F, D, m)
        : riskScore(F, D, {
            night: isNight(this.deps.wallClock(t).getHours()),
            drivingMs: this.drivingMs,
          });
    this.recent = this.recent.filter((r) => t - r.t <= REASON_WINDOW_MS);
    const reasons = [...new Set(this.recent.map((r) => r.type))];
    // An episode already raising F can be a tick ahead of its event: name it in the reasons
    // so the voice says the right thing ("Eyes on the road", not "You seem tired").
    const ongoing: [boolean, EventType][] = [
      [this.face.lookAway != null && t - this.face.lookAway.start >= T.LOOK_AWAY_HOLD_MS, 'look_away'],
      [this.face.faceLost != null && t - this.face.faceLost.start >= T.FACE_LOST_HOLD_MS, 'face_lost'],
      [!!this.face.closure?.emitted, 'microsleep'],
      [this.speeding.emitted, 'speeding'],
    ];
    for (const [on, type] of ongoing) if (on && !reasons.includes(type)) reasons.push(type);
    return { t, fatigue: F, driving: D, risk: R, level: this.ladder.level, reasons, mode: this.mode };
  }

  private tick(force: boolean) {
    const t = this.t;
    if (!force && t - this.lastTick < T.FUSION_TICK_MS) return;
    this.lastTick = t;
    const st = this.computeState(t);
    const agree = this.agreement.update(t, st.fatigue, st.driving);
    const actions = this.ladder.tick({
      t,
      R: st.risk,
      F: st.fatigue,
      agree,
      override: this.override(),
      newMicrosleep: this.pendingNewMicrosleep,
      newEvidence: this.pendingEvidence,
      remind: this.pendingEvidence,
      perclos: perclosCoverageMs(this.face) >= T.PERCLOS_MIN_COVERAGE_MS ? perclos(this.face) : 0,
      drivingMs: this.drivingMs,
      speedKmh: this.speedKmh,
      replay: !!this.deps.replay,
    });
    this.pendingNewMicrosleep = false;
    this.pendingEvidence = false;
    // The no-face warning is spoken after the ladder's own cue, and not over the SOS countdown.
    // If an L1 cue just said "I can't see your face" (face lost while moving), skip it.
    if (
      st.reasons.includes('face_lost') &&
      actions.some((a) => (a.kind === 'raise' && a.level === 1) || a.kind === 'remind')
    )
      this.faceCueT = t;
    const cueSaidIt = t - this.faceCueT < T.L1_REMIND_MIN_GAP_MS;
    // Speed gate (Patil, 12 Dec): see WARN_MIN_SPEED_KMH. Unknown speed counts as stopped.
    const speedNow = this.speedKmh ?? 0;
    const fast = speedNow >= T.WARN_MIN_SPEED_KMH;
    // Braking to a stop: the car was rolling a moment ago, so the brake event still counts.
    const rolling = Math.max(speedNow, this.prevSpeedKmh ?? 0) >= T.WARN_EYES_MIN_SPEED_KMH;
    if (this.pendingNoFaceMs != null && this.ladder.level < 4 && !cueSaidIt && fast)
      actions.push({ kind: 'face_missing', ms: Math.round(this.pendingNoFaceMs) });
    this.pendingNoFaceMs = null;
    // Fatigue trend: evidence only. A rest prompt is spoken only when nothing louder is going on
    // (L0/L1, not parked); it never changes the level, the score or the SOS path.
    const tr = this.intel?.trendTick(
      t,
      st.fatigue,
      perclosCoverageMs(this.face) >= T.PERCLOS_MIN_COVERAGE_MS ? perclos(this.face) : null,
    );
    const parkedNow = this.speedKmh != null && this.speedKmh < T.PARKED_SPEED_KMH;
    if (
      tr?.prompt &&
      (tr.to === 'worsening' || tr.to === 'persistent') &&
      this.ladder.level <= 1 &&
      !parkedNow &&
      fast
    )
      actions.push({ kind: 'trend_warning', status: tr.to });
    this.riskSum += st.risk;
    this.riskSamples += 1;
    this.maxRisk = Math.max(this.maxRisk, st.risk);
    this.state = { ...st, level: this.ladder.level };
    this.applyActions(actions);
    const sp = this.speedKmh ?? 0;
    const normChange = this.norms.tick(t, fast);
    const warn = this.warnings.step({
      personalChange: normChange?.message ?? null,
      t,
      // Eye closures warn once the car is rolling; below that (or speed unknown) they are ignored.
      closureMs: this.face.closure && rolling ? t - this.face.closure.start : 0,
      openMs: this.openSinceT != null ? t - this.openSinceT : 0,
      newEvents: this.newTypes.filter((e) => (DRIVING_EVENTS.has(e) ? rolling : fast)),
      lookAwayAtSpeed:
        fast && distractionMs(this.face, t) >= T.OVERRIDE_LOOK_AWAY_MS && sp > T.OVERRIDE_LOOK_AWAY_MIN_KMH,
      // Fatigue and risk warnings only at speed.
      ladder: fast ? actions : [],
      ladderLevel: fast ? this.ladder.level : 0,
      parked: this.speedKmh != null && this.speedKmh < T.PARKED_SPEED_KMH,
    });
    this.newTypes = [];
    this.applyWarnings(warn);
    this.lastAgree = agree;
    this.recordEval(t, st);
  }

  // ------------------------------------------------------------------ evaluation (E3)

  /** 1 Hz risk trace plus single-signal "shadow" alarms, for docs/DEMO_AND_EVALUATION.md E3. */
  private evalState = {
    trace: [] as { t: number; F: number; D: number; R: number; level: AlertLevel }[],
    lastTraceT: -Infinity,
    shadow: {
      camera: { active: false, entries: [] as number[] },
      motion: { active: false, entries: [] as number[] },
      fusion: { active: false, entries: [] as number[] },
    },
  };

  private recordEval(t: number, st: RiskState) {
    const e = this.evalState;
    if (t - e.lastTraceT >= 1000) {
      e.lastTraceT = t;
      const r1 = (x: number) => Math.round(x * 10) / 10;
      e.trace.push({
        t: Math.round(t),
        F: r1(st.fatigue),
        D: r1(st.driving),
        R: r1(st.risk),
        level: this.ladder.level,
      });
    }
    const edge = (key: 'camera' | 'motion' | 'fusion', on: boolean) => {
      const sh = e.shadow[key];
      if (on && !sh.active) sh.entries.push(Math.round(t));
      sh.active = on;
    };
    edge('camera', st.fatigue >= T.L2_RISK);
    edge('motion', st.driving >= T.L2_RISK);
    edge('fusion', this.ladder.level >= 2);
  }

  /** Everything evaluate_replay.py needs: events, a 1 Hz trace and L2 entry times per configuration. */
  evalReport() {
    const e = this.evalState;
    return {
      tripId: this.tripId,
      startT: this.startT ?? 0,
      endT: this.t,
      events: this.allEvents().map((ev) => ({
        type: ev.type,
        t: Date.parse(ev.startedAt) - this.deps.wallClock(0).getTime(),
        durationMs: ev.durationMs,
        alertLevel: ev.alertLevel,
      })),
      trace: e.trace,
      l2Entries: {
        camera_only: e.shadow.camera.entries,
        motion_only: e.shadow.motion.entries,
        fusion: e.shadow.fusion.entries,
      },
      /** Fatigue-trend status changes (empty when the trend is off), for lead-time evaluation. */
      trend: (this.intel?.trendTransitions() ?? []).map((x) => ({
        t: Math.round(x.t),
        from: x.from,
        to: x.to,
        score: x.score,
        indicators: x.indicators,
      })),
    };
  }
  private lastAgree = false;

  private applyActions(actions: LadderAction[]) {
    for (const a of actions) {
      const now = this.state;
      const level = this.ladder.level;
      const base = { t: this.t, durationMs: 0, peakValue: null, final: true };
      if (a.kind === 'raise')
        this.record(
          { ...base, id: this.newId(), type: 'alert_raised', severity: a.level / 4, peakValue: a.level },
          a.level,
        );
      if (a.kind === 'clear')
        this.record(
          { ...base, id: this.newId(), type: 'alert_cleared', severity: 0, peakValue: a.from },
          level,
        );
      if (a.kind === 'im_ok') this.record({ ...base, id: this.newId(), type: 'im_ok', severity: 0 }, a.from);
      if (a.kind === 'rest')
        this.record({ ...base, id: this.newId(), type: 'rest_suggested', severity: 0.5 }, level);
      if (a.kind === 'sos') this.record({ ...base, id: this.newId(), type: 'sos', severity: 1 }, 4);
      this.deps.onAction?.(a, { ...now, level });
    }
  }

  private applyWarnings(actions: WarningAction[]) {
    for (const a of actions) {
      if (a.kind === 'warn_sos')
        this.record(
          {
            t: this.t,
            durationMs: 0,
            peakValue: null,
            final: true,
            id: this.newId(),
            type: 'sos',
            severity: 1,
          },
          4,
        );
      this.deps.onAction?.(a, { ...this.state });
    }
  }

  private record(e: DetectorEvent, level: AlertLevel = this.ladder.level) {
    const prev = this.events.get(e.id);
    if (!prev && !ALERT_TYPES.has(e.type)) this.newTypes.push(e.type);
    if (!ALERT_TYPES.has(e.type)) this.noteEvidence(e, !prev);
    const ev: RiskEvent = {
      id: e.id,
      tripId: this.tripId,
      type: e.type,
      startedAt: this.deps.wallClock(e.t).toISOString(),
      durationMs: e.durationMs,
      severity: Math.round(e.severity * 1000) / 1000,
      peakValue: e.peakValue,
      riskScore: Math.round(prev?.riskScore ?? this.state.risk),
      alertLevel: prev?.alertLevel ?? level,
      speedKmh: this.speedKmh != null ? Math.round(this.speedKmh) : null,
      lat: this.lat != null ? roundCoord(this.lat) : null,
      lon: this.lon != null ? roundCoord(this.lon) : null,
    };
    this.events.set(e.id, ev);
    if (!ALERT_TYPES.has(e.type) && !prev) this.recent.push({ t: this.t, type: e.type });
    this.deps.onEvent?.(ev);
  }

  /**
   * Any new face, driving or speeding event is new evidence: it ends an I'M OK cooldown and
   * repeats the L1 cue. A speeding episode that is still going counts again once a minute
   * (counted from its start, its last cue or the last I'M OK).
   */
  private noteEvidence(e: DetectorEvent, isNew: boolean) {
    if (e.final && !isNew) return;
    if (e.type === 'speeding') {
      if (!isNew && this.t - this.speedingCueT < T.SPEEDING_REMIND_MS) return;
      this.speedingCueT = this.t;
    } else if (!isNew) {
      return;
    }
    this.pendingEvidence = true;
  }

  // ------------------------------------------------------------------ outputs

  snapshot(): EngineSnapshot {
    return {
      ...this.state,
      speedKmh: this.speedKmh,
      limitKmh: this.limit?.limitKmh ?? null,
      limitAdvisory: this.limit?.advisory ?? true,
      perclos: perclos(this.face),
      agree: this.lastAgree,
      countdownEndsAt: this.warnings.countdownEndsAt,
      sosSent: this.warnings.sosSent,
      face: this.lastFace,
      faceMetrics: temporalMetrics(this.face, this.t),
      vehicle: this.motion.last,
      forwardLearned: this.axis.forwardLearned,
      distanceKm: this.distanceM / 1000,
      position: { lat: this.lat, lon: this.lon },
      noFaceMs: this.noFaceMs(),
      intelligence: this.intel?.snapshot() ?? null,
      personal: this.norms.view(),
      warning: this.warnings.view(),
    };
  }

  allEvents(): RiskEvent[] {
    return [...this.events.values()];
  }

  /** Trip-end intelligence record and baseline learning (null when every flag is off). */
  finishIntelligence(): { record: TripIntelligence; learning: TripLearning | null } | null {
    return this.intel?.finish(this.tripId, this.t, this.drivingMs) ?? null;
  }

  /** Ends the trip: flushes held-back events and returns the summary. */
  finish(): TripSummary {
    for (const e of flushMotion(this.motion)) this.record(e);
    const startT = this.startT ?? this.t;
    return buildSummary(
      {
        tripId: this.tripId,
        startedAt: this.deps.wallClock(startT),
        endedAt: this.deps.wallClock(this.t),
        distanceKm: this.distanceM / 1000,
        drivingMs: this.drivingMs,
        riskSum: this.riskSum,
        riskSamples: this.riskSamples,
        maxRisk: this.maxRisk,
      },
      this.allEvents(),
    );
  }
}
