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
import { haversineM, roundCoord, uuid } from '../lib/math';
import {
  createFaceState,
  countsInWindow,
  distractionMs,
  perclos,
  perclosCoverageMs,
  stepFace,
  type FaceState,
} from '../pipeline/face/episodes';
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
import {
  buildWindow,
  createModelWindowState,
  gyroToXyz,
  pushSample,
  windowPeaks,
  type ModelWindowState,
} from '../pipeline/motion/modelWindow';
import {
  createModelFusionState,
  decideModel,
  noteRuleEvent,
  stepModelWindow,
  type ModelFusionState,
} from '../pipeline/motion/modelEvents';
import { createRashState, noteDrivingEvent, type RashState } from '../pipeline/motion/rash';
import { createWeaveState, stepWeave, type WeaveState } from '../pipeline/motion/weave';
import { TirednessTrend, type TrendView } from '../fusion/tiredness';
import { FATIGUE_SIGNS, riskyHours, type DriverProfile, type TripLearning } from '../profile/driverProfile';
import { AlertLadder, type LadderAction, type OverrideKind } from '../alerts/ladder';
import { Agreement, DrivingScore, fatigueScore, isNight, riskScore } from '../fusion/scores';
import { buildSummary } from '../fusion/tripSummary';
import type {
  AlertLevel,
  CalibrationProfile,
  DetectorEvent,
  EventSource,
  EventType,
  FaceFeatures,
  GeoSample,
  MotionSample,
  RiskEvent,
  RiskState,
  SleepBand,
  TripSummary,
} from '../types';

export interface EngineDeps {
  profile: CalibrationProfile;
  tripId?: string;
  replay?: boolean;
  /** Maps a session time to wall-clock time (night factor, ISO timestamps). */
  wallClock: (t: number) => Date;
  /** Returns the current road limit in km/h for a position, or null if unknown yet. */
  speedLimit?: (lat: number, lon: number) => { limitKmh: number; advisory: boolean } | null;
  onEvent?: (e: RiskEvent) => void;
  onAction?: (a: LadderAction, state: RiskState) => void;
  onForwardLearned?: (forwardPhone: [number, number, number]) => void;
  newId?: () => string;
  /**
   * Driving-event 1D-CNN: class probabilities for one (100, 6) window, or null while it is off.
   * Missing or failing = rules only (the rules are always on).
   */
  classifyDriving?: (window: Float32Array) => number[] | null;
  /** Last night's sleep from the pre-trip check (slow layer). */
  sleep?: SleepBand | null;
  /** What Sajag has learned about this driver over past trips (slow layer, reminders). */
  driverProfile?: DriverProfile | null;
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
  vehicle: { fwdG: number; latG: number; upG: number };
  forwardLearned: boolean;
  distanceKm: number;
  /** Full-precision position: stays on the phone except inside an SOS. */
  position: { lat: number | null; lon: number | null };
  /** How long the face has been out of view (0 when it is visible). */
  noFaceMs: number;
  /** Slow layer: tiredness trend and break planning. */
  tiredness: TrendView;
  /** Driving model activity this trip (windows classified, events it added or confirmed). */
  drivingModel: { windows: number; modelOnly: number; confirmed: number };
}

const ALERT_TYPES = new Set<EventType>([
  'alert_raised',
  'alert_cleared',
  'im_ok',
  'rest_suggested',
  'break_reminder',
  'sos',
]);
const RULE_DRIVING = new Set<EventType>(['harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve']);
const FATIGUE_SIGN_SET = new Set<EventType>(FATIGUE_SIGNS);
const REASON_WINDOW_MS = 30_000;

export class Engine {
  readonly tripId: string;
  private face: FaceState = createFaceState();
  private axis: AxisState;
  private motion: MotionState = createMotionState();
  private speeding: SpeedingState = createSpeedingState();
  private driving = new DrivingScore();
  private agreement = new Agreement();
  readonly ladder = new AlertLadder();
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
  // ---- driving model, rash driving, lane weaving, phone use ----
  private modelWin: ModelWindowState = createModelWindowState();
  private modelFusion: ModelFusionState = createModelFusionState();
  private lastModelT = -Infinity;
  private modelStats = { windows: 0, modelOnly: 0, confirmed: 0 };
  private rash: RashState = createRashState();
  private weave: WeaveState = createWeaveState();
  private weaveTimes: number[] = [];
  private lastPhoneUseT: number | null = null;
  // ---- slow layer and per-driver learning ----
  private trend: TirednessTrend;
  private learn = {
    drivingMinByHour: Array(24).fill(0) as number[],
    fatigueByHour: Array(24).fill(0) as number[],
    firstFatigueMin: null as number | null,
    earlySum: 0,
    earlyN: 0,
    earlyFatigue: false,
    lastEarlyT: -Infinity,
  };

  constructor(private readonly deps: EngineDeps) {
    this.tripId = deps.tripId ?? uuid();
    this.newId = deps.newId ?? uuid;
    this.axis = createAxisState(deps.profile.gravityPhone, deps.profile.forwardPhone);
    this.state = { t: 0, fatigue: 0, driving: 0, risk: 0, level: 0, reasons: [], mode: this.mode };
    const dp = deps.driverProfile ?? null;
    this.trend = new TirednessTrend({
      sleep: deps.sleep ?? null,
      perclosNormal: dp?.perclosNormal ?? null,
      tiringOnsetMin: dp?.tiringOnsetMin ?? null,
      riskyHours: dp ? riskyHours(dp) : [],
    });
  }

  // ------------------------------------------------------------------ inputs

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
      if (e.type === 'microsleep' && isNew) {
        this.lastMicrosleepT = f.t;
        if ((this.speedKmh ?? 0) > T.OVERRIDE_MICROSLEEP_MIN_KMH) this.pendingNewMicrosleep = true;
      }
      this.record(e);
    }
    this.stepNoFace(f);
    this.tick(true);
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
      this.record(e, this.ladder.level, 'rule');
      noteRuleEvent(this.modelFusion, e);
      this.checkRash(e.t + e.durationMs, e.type);
    }
    const weave = stepWeave(this.weave, s.t, this.motion.last.latG, this.speedKmh, this.newId);
    if (weave) {
      this.weaveTimes.push(s.t);
      this.record(weave);
    }
    this.stepDrivingModel(s, a);
    this.tick(false);
  }

  /**
   * Driving-event model, once a second while moving: classify the last 2 s, then decide older
   * candidates against the rule events (confirmed by both, or a model-only event). With no model
   * (or a failed one) this does nothing and the rules carry on alone.
   */
  private stepDrivingModel(s: MotionSample, linAcc: [number, number, number]) {
    const classify = this.deps.classifyDriving;
    if (!classify) return;
    pushSample(this.modelWin, s.t, linAcc, gyroToXyz(s.gyro), this.axis);
    if (s.t - this.lastModelT >= T.DRIVING_MODEL_HOP_MS && (this.speedKmh ?? 0) >= T.DRIVING_MODEL_MIN_KMH) {
      const w = buildWindow(this.modelWin, s.t);
      if (w) {
        this.lastModelT = s.t;
        const probs = classify(w);
        if (probs) {
          this.modelStats.windows += 1;
          stepModelWindow(this.modelFusion, s.t, probs, windowPeaks(w), this.speedKmh, this.newId);
        }
      }
    }
    for (const d of decideModel(this.modelFusion, s.t)) {
      if (d.kind === 'confirm') {
        const ev = this.events.get(d.ruleId);
        if (ev && ev.source !== 'both') {
          this.modelStats.confirmed += 1;
          const up: RiskEvent = { ...ev, source: 'both' };
          this.events.set(ev.id, up);
          this.deps.onEvent?.(up);
        }
        continue;
      }
      const e = d.event;
      this.modelStats.modelOnly += 1;
      this.driving.add(e.t + e.durationMs, pointsFor(e.type, d.scale) * T.DRIVING_MODEL_POINTS_FACTOR);
      this.record(e, this.ladder.level, 'model');
      this.checkRash(e.t + e.durationMs, e.type);
    }
  }

  /** Rash driving: a pattern over the harsh events (rule or model) and speeding. */
  private checkRash(t: number, type: EventType) {
    if (!RULE_DRIVING.has(type)) return;
    const rash = noteDrivingEvent(this.rash, t, type, this.speeding.emitted, this.newId);
    if (!rash) return;
    this.driving.add(t, T.POINTS_RASH);
    this.record(rash);
  }

  /**
   * The driver left the Sajag screen for `awayMs` while moving (another app, a call): recorded
   * as phone use when they come back, which raises the distraction cue ("Please don't use the
   * phone while driving"). Called by the DriveSession; ignored when parked or too short.
   */
  phoneUse(t: number, awayMs: number, speedKmh: number | null) {
    if (awayMs < T.PHONE_USE_MIN_MS || awayMs > T.PHONE_USE_MAX_MS) return;
    if ((speedKmh ?? 0) < T.PHONE_USE_MIN_KMH) return;
    this.advance(t);
    this.lastPhoneUseT = t;
    this.record({
      id: this.newId(),
      type: 'phone_use',
      t: t - awayMs,
      durationMs: Math.round(awayMs),
      severity: Math.min(1, awayMs / 10_000),
      peakValue: Math.round(awayMs / 100) / 10,
      final: true,
    });
    this.tick(true);
  }

  handleGeo(g: GeoSample) {
    this.advance(g.t);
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
    if (this.lastGeoT != null && (g.speedKmh ?? 0) > T.PARKED_SPEED_KMH) {
      this.drivingMs += g.t - this.lastGeoT;
      this.learn.drivingMinByHour[this.deps.wallClock(g.t).getHours()] += (g.t - this.lastGeoT) / 60_000;
    }
    this.lastGeoT = g.t;
    if (hasPos) this.limit = this.deps.speedLimit?.(g.lat, g.lon) ?? this.limit;
    const sp = stepSpeeding(this.speeding, g.t, g.speedKmh, this.limit?.limitKmh ?? null, this.newId);
    this.driving.add(g.t, sp.points);
    for (const e of sp.events) this.record(e);
    this.tick(true);
  }

  /** Driver pressed I'M OK. */
  imOk(t = this.t) {
    this.advance(t);
    this.speedingCueT = t;
    const actions = this.ladder.imOk(t);
    this.applyActions(actions);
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

  private override(): OverrideKind | null {
    const sp = this.speedKmh ?? 0;
    if (this.face.closure?.emitted && sp > T.OVERRIDE_MICROSLEEP_MIN_KMH) return 'microsleep';
    if (distractionMs(this.face, this.t) >= T.OVERRIDE_LOOK_AWAY_MS && sp > T.OVERRIDE_LOOK_AWAY_MIN_KMH) {
      return 'look_away';
    }
    return null;
  }

  private computeState(t: number): RiskState {
    const c = countsInWindow(this.face, t);
    const F = fatigueScore({
      perclos: perclos(this.face),
      longBlinks5min: c.longBlinks,
      yawns5min: c.yawns,
      nods5min: c.nods,
      distractionMs: distractionMs(this.face, t),
      lastMicrosleepT: this.lastMicrosleepT,
      t,
      weaves5min: (this.weaveTimes = this.weaveTimes.filter((x) => t - x <= T.EPISODE_COUNT_WINDOW_MS))
        .length,
      lastPhoneUseT: this.lastPhoneUseT,
    });
    const D = this.driving.value(t);
    const R = riskScore(F, D, {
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
    if (this.pendingNoFaceMs != null && this.ladder.level < 4 && !cueSaidIt)
      actions.push({ kind: 'face_missing', ms: Math.round(this.pendingNoFaceMs) });
    this.pendingNoFaceMs = null;
    actions.push(...this.stepSlowLayer(t));
    this.riskSum += st.risk;
    this.riskSamples += 1;
    this.maxRisk = Math.max(this.maxRisk, st.risk);
    this.state = { ...st, level: this.ladder.level };
    this.applyActions(actions);
    this.lastAgree = agree;
    this.recordEval(t, st);
  }

  // ------------------------------------------------------------------ slow layer

  /**
   * Tiredness trend and break planning (once a second), plus what this trip teaches the driver
   * profile. Reminders are chime + voice only, and wait while an alarm (L2+) is sounding.
   */
  private stepSlowLayer(t: number): LadderAction[] {
    const covered = perclosCoverageMs(this.face) >= T.PERCLOS_MIN_COVERAGE_MS;
    const pc = covered ? perclos(this.face) : null;
    const moving = (this.speedKmh ?? 0) > T.PARKED_SPEED_KMH;
    const L = this.learn;
    if (pc != null && moving && this.drivingMs <= T.PROFILE_EARLY_MS && t - L.lastEarlyT >= 1000) {
      L.lastEarlyT = t;
      L.earlySum += pc;
      L.earlyN += 1;
    }
    const acts = this.trend.step({
      t,
      speedKmh: this.speedKmh,
      perclos: pc,
      localHour: this.deps.wallClock(t).getHours(),
    });
    const out: LadderAction[] = [];
    for (const a of acts) {
      if (a.kind === 'break') {
        if (this.ladder.level >= 2) continue;
        this.record(
          {
            id: this.newId(),
            type: 'break_reminder',
            t,
            durationMs: 0,
            severity: a.level === 'now' ? 0.6 : 0.3,
            peakValue: this.trend.view.value,
            final: true,
          },
          this.ladder.level,
        );
      }
      out.push(a);
    }
    return out;
  }

  /** Everything this trip teaches the driver profile (call after finish()). */
  tripLearning(summary: TripSummary, calibration: CalibrationProfile | null): TripLearning {
    const L = this.learn;
    const earlyOk = !L.earlyFatigue && L.earlyN * 1000 >= T.PROFILE_EARLY_MIN_MS;
    const speedingMs = this.allEvents()
      .filter((e) => e.type === 'speeding')
      .reduce((a, e) => a + e.durationMs, 0);
    return {
      drivingMs: this.drivingMs,
      calibration,
      earlyPerclos: earlyOk ? L.earlySum / L.earlyN : null,
      firstFatigueMin: L.firstFatigueMin,
      drivingMinByHour: L.drivingMinByHour.map((m) => Math.round(m * 10) / 10),
      fatigueByHour: L.fatigueByHour,
      counts: summary.counts,
      speedingMin: speedingMs / 60_000,
      safetyScore: summary.safetyScore,
    };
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

  private record(e: DetectorEvent, level: AlertLevel = this.ladder.level, source?: EventSource) {
    const prev = this.events.get(e.id);
    if (!ALERT_TYPES.has(e.type)) this.noteEvidence(e, !prev);
    if (!prev && FATIGUE_SIGN_SET.has(e.type)) this.noteFatigueSign(e);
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
      ...(prev?.source || source ? { source: prev?.source ?? source } : {}),
    };
    this.events.set(e.id, ev);
    if (!ALERT_TYPES.has(e.type) && !prev) this.recent.push({ t: this.t, type: e.type });
    this.deps.onEvent?.(ev);
  }

  /** A new fatigue sign: feeds the tiredness trend and what the profile learns from this trip. */
  private noteFatigueSign(e: DetectorEvent) {
    this.trend.noteEvent(this.t, e.type);
    const L = this.learn;
    L.fatigueByHour[this.deps.wallClock(this.t).getHours()] += 1;
    L.firstFatigueMin ??= Math.round((this.drivingMs / 60_000) * 10) / 10;
    if (this.drivingMs <= T.PROFILE_EARLY_MS) L.earlyFatigue = true;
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
      countdownEndsAt: this.ladder.countdownEndsAt,
      sosSent: this.ladder.sosSent,
      face: this.lastFace,
      vehicle: this.motion.last,
      forwardLearned: this.axis.forwardLearned,
      distanceKm: this.distanceM / 1000,
      position: { lat: this.lat, lon: this.lon },
      noFaceMs: this.noFaceMs(),
      tiredness: this.trend.view,
      drivingModel: { ...this.modelStats },
    };
  }

  allEvents(): RiskEvent[] {
    return [...this.events.values()];
  }

  /** Ends the trip: flushes held-back events and returns the summary. */
  finish(): TripSummary {
    for (const e of flushMotion(this.motion)) {
      this.record(e, this.ladder.level, 'rule');
      this.checkRash(e.t + e.durationMs, e.type);
    }
    const startT = this.startT ?? this.t;
    const summary = buildSummary(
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
    return {
      ...summary,
      tirednessMax: Math.round(this.trend.max),
      modelOnlyEvents: this.modelStats.modelOnly,
    };
  }
}
