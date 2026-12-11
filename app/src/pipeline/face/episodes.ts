/**
 * Driver-state episode detector (Module 1, docs/SCORING_AND_ALERTS.md §3).
 * Turns per-frame FaceFeatures into long blinks, microsleeps, yawns, nods, look-aways and
 * face-lost episodes, and keeps PERCLOS over the last 60 s.
 *
 * Pure detector: state is passed in explicitly and mutated only through stepFace(). No DOM,
 * audio, network or wall-clock access. Must never decide alert levels (that is the ladder's job).
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { CalibrationProfile, DetectorEvent, FaceFeatures } from '../../types';
import {
  createTdEyeState,
  stepTdEye,
  tdEyeDiagnostics,
  tdEyeGap,
  type TdEyeDiagnostics,
  type TdEyeState,
} from './tdEye';

export interface FaceContext {
  speedKmh: number | null;
  profile: Pick<
    CalibrationProfile,
    | 'earClosedThreshold'
    | 'marClosed'
    | 'neutralYawDeg'
    | 'neutralPitchDeg'
    | 'neutralRollDeg'
    | 'eyeModelThreshold'
    | 'trueDepth'
  >;
  newId?: () => string;
}

interface Episode {
  id: string;
  start: number;
  peak: number;
  emitted: boolean;
}

export interface FaceState {
  /** Ring of (t, closed) for frames with a face, for PERCLOS. */
  perclosT: number[];
  perclosClosed: boolean[];
  perclosHead: number;
  closedCount: number;
  closure: Episode | null;
  yawn: Episode | null;
  nod: Episode | null;
  lookAway: Episode | null;
  faceLost: Episode | null;
  longBlinkTimes: number[];
  /** Every closure that ended (any length, blinks included): end time and duration, last 5 min. */
  closureEnds: number[];
  closureMs: number[];
  /** Yawn episodes that ended: end time and duration, last 5 min. */
  yawnEnds: number[];
  yawnMs: number[];
  yawnTimes: number[];
  nodTimes: number[];
  microsleepTimes: number[];
  lastT: number;
  /** Last frame with a face, last closed-eye frame and last sideways-tilt frame (head drop). */
  lastFaceT: number;
  lastClosedT: number;
  lastTiltT: number;
  /** First open-eye frame during a closure (the closure ends after CLOSURE_REOPEN_MS open). */
  openSince: number | null;
  /** TrueDepth eye decision (simple and adaptive logics, see tdEye.ts). */
  tdEye: TdEyeState;
  /**
   * The most recent finished eye closure of any length (read-only for observers such as the
   * personal baseline; it has no effect on detection).
   */
  lastClosureEnded: { id: string; start: number; end: number } | null;
}

export function createFaceState(): FaceState {
  return {
    perclosT: [],
    perclosClosed: [],
    perclosHead: 0,
    closedCount: 0,
    closure: null,
    yawn: null,
    nod: null,
    lookAway: null,
    faceLost: null,
    longBlinkTimes: [],
    closureEnds: [],
    closureMs: [],
    yawnEnds: [],
    yawnMs: [],
    yawnTimes: [],
    nodTimes: [],
    microsleepTimes: [],
    lastT: 0,
    lastFaceT: -Infinity,
    lastClosedT: -Infinity,
    lastTiltT: -Infinity,
    openSince: null,
    tdEye: createTdEyeState(),
    lastClosureEnded: null,
  };
}

/**
 * Eye closure: the EAR rule decides; the eye-state model (when calibrated for this driver) is a
 * second opinion that can only veto a borderline closure such as a squint, a smile or a glance
 * at the dashboard. A clear closure (EAR far below the threshold) stands whatever the model
 * says, so a model miss can never hide a microsleep. The model only votes when the head is
 * near-frontal (`modelUsable`), because it was trained on upright eyes.
 */
export function isEyeClosed(
  f: FaceFeatures,
  threshold: number,
  modelThreshold: number | null = null,
  modelUsable = true,
): boolean {
  const ruleClosed = f.ear < threshold;
  if (!ruleClosed || f.pEyesClosed == null || modelThreshold == null || !modelUsable) return ruleClosed;
  if (f.ear < T.EYE_MODEL_CLEAR_CLOSURE_RATIO * threshold) return true;
  return f.pEyesClosed >= modelThreshold;
}

/**
 * TrueDepth frames (ARKit coefficients) use the driver's TrueDepth cut-offs; camera frames use
 * the EAR rule + optional eye model above. A TrueDepth frame without TrueDepth calibration is
 * never called closed: there is no valid cut-off to compare it with.
 */
function eyesClosedFor(
  s: FaceState,
  f: FaceFeatures,
  profile: FaceContext['profile'],
  frontal: boolean,
): boolean {
  if (f.source === 'truedepth') {
    const td = profile.trueDepth;
    if (td == null || f.eyeClosure == null) return false;
    // Per-eye values when the frame has them (replays of older logs carry only the mean).
    return stepTdEye(
      s.tdEye,
      f.t,
      f.eyeClosureL ?? f.eyeClosure,
      f.eyeClosureR ?? f.eyeClosure,
      td,
      f.eyeLookDown ?? null,
    );
  }
  return isEyeClosed(f, profile.earClosedThreshold, profile.eyeModelThreshold ?? null, frontal);
}

function yawningFor(f: FaceFeatures, profile: FaceContext['profile']): boolean {
  if (f.source === 'truedepth') {
    const cut = profile.trueDepth?.yawnJawThreshold;
    return cut != null && f.jawOpen != null && f.jawOpen >= cut;
  }
  return f.mar > profile.marClosed + T.YAWN_MAR_DELTA || (f.pYawn != null && f.pYawn > T.YAWN_P_MODEL);
}

function pushPerclos(s: FaceState, t: number, closed: boolean) {
  s.perclosT.push(t);
  s.perclosClosed.push(closed);
  if (closed) s.closedCount += 1;
  while (s.perclosHead < s.perclosT.length && s.perclosT[s.perclosHead] < t - T.PERCLOS_WINDOW_MS) {
    if (s.perclosClosed[s.perclosHead]) s.closedCount -= 1;
    s.perclosHead += 1;
  }
  // Compact occasionally so the arrays do not grow for the whole trip.
  if (s.perclosHead > 2000) {
    s.perclosT = s.perclosT.slice(s.perclosHead);
    s.perclosClosed = s.perclosClosed.slice(s.perclosHead);
    s.perclosHead = 0;
  }
}

/** Milliseconds of face history currently inside the PERCLOS window. */
export function perclosCoverageMs(s: FaceState): number {
  const n = s.perclosT.length - s.perclosHead;
  return n > 1 ? s.perclosT[s.perclosT.length - 1] - s.perclosT[s.perclosHead] : 0;
}

/** Fraction (0–1) of face frames with eyes closed over the last 60 s. */
export function perclos(s: FaceState): number {
  const n = s.perclosT.length - s.perclosHead;
  return n > 0 ? s.closedCount / n : 0;
}

function prune(times: number[], t: number, windowMs = T.EPISODE_COUNT_WINDOW_MS) {
  while (times.length && times[0] < t - windowMs) times.shift();
}

export function countsInWindow(s: FaceState, t: number) {
  prune(s.longBlinkTimes, t);
  prune(s.yawnTimes, t);
  prune(s.nodTimes, t);
  return { longBlinks: s.longBlinkTimes.length, yawns: s.yawnTimes.length, nods: s.nodTimes.length };
}

/** Duration (ms) of the current look-away or face-lost episode while moving, else 0. */
export function distractionMs(s: FaceState, t: number): number {
  const a = s.lookAway ? t - s.lookAway.start : 0;
  const b = s.faceLost ? t - s.faceLost.start : 0;
  return Math.max(a, b);
}

const ev = (
  e: Episode,
  type: DetectorEvent['type'],
  t: number,
  severity: number,
  final: boolean,
): DetectorEvent => ({
  id: e.id,
  type,
  t: e.start,
  durationMs: Math.round(t - e.start),
  severity: Math.min(1, Math.max(0, severity)),
  peakValue: e.peak,
  final,
});

export function stepFace(s: FaceState, f: FaceFeatures, ctx: FaceContext): DetectorEvent[] {
  const out: DetectorEvent[] = [];
  const t = f.t;
  const newId = ctx.newId ?? uuid;
  const moving = ctx.speedKmh != null && ctx.speedKmh > T.DISTRACTION_MIN_SPEED_KMH;
  s.lastT = t;

  // ---- Face lost (only counts while moving) ----
  if (!f.faceFound) {
    tdEyeGap(s.tdEye);
    if (moving) {
      if (!s.faceLost) s.faceLost = { id: newId(), start: t, peak: 0, emitted: false };
      const d = t - s.faceLost.start;
      s.faceLost.peak = d;
      if (d >= T.FACE_LOST_HOLD_MS) {
        s.faceLost.emitted = true;
        out.push(ev(s.faceLost, 'face_lost', t, d / T.OVERRIDE_LOOK_AWAY_MS / 2, false));
      }
    } else if (s.faceLost) {
      out.push(...closeEpisode(s.faceLost, 'face_lost', t));
      s.faceLost = null;
    }
    // Head drop: the face vanished right after closed eyes or a big sideways / forward head
    // drop, which is how a driver nodding off often leaves the camera's view. Treat the eyes as
    // still closed, so the microsleep fires at 2 s. Otherwise eye state is unknown: end it.
    const eyesWereClosed =
      s.closure != null &&
      s.lastFaceT - s.lastClosedT <= T.HEAD_DROP_RECENT_MS &&
      s.lastClosedT - s.closure.start >= T.HEAD_DROP_MIN_CLOSED_MS;
    const headDrop = eyesWereClosed || s.lastFaceT - s.lastTiltT <= T.HEAD_DROP_RECENT_MS;
    if (headDrop) {
      s.openSince = null;
      out.push(...continueClosure(s, t, newId));
    } else if (s.closure) {
      out.push(...endClosure(s, s.openSince ?? t));
      s.openSince = null;
    }
    s.yawn = null;
    s.nod = null;
    return out;
  }
  if (s.faceLost) {
    out.push(...closeEpisode(s.faceLost, 'face_lost', t));
    s.faceLost = null;
  }

  // ---- Head pose relative to neutral ----
  const yawRel = f.yawDeg - ctx.profile.neutralYawDeg;
  const pitchRel = f.pitchDeg - ctx.profile.neutralPitchDeg;
  const rollRel = f.rollDeg - (ctx.profile.neutralRollDeg ?? 0);

  // ---- Eye closure: long blink / microsleep + PERCLOS ----
  const frontal =
    Math.abs(rollRel) <= T.EYE_MODEL_MAX_ROLL_DEG &&
    Math.abs(yawRel) <= T.EYE_MODEL_MAX_YAW_DEG &&
    Math.abs(pitchRel) <= T.EYE_MODEL_MAX_PITCH_DEG;
  const closed = eyesClosedFor(s, f, ctx.profile, frontal);
  s.lastFaceT = t;
  if (closed) s.lastClosedT = t;
  if (Math.abs(rollRel) >= T.HEAD_DROP_ROLL_DEG || pitchRel <= -T.HEAD_DROP_PITCH_DEG) s.lastTiltT = t;
  pushPerclos(s, t, closed);
  if (closed) {
    s.openSince = null;
    out.push(...continueClosure(s, t, newId));
  } else if (s.closure) {
    // A closure ends once the eyes have looked open for CLOSURE_REOPEN_MS (its end is the
    // first open frame), so a flickering landmark cannot split one microsleep into blinks.
    s.openSince ??= t;
    if (t - s.openSince >= T.CLOSURE_REOPEN_MS) {
      out.push(...endClosure(s, s.openSince));
      s.openSince = null;
    }
  }

  // ---- Yawn ----
  const yawning = yawningFor(f, ctx.profile);
  // Peak is in the source's own units: MAR for the camera, jawOpen (0–1) for TrueDepth.
  const mouth = f.source === 'truedepth' ? (f.jawOpen ?? 0) : f.mar;
  if (yawning) {
    if (!s.yawn) s.yawn = { id: newId(), start: t, peak: mouth, emitted: false };
    s.yawn.peak = Math.max(s.yawn.peak, mouth);
    if (!s.yawn.emitted && t - s.yawn.start >= T.YAWN_HOLD_MS) {
      s.yawn.emitted = true;
      s.yawnTimes.push(t);
      out.push(ev(s.yawn, 'yawn', t, 0.5, false));
    }
  } else if (s.yawn) {
    if (s.yawn.emitted) {
      out.push(ev(s.yawn, 'yawn', t, 0.5, true));
      s.yawnEnds.push(t);
      s.yawnMs.push(t - s.yawn.start);
    }
    s.yawn = null;
  }

  // Head nod: pitch drops > 15° below neutral and recovers within 2 s.
  if (pitchRel < -T.HEAD_NOD_PITCH_DEG) {
    if (!s.nod) s.nod = { id: newId(), start: t, peak: pitchRel, emitted: false };
    s.nod.peak = Math.min(s.nod.peak, pitchRel);
  } else if (s.nod && pitchRel > -T.HEAD_NOD_PITCH_DEG / 2) {
    const d = t - s.nod.start;
    if (d <= T.HEAD_NOD_RECOVER_MS) {
      s.nodTimes.push(t);
      out.push(ev(s.nod, 'head_nod', t, Math.abs(s.nod.peak) / 45, true));
    }
    s.nod = null;
  }

  // Look away / looking down at a phone (only while moving).
  const away = Math.abs(yawRel) > T.LOOK_AWAY_YAW_DEG || pitchRel < -T.LOOK_DOWN_PITCH_DEG;
  if (away && moving) {
    if (!s.lookAway) s.lookAway = { id: newId(), start: t, peak: 0, emitted: false };
    s.lookAway.peak = Math.max(s.lookAway.peak, Math.abs(yawRel), -pitchRel);
    const d = t - s.lookAway.start;
    if (d >= T.LOOK_AWAY_HOLD_MS) {
      s.lookAway.emitted = true;
      out.push(ev(s.lookAway, 'look_away', t, d / (2 * T.OVERRIDE_LOOK_AWAY_MS), false));
    }
  } else if (s.lookAway) {
    out.push(...closeEpisode(s.lookAway, 'look_away', t));
    s.lookAway = null;
  }

  return out;
}

function closeEpisode(e: Episode, type: DetectorEvent['type'], t: number): DetectorEvent[] {
  if (!e.emitted) return [];
  return [ev(e, type, t, (t - e.start) / (2 * T.OVERRIDE_LOOK_AWAY_MS), true)];
}

/** Eyes (still) closed at `t`: start or extend the closure; emit the microsleep from 2 s. */
function continueClosure(s: FaceState, t: number, newId: () => string): DetectorEvent[] {
  if (!s.closure) s.closure = { id: newId(), start: t, peak: 0, emitted: false };
  const d = t - s.closure.start;
  s.closure.peak = d;
  if (d < T.MICROSLEEP_MS) return [];
  if (!s.closure.emitted) s.microsleepTimes.push(s.closure.start);
  s.closure.emitted = true;
  // Emit immediately at 2 s so the alarm is not delayed until the eyes reopen.
  return [ev(s.closure, 'microsleep', t, d / (2 * T.MICROSLEEP_MS), false)];
}

function endClosure(s: FaceState, t: number): DetectorEvent[] {
  const c = s.closure!;
  s.closure = null;
  s.lastClosureEnded = { id: c.id, start: c.start, end: t };
  const d = t - c.start;
  s.closureEnds.push(t);
  s.closureMs.push(d);
  if (d >= T.MICROSLEEP_MS) return [ev(c, 'microsleep', t, d / (2 * T.MICROSLEEP_MS), true)];
  if (d >= T.LONG_BLINK_MS) {
    s.longBlinkTimes.push(t);
    return [ev(c, 'long_blink', t, d / T.MICROSLEEP_MS, true)];
  }
  return [];
}

// ---------------------------------------------------------------- temporal metrics (read-only)

/** Drops entries of the paired (time, value) arrays older than the window. */
function prunePairs(times: number[], values: number[], t: number, windowMs: number) {
  while (times.length && times[0] < t - windowMs) {
    times.shift();
    values.shift();
  }
}

/**
 * Temporal fatigue measurements over recent history, for the debug panel, the night-test log
 * and trip review. Read-only: the fusion score keeps using only PERCLOS, long blinks, yawns and
 * nods (docs/SCORING_AND_ALERTS.md §4); blink rate is reported, not scored, because the repo has
 * no validated blink-rate threshold. Window lengths reuse PERCLOS_WINDOW_MS (60 s) and
 * EPISODE_COUNT_WINDOW_MS (5 min). A value is null until its window has enough face history.
 */
export interface FaceTemporalMetrics {
  /** Fraction (0–1) of face frames with eyes closed over the last 60 s. */
  perclos: number | null;
  /** Closures that ended in the last 60 s, per minute (normal blinks included). */
  blinksPerMin: number | null;
  /** Mean duration of the closures that ended in the last 60 s, ms. */
  meanClosureMs: number | null;
  /** Longest closure that ended in the last 5 min, ms. */
  longestClosureMs: number | null;
  /** Duration of the closure in progress right now (0 when eyes are open), ms. */
  currentClosureMs: number;
  /** Yawns (≥ YAWN_HOLD_MS) that ended in the last 5 min. */
  yawns: number;
  /** Mean duration of those yawns, ms. */
  meanYawnMs: number | null;
  /** Duration of the yawn in progress right now (0 when not yawning), ms. */
  currentYawnMs: number;
  /** Head nods in the last 5 min, per minute. */
  nodsPerMin: number;
  /** TrueDepth only (null on camera trips): live state of the eye decision (tdEye.ts). */
  td: TdEyeDiagnostics | null;
}

export function temporalMetrics(s: FaceState, t: number): FaceTemporalMetrics {
  prunePairs(s.closureEnds, s.closureMs, t, T.EPISODE_COUNT_WINDOW_MS);
  prunePairs(s.yawnEnds, s.yawnMs, t, T.EPISODE_COUNT_WINDOW_MS);
  const covered = perclosCoverageMs(s) >= T.PERCLOS_MIN_COVERAGE_MS;
  const recent: number[] = [];
  for (let i = 0; i < s.closureEnds.length; i++) {
    if (s.closureEnds[i] >= t - T.PERCLOS_WINDOW_MS) recent.push(s.closureMs[i]);
  }
  const coverMin = Math.min(perclosCoverageMs(s), T.PERCLOS_WINDOW_MS) / 60_000;
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const { nods } = countsInWindow(s, t);
  return {
    perclos: covered ? perclos(s) : null,
    blinksPerMin: covered ? recent.length / coverMin : null,
    meanClosureMs: covered ? mean(recent) : null,
    longestClosureMs: s.closureMs.length ? Math.max(...s.closureMs) : null,
    currentClosureMs: s.closure ? Math.max(0, t - s.closure.start) : 0,
    yawns: s.yawnMs.length,
    meanYawnMs: mean(s.yawnMs),
    currentYawnMs: s.yawn ? Math.max(0, t - s.yawn.start) : 0,
    nodsPerMin: nods / (T.EPISODE_COUNT_WINDOW_MS / 60_000),
    td: tdEyeDiagnostics(s.tdEye, t),
  };
}
