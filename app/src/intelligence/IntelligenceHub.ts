/**
 * IntelligenceHub: plugs the four advanced capabilities into the existing Engine without
 * creating a second detector, score, ladder or alert state machine (spec §2, §8.3).
 *
 * Runtime contract (spec §2.3): the Engine calls the hub AFTER its detectors have run. Every
 * hub call is synchronous, cheap and wrapped: if a capability throws, it is switched off for
 * the rest of the trip (counted in `errors`) and the Engine carries on with its existing
 * behaviour. The hub never changes a detector, a safety override or the ladder level:
 * - personal baseline: observes only; compared at trip end; never feeds the score or ladder.
 * - fatigue trend: may request ONE non-critical L1-style rest prompt (never L2/L3/L4).
 * - context: reproduces the existing night / long-trip factors exactly, once, with reasons.
 * - adaptive alerts live in the Alert Manager (delivery only).
 */
import { intelligenceConfig, type SajagFeatureFlags } from '../config/intelligence';
import { trendShortWindowMs } from '../config/learning';
import * as T from '../config/thresholds';
import { buildContext, ContinuityTracker, type ContextInputs } from '../context/contextProvider';
import { evaluateContext, type ContextResult } from '../context/contextEngine';
import { FatigueTrendEngine, type TrendTransition } from '../fatigue/trendEngine';
import { computeStatus, deviations, liveZ, type TripLearning } from '../personalization/baselineEngine';
import { tripGate } from '../personalization/eligibility';
import { trimmedMean } from '../personalization/robustStats';
import { TripCollector } from '../personalization/tripCollector';
import type { FaceState } from '../pipeline/face/episodes';
import type {
  CalibrationProfile,
  DetectorEvent,
  DrivingContext,
  FaceFeatures,
  FatigueTrendState,
  GeoSample,
  PersonalBaselineProfile,
  PersonalDeviation,
  Vec3,
} from '../types';
import type { TripIntelligence } from './tripIntelligence';

const TR = intelligenceConfig.fatigueTrend;

export interface IntelligenceDeps {
  flags: SajagFeatureFlags;
  /** The confirmed driver's baseline (null = none / not opted in). */
  baseline: PersonalBaselineProfile | null;
  /** The driver profile for this trip was explicitly selected or is the only one. */
  driverConfirmed: boolean;
}

export interface IntelligenceSnapshot {
  flags: SajagFeatureFlags;
  baseline: { status: string; eligibleTrips: number; tripSamples: number; remount: boolean } | null;
  trend: FatigueTrendState | null;
  context: { ctx: DrivingContext; result: ContextResult } | null;
  errors: Record<string, number>;
}

/** A driver's part of a shared trip shorter than this is not learned (too little driving). */
export const MIN_SEGMENT_MS = 2 * 60_000;

export class IntelligenceHub {
  readonly flags: SajagFeatureFlags;
  readonly errors: Record<string, number> = {};
  private collector: TripCollector | null = null;
  private trend: FatigueTrendEngine | null = null;
  private continuity = new ContinuityTracker();
  private lastTrendT: number | null = null;
  private frames = { withFace: 0, total: 0 };
  private speed: ContextInputs['speed'] = null;
  private limit: ContextInputs['limit'] = null;
  private luma: ContextInputs['luma'] = null;
  private context: { t: number; ctx: DrivingContext; result: ContextResult } | null = null;
  private contextSeen = {
    night: false,
    longTrip: false,
    explanations: new Set<string>(),
    lighting: new Set<string>(),
  };
  private prompts = 0;
  private startT: number | null = null;
  /** Driving time and trip time when the current driver took over (0 / trip start). */
  private segmentStartMs = 0;
  private segmentStartT: number | null = null;

  constructor(
    private deps: IntelligenceDeps,
    private calibration: CalibrationProfile,
    private readonly replay: boolean,
    private readonly wallClock: (t: number) => Date,
  ) {
    this.flags = { ...deps.flags };
    if (this.flags.personalizedBaseline && deps.baseline) this.collector = new TripCollector(calibration);
    if (this.flags.fatigueTrendPrediction) this.trend = new FatigueTrendEngine();
  }

  /**
   * The driver was corrected during the trip ("Not me"): compare with, and learn into, another
   * profile, or (null) none at all.
   */
  setBaseline(baseline: PersonalBaselineProfile | null) {
    this.deps = { ...this.deps, baseline, driverConfirmed: baseline != null };
    if (this.flags.personalizedBaseline && baseline && !this.collector && !this.replay)
      this.collector = new TripCollector(this.calibration);
  }

  /**
   * Another person took over during the trip (background face check). Ends the outgoing driver's
   * part of the trip and returns what may be learned from it (null: nothing, or under
   * MIN_SEGMENT_MS at the wheel), then starts collecting for the new driver from zero. The fatigue
   * trend also restarts: the new driver's tiredness is their own.
   */
  switchDriver(
    baseline: PersonalBaselineProfile | null,
    drivingMs: number,
    endT: number,
    tripStartT: number,
  ): TripLearning | null {
    const segT = endT - (this.segmentStartT ?? tripStartT);
    const segMs = drivingMs - this.segmentStartMs;
    const out = segT >= MIN_SEGMENT_MS ? (this.learn(segMs, this.wallClock(endT))?.l ?? null) : null;
    this.deps = { ...this.deps, baseline, driverConfirmed: baseline != null };
    this.collector =
      this.flags.personalizedBaseline && baseline && !this.replay
        ? new TripCollector(this.calibration)
        : null;
    this.segmentStartMs = drivingMs;
    this.segmentStartT = endT;
    if (this.flags.fatigueTrendPrediction) {
      this.trend = new FatigueTrendEngine();
      this.lastTrendT = null;
    }
    return this.replay ? null : out;
  }

  /**
   * The calibration in use changed. For a new driver (other pose and eyes) the samples collected
   * so far for them start again with their own calibration.
   */
  setCalibration(c: CalibrationProfile, newDriver: boolean) {
    this.calibration = c;
    if (newDriver && this.collector) this.collector = new TripCollector(c);
  }

  /** Runs f; on error switches the capability off for this trip and returns the fallback. */
  private guard<R>(feature: keyof SajagFeatureFlags, f: () => R, fallback: R): R {
    if (!this.flags[feature]) return fallback;
    try {
      return f();
    } catch {
      this.errors[feature] = (this.errors[feature] ?? 0) + 1;
      this.flags[feature] = false;
      if (feature === 'personalizedBaseline') this.collector = null;
      if (feature === 'fatigueTrendPrediction') this.trend = null;
      return fallback;
    }
  }

  get contextEnabled() {
    return this.flags.contextAwareRisk;
  }

  // ---------------------------------------------------------------- inputs (after detectors)

  onFace(f: FaceFeatures, face: Readonly<FaceState>) {
    this.startT ??= f.t;
    this.frames.total += 1;
    if (f.faceFound) this.frames.withFace += 1;
    this.guard(
      'personalizedBaseline',
      () =>
        this.collector?.onFace(
          f,
          {
            inClosure: face.closure != null,
            inYawn: face.yawn != null,
            inNod: face.nod != null,
            inLookAway: face.lookAway != null,
            inFaceLost: face.faceLost != null,
          },
          face.lastClosureEnded,
        ),
      undefined,
    );
    // Normal blinks feed the trend's blink-length feature (same gate as the baseline).
    this.guard(
      'fatigueTrendPrediction',
      () => {
        const c = face.lastClosureEnded;
        if (c && c.id !== this.lastBlinkId) {
          this.lastBlinkId = c.id;
          const ms = c.end - c.start;
          if (ms >= intelligenceConfig.personalization.minBlinkMs && ms < T.LONG_BLINK_MS)
            this.trend?.windows.addBlink(c.end, ms);
        }
      },
      undefined,
    );
  }
  private lastBlinkId: string | null = null;

  /** New face events feed the trend's rate features (long blinks are new when they end). */
  onDetectorEvent(e: DetectorEvent, isNew: boolean) {
    if (!isNew) return;
    this.guard(
      'fatigueTrendPrediction',
      () => {
        if (e.type === 'yawn' || e.type === 'head_nod') this.trend?.windows.addEvent(e.t, e.type);
        if (e.type === 'long_blink') this.trend?.windows.addEvent(e.t + e.durationMs, 'long_blink');
      },
      undefined,
    );
  }

  onMotion(
    t: number,
    accG: Vec3,
    v: { fwdG: number; latG: number; upG: number },
    speedKmh: number | null,
    forwardLearned: boolean,
  ) {
    this.guard(
      'personalizedBaseline',
      () => {
        this.collector?.onGravity(t, accG);
        this.collector?.onVehicle(t, v, speedKmh, forwardLearned);
      },
      undefined,
    );
  }

  /** Every GPS fix (the context marks inaccurate ones unknown itself). */
  onGeo(g: GeoSample) {
    this.speed = { kmh: g.speedKmh, accuracyM: g.accuracyM, t: g.t };
    if (g.accuracyM <= T.GPS_MAX_ACCURACY_M) this.continuity.onGeo(g.t, g.speedKmh);
  }

  onLimit(t: number, l: { limitKmh: number; advisory: boolean; roadClass?: string | null } | null) {
    if (l) this.limit = { limitKmh: l.limitKmh, advisory: l.advisory, roadClass: l.roadClass ?? null, t };
  }

  onLuma(t: number, value: number) {
    this.luma = { value, t };
  }

  // ---------------------------------------------------------------- context (risk multiplier)

  /**
   * The combined context multiplier for the fusion formula, or null to use the existing
   * formula (context off, or it failed). Re-evaluated at most once a second.
   */
  riskMultiplier(t: number): number | null {
    return this.guard(
      'contextAwareRisk',
      () => {
        if (!this.context || t - this.context.t >= 1000) {
          const ctx = buildContext({
            t,
            wall: this.wallClock(t),
            tripStartT: this.startT,
            continuousDrivingMs: this.continuity.ms,
            speed: this.speed,
            limit: this.limit,
            luma: this.luma,
          });
          const result = evaluateContext(ctx);
          this.context = { t, ctx, result };
          for (const a of result.adjustments) {
            if (a.factor === 'night_time' && a.applied) this.contextSeen.night = true;
            if (a.factor === 'long_trip' && a.applied) this.contextSeen.longTrip = true;
          }
          for (const e of result.explanations) this.contextSeen.explanations.add(e);
          if (ctx.lighting.valid && ctx.lighting.value) this.contextSeen.lighting.add(ctx.lighting.value);
        }
        return this.context.result.combinedMultiplier;
      },
      null,
    );
  }

  // ---------------------------------------------------------------- trend

  /** Called on every fusion tick; updates the trend every 5 s. Returns a status change, if any. */
  trendTick(t: number, fatigue: number, perclos: number | null): TrendTransition | null {
    return this.guard(
      'fatigueTrendPrediction',
      () => {
        if (!this.trend) return null;
        if (this.lastTrendT != null && t - this.lastTrendT < TR.updateIntervalMs) return null;
        const span = this.lastTrendT == null ? 0 : t - this.lastTrendT;
        this.lastTrendT = t;
        const faceFrac = this.frames.total ? this.frames.withFace / this.frames.total : 0;
        this.frames = { withFace: 0, total: 0 };
        if (span > 0) this.trend.windows.addTick({ t, spanMs: span, faceFrac, perclos, fatigue });
        else this.trend.windows.startT ??= t;
        const now = this.wallClock(t);
        const blinkZ = this.liveBlinkZ(t, now);
        const tr = this.trend.update(t, blinkZ);
        if (tr?.prompt) this.prompts += 1;
        return tr;
      },
      null,
    );
  }

  /** Optional personal evidence: recent median blink length vs this driver's active baseline. */
  private liveBlinkZ(t: number, now: Date): number | null {
    if (!this.flags.personalizedBaseline || !this.trend) return null;
    const recent = this.trend.windows.blinks.filter((b) => b.t > t - trendShortWindowMs()).map((b) => b.ms);
    if (recent.length < 10) return null;
    return liveZ(this.deps.baseline, 'blink_duration_ms', trimmedMean(recent), recent.length, now);
  }

  // ---------------------------------------------------------------- outputs

  snapshot(): IntelligenceSnapshot {
    const b = this.deps.baseline;
    const tripSamples = this.collector
      ? Object.values(this.collector.samples).reduce((a, v) => a + (v?.length ?? 0), 0)
      : 0;
    return {
      flags: this.flags,
      baseline:
        this.flags.personalizedBaseline && b
          ? {
              status: computeStatus(b, this.wallClock(this.lastT())),
              eligibleTrips: b.eligibleTripCount,
              tripSamples,
              remount: !!this.collector?.remountDetected,
            }
          : null,
      trend: this.trend?.state ?? null,
      context: this.context ? { ctx: this.context.ctx, result: this.context.result } : null,
      errors: this.errors,
    };
  }

  private lastT() {
    return this.context?.t ?? this.lastTrendT ?? this.startT ?? 0;
  }

  trendTransitions(): TrendTransition[] {
    return this.trend?.transitions ?? [];
  }

  /** The current driver's samples since they took over, compared with their profile. */
  private learn(drivingMs: number, now: Date) {
    const b = this.deps.baseline;
    if (!this.flags.personalizedBaseline || !b || !this.collector) return null;
    return this.guard(
      'personalizedBaseline',
      () => {
        const samples = this.collector!.finish(drivingMs);
        const gate = tripGate({
          optedIn: b.status !== 'disabled',
          driverConfirmed: this.deps.driverConfirmed,
          replay: this.replay,
          calibrationQuality: this.calibration.quality,
          remountDetected: this.collector!.remountDetected,
        });
        const devs: PersonalDeviation[] = deviations(b, samples, now);
        const l: TripLearning = {
          eligible: gate.ok,
          excludedReason: gate.ok ? undefined : gate.reason,
          samples,
          mountGravity: this.calibration.gravityPhone,
          now,
          blinksPerMin: this.collector!.blinksPerMin(),
        };
        return { gate, devs, l };
      },
      null,
    );
  }

  /**
   * Trip end: the trip's comparison with the baseline (against the profile as it was BEFORE
   * this trip) and what may be learned from it. The caller merges and saves the profile.
   */
  finish(
    tripId: string,
    endT: number,
    drivingMs: number,
  ): { record: TripIntelligence; learning: TripLearning | null } {
    const now = this.wallClock(endT);
    const b = this.deps.baseline;
    let baseline: TripIntelligence['baseline'] = null;
    let learning: TripLearning | null = null;
    const res = this.learn(drivingMs - this.segmentStartMs, now);
    if (res && b) {
      learning = this.replay ? null : res.l; // a replay never touches a real profile
      baseline = {
        statusBefore: computeStatus(b, now),
        statusAfter: null,
        learnedFromTrip: res.gate.ok && !this.replay,
        excludedReason: res.gate.ok ? null : res.gate.reason,
        deviations: res.devs,
        rejectedSamples: { ...this.collector?.rejected },
      };
    }
    const trend: TripIntelligence['trend'] = this.trend
      ? {
          finalStatus: this.trend.state.status,
          maxScore: this.trend.maxScore,
          transitions: this.trend.transitions,
          prompts: this.prompts,
        }
      : null;
    const context: TripIntelligence['context'] = this.flags.contextAwareRisk
      ? {
          explanations: [...this.contextSeen.explanations],
          nightApplied: this.contextSeen.night,
          longTripApplied: this.contextSeen.longTrip,
          continuityGaps: this.continuity.gaps,
          lightingSeen: [...this.contextSeen.lighting],
        }
      : null;
    return {
      record: {
        tripId,
        profileId: this.flags.personalizedBaseline ? (b?.profileId ?? null) : null,
        createdAt: now.toISOString(),
        flags: { ...this.deps.flags },
        baseline,
        trend,
        context,
        alerts: null,
        errors: { ...this.errors },
      },
      learning,
    };
  }
}
