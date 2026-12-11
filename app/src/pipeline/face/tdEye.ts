/**
 * TrueDepth eye-closure decision from ARKit eyeBlink coefficients, with signal conditioning for
 * dim light. Two logics run side by side on every tracked frame; the calibration's `logic` picks
 * which one decides (default 'adaptive'), and both results reach the debug panel and the
 * night-test log, so they can be compared on the same data.
 *
 * simple (11 Dec morning): mean of both eyes, 3-frame median, an open level that follows the light
 *   (30 s rolling median, capped), P80 cut-off with hysteresis.
 *
 * adaptive (11 Dec evening, after "still not accurate in low light"). In dim light the colour
 * camera that ARKit leans on gets noisy, and a learned estimator then drifts towards the middle:
 * open eyes read higher, closed eyes lower ("range squeeze"), and an eye in shadow gets noisier
 * than the other. So, per eye:
 *   1. The open level follows the light exactly as in 'simple'.
 *   2. The closed level follows the range squeeze: the driver's own natural blinks show the
 *      current range. If they are smaller than in calibration, the closed level is lowered in
 *      proportion; never raised above the calibrated level, never below TD_RANGE_MIN_SCALE of the
 *      calibrated span above the open level.
 *   2b. Glance guard: the upper lid follows the eye when you look down, so a dashboard glance
 *      raises eyeBlink too. While ARKit's gaze value (eyeLookDown) is well above its own 30 s
 *      median, the floor in 2 is raised to TD_RANGE_MIN_SCALE_LOOKING_DOWN. Frozen while the eyes
 *      are judged closed, so a closure already found is never cut short by a gaze reading.
 *   3. Each eye is normalised (0 = its open level, 1 = its closed level) and the two are combined
 *      with weights (blink response / noise)²: an eye that is noisy, or that stopped following
 *      the blinks (stuck), counts less. Each usable eye keeps at least TD_EYE_MIN_SHARE.
 * Then on the combined value:
 *   4. A running median whose length grows with the measured noise (up to TD_EYE_MEDIAN_MAX_MS):
 *      more smoothing in poor light, fast response in good light.
 *   5. P80 cut-off with hysteresis (closed at ≥ 0.8, open again below 0.5).
 *   6. Reliability = the noise left after smoothing, shown to the driver ("noisy: add light").
 * Natural blinks and noise only adapt later frames; they never decide the current one.
 *
 * All constants are signal-processing settings, not validated detection thresholds
 * (config/thresholds.ts). Pure: state passed in, no clock, no DOM. Never decides alerts.
 */
import * as T from '../../config/thresholds';
import { median } from '../../lib/math';
import type { TdEyeCalibration, TrueDepthCalibration } from '../../types';

export type TdEyeLogic = 'adaptive' | 'simple';
export type TdReliability = 'good' | 'fair' | 'poor';
/** Why the reading is not 'good': too much noise, or no blink seen for a while (stuck?). */
export type TdReliabilityReason = 'noise' | 'no_blinks' | null;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function pushCapped(xs: number[], x: number, n: number) {
  xs.push(x);
  if (xs.length > n) xs.shift();
}

// ------------------------------------------------------------------ simple (11 Dec morning)

export interface TdSimpleState {
  raw: number[];
  /** Filtered values with their times, for the rolling open level. */
  histT: number[];
  histV: number[];
  openLevel: number | null;
  lastBaselineT: number;
  closed: boolean;
  /** Last cut-offs used (debug panel / monitor). */
  closeCut: number | null;
  reopenCut: number | null;
  value: number | null;
}

export const createTdSimpleState = (): TdSimpleState => ({
  raw: [],
  histT: [],
  histV: [],
  openLevel: null,
  lastBaselineT: -Infinity,
  closed: false,
  closeCut: null,
  reopenCut: null,
  value: null,
});

/** The 11 Dec morning logic on the mean of both eyes (unchanged, kept as the fallback). */
export function stepTdSimple(
  s: TdSimpleState,
  t: number,
  eyeClosure: number,
  cal: TrueDepthCalibration,
): boolean {
  // 1. Spike filter.
  s.raw.push(eyeClosure);
  if (s.raw.length > T.TD_EYE_MEDIAN_FRAMES) s.raw.shift();
  const v = median(s.raw);
  s.value = v;

  // 2. Rolling open level.
  s.histT.push(t);
  s.histV.push(v);
  while (s.histT.length && s.histT[0] < t - T.TD_BASELINE_WINDOW_MS) {
    s.histT.shift();
    s.histV.shift();
  }
  const span = Math.max(1e-6, cal.blinkClosed - cal.blinkOpen);
  if (t - s.lastBaselineT >= T.TD_BASELINE_UPDATE_MS) {
    s.lastBaselineT = t;
    const covered =
      s.histT.length > 1 && s.histT[s.histT.length - 1] - s.histT[0] >= T.TD_BASELINE_WINDOW_MS / 2;
    if (covered) {
      const ceiling = cal.blinkOpen + T.TD_BASELINE_MAX_SHIFT * span;
      s.openLevel = Math.min(median(s.histV), ceiling);
    }
  }
  const open = s.openLevel ?? cal.blinkOpen;
  const liveSpan = Math.max(1e-6, cal.blinkClosed - open);

  // 3. Hysteresis.
  s.closeCut = open + T.TD_EYE_CLOSED_FRACTION * liveSpan;
  s.reopenCut = open + T.TD_EYE_REOPEN_FRACTION * liveSpan;
  s.closed = s.closed ? v >= s.reopenCut : v >= s.closeCut;
  return s.closed;
}

// ------------------------------------------------------------------ adaptive (11 Dec evening)

/**
 * One eye's running state. "raw" = ARKit coefficient (0–1); "cal units" = fraction of the
 * calibrated open-to-closed span above the current open level (used to detect blinks and measure
 * noise, so the range adaptation cannot feed back into its own input); "live units" = fraction of
 * the current open-to-closed span (used for the decision).
 */
interface EyeTrack {
  /** Raw values of the last TD_BASELINE_WINDOW_MS, for the open level that follows the light. */
  histT: number[];
  histV: number[];
  open: number | null;
  lastBaselineT: number;
  /** Raw size (peak − open level) of recent natural blinks. */
  amps: number[];
  /** Response (peak − level just before, cal units) of recent natural blinks. */
  resp: number[];
  /** Reference blink size learned on this trip when calibration saw no blink. */
  refAmp: number | null;
  /** Measured noise in cal units on open-eye frames (null = not measured yet). */
  noise: number | null;
  /** This frame. */
  raw: number;
  fast: number[];
  smooth: number;
  closedLevel: number;
  /** Live units (decision). */
  n: number;
  /** Cal units, raw and 3-frame median. */
  nc: number;
  ncSmooth: number;
  /** Last few ncSmooth values (the level just before a blink starts). */
  recent: number[];
}

const createEye = (): EyeTrack => ({
  histT: [],
  histV: [],
  open: null,
  lastBaselineT: -Infinity,
  amps: [],
  resp: [],
  refAmp: null,
  noise: null,
  raw: 0,
  fast: [],
  smooth: 0,
  closedLevel: 1,
  n: 0,
  nc: 0,
  ncSmooth: 0,
  recent: [],
});

interface BlinkCandidate {
  start: number;
  frames: number;
  tooLong: boolean;
  preL: number;
  preR: number;
  peakRawL: number;
  peakRawR: number;
  peakL: number;
  peakR: number;
}

export interface TdAdaptiveState {
  L: EyeTrack;
  R: EyeTrack;
  /** Last 3 combined values in cal units (blink detection). */
  fast: number[];
  /** Combined values in live units for the noise-adaptive median (decision). */
  bufV: number[];
  lastT: number | null;
  /** Typical frame interval (ms), so windows work at 60 or 30 frames per second. */
  dtMs: number | null;
  blink: BlinkCandidate | null;
  /** Noise is not sampled until then (the eyelid settles after a blink). */
  quietUntil: number;
  /** End of the last natural blink (or of the last gap), for the "no blinks" warning. */
  lastBlinkT: number | null;
  /**
   * Frame-to-frame jitter on open-eye frames, for the noise estimates: time, then |change| of each
   * eye (cal units), of the combined decision signal (live units) and of the combined blink
   * signal (cal units). Jitter, not spread: a slow real change (droopy lids, a light change) is
   * not noise and must not widen the smoothing or the hysteresis.
   */
  devT: number[];
  devL: number[];
  devR: number[];
  devN: number[];
  devC: number[];
  /** Previous frame's values (null after a gap). */
  prev: { l: number; r: number; n: number; c: number } | null;
  lastNoiseT: number;
  /** Measured noise of the combined decision signal (live units) and blink signal (cal units). */
  noiseN: number | null;
  noiseC: number | null;
  /** Noise left after the decision median (live units). */
  noiseValue: number | null;
  /** Left eye's share of the combined value (0–1). */
  shareL: number;
  /** Frames in the decision median on the last frame. */
  windowFrames: number;
  /** Level a blink must reach on the last frame (cal units). */
  blinkLevel: number;
  /** Level below which a closed eye counts as open again (live units). */
  reopenLevel: number;
  /** Combined, smoothed closure (0 = open level, 1 = closed level); null after a gap. */
  value: number | null;
  closed: boolean;
  /** Glance guard: gaze history (mean eyeLookDown) for its 30 s median, and the last 3 values. */
  lookT: number[];
  lookV: number[];
  lookBase: number | null;
  lastLookBaseT: number;
  lookFast: number[];
  /** Gaze-down rise above its own median on the last frame (null without gaze data). */
  lookRise: number | null;
  lookUntil: number;
  /** Glance guard on: the closed level's floor is TD_RANGE_MIN_SCALE_LOOKING_DOWN. */
  lookingDown: boolean;
}

export const createTdAdaptiveState = (): TdAdaptiveState => ({
  L: createEye(),
  R: createEye(),
  fast: [],
  bufV: [],
  lastT: null,
  dtMs: null,
  blink: null,
  quietUntil: -Infinity,
  lastBlinkT: null,
  devT: [],
  devL: [],
  devR: [],
  devN: [],
  devC: [],
  prev: null,
  lastNoiseT: -Infinity,
  noiseN: null,
  noiseC: null,
  noiseValue: null,
  shareL: 0.5,
  windowFrames: T.TD_EYE_MEDIAN_FRAMES,
  blinkLevel: T.TD_BLINK_CANDIDATE_MIN,
  reopenLevel: T.TD_EYE_REOPEN_FRACTION,
  value: null,
  closed: false,
  lookT: [],
  lookV: [],
  lookBase: null,
  lastLookBaseT: -Infinity,
  lookFast: [],
  lookRise: null,
  lookUntil: -Infinity,
  lookingDown: false,
});

/** One eye's calibration; older profiles without per-eye levels use the mean for both eyes. */
export function eyeCal(cal: TrueDepthCalibration, side: 'left' | 'right'): TdEyeCalibration {
  const e = cal[side];
  if (e) return e;
  // No calibrated blink size: the reference is learned from the trip's first natural blinks.
  return { open: cal.blinkOpen, closed: cal.blinkClosed, blinkAmp: null, noise: null, usable: true };
}

/**
 * Robust noise σ from absolute frame-to-frame changes: median(|Δx|) / (0.6745·√2), = σ for
 * independent normal noise. Blinks are rare large changes, so the median ignores them.
 */
export function jitterSigma(absDiffs: number[]): number {
  return median(absDiffs) / (0.6745 * Math.SQRT2);
}

function stepEye(e: EyeTrack, t: number, raw: number, c: TdEyeCalibration, floor: number) {
  e.raw = raw;
  e.fast.push(raw);
  if (e.fast.length > T.TD_EYE_MEDIAN_FRAMES) e.fast.shift();
  e.smooth = median(e.fast);
  const span = Math.max(1e-6, c.closed - c.open);

  // Open level that follows the light (same rule as 'simple', per eye).
  e.histT.push(t);
  e.histV.push(raw);
  while (e.histT.length && e.histT[0] < t - T.TD_BASELINE_WINDOW_MS) {
    e.histT.shift();
    e.histV.shift();
  }
  if (t - e.lastBaselineT >= T.TD_BASELINE_UPDATE_MS) {
    e.lastBaselineT = t;
    const covered =
      e.histT.length > 1 && e.histT[e.histT.length - 1] - e.histT[0] >= T.TD_BASELINE_WINDOW_MS / 2;
    if (covered) e.open = Math.min(median(e.histV), c.open + T.TD_BASELINE_MAX_SHIFT * span);
  }
  const open = e.open ?? c.open;

  // Closed level that follows the range squeeze, from the size of recent natural blinks.
  let closed = c.closed;
  const ref = c.blinkAmp ?? e.refAmp;
  if (ref != null && ref > 0 && e.amps.length >= T.TD_BLINK_MIN_SAMPLES) {
    closed = Math.min(c.closed, open + (median(e.amps) / ref) * span);
  }
  closed = Math.max(closed, open + floor * span);
  e.closedLevel = closed;
  e.n = (raw - open) / (closed - open);
  e.nc = (raw - open) / span;
  e.ncSmooth = (e.smooth - open) / span;
}

/** Weight of one eye: (blink response / noise)², i.e. how cleanly it shows a closure. */
function eyeWeight(e: EyeTrack, c: TdEyeCalibration): number {
  const resp = e.resp.length >= T.TD_BLINK_MIN_SAMPLES ? clamp(median(e.resp), 0, 1) : 1;
  const sigma = Math.max(e.noise ?? c.noise ?? T.TD_NOISE_DEFAULT, T.TD_EYE_NOISE_FLOOR);
  return (resp / sigma) ** 2;
}

function leftShare(s: TdAdaptiveState, cl: TdEyeCalibration, cr: TdEyeCalibration): number {
  if (cl.usable !== cr.usable) return cl.usable ? 1 : 0;
  if (!cl.usable) return 0.5;
  const wl = eyeWeight(s.L, cl);
  const wr = eyeWeight(s.R, cr);
  const share = wl + wr > 0 ? wl / (wl + wr) : 0.5;
  return clamp(share, T.TD_EYE_MIN_SHARE, 1 - T.TD_EYE_MIN_SHARE);
}

/** Noise of one eye in cal units: measured, else from calibration, else the default. */
const eyeNoise = (e: EyeTrack, c: TdEyeCalibration) => e.noise ?? c.noise ?? T.TD_NOISE_DEFAULT;

function maxWindowFrames(s: TdAdaptiveState): number {
  const dt = s.dtMs ?? 1000 / 60;
  return Math.max(T.TD_EYE_MEDIAN_FRAMES, Math.floor(T.TD_EYE_MEDIAN_MAX_MS / dt));
}

/** Frames needed so the median's remaining noise is about TD_EYE_NOISE_TARGET (σ²·π/2k). */
function windowFramesFor(sigma: number, maxFrames: number): number {
  const k = Math.ceil((Math.PI / 2) * (sigma / T.TD_EYE_NOISE_TARGET) ** 2);
  return clamp(k, T.TD_EYE_MEDIAN_FRAMES, maxFrames);
}

function recordBlink(s: TdAdaptiveState, b: BlinkCandidate, cl: TdEyeCalibration, cr: TdEyeCalibration) {
  const respL = b.peakL - b.preL;
  const respR = b.peakR - b.preR;
  if (cl.usable) pushCapped(s.L.resp, respL, T.TD_BLINK_SAMPLES);
  if (cr.usable) pushCapped(s.R.resp, respR, T.TD_BLINK_SAMPLES);
  // Blink sizes need a clean enough signal to tell blinks from noise.
  if (s.blinkLevel > T.TD_BLINK_RANGE_MAX_LEVEL) return;
  const most = Math.max(respL, respR);
  const size = (e: EyeTrack, c: TdEyeCalibration, resp: number, peakRaw: number) => {
    // Only an eye that visibly moved tells us its range (a stuck eye would drag it down).
    if (!c.usable || resp < T.TD_BLINK_MIN_RESPONSE * most) return;
    pushCapped(e.amps, peakRaw - (e.open ?? c.open), T.TD_BLINK_SAMPLES);
    if (c.blinkAmp == null && e.refAmp == null && e.amps.length >= T.TD_BLINK_SAMPLES) {
      e.refAmp = median(e.amps);
    }
  };
  size(s.L, cl, respL, b.peakRawL);
  size(s.R, cr, respR, b.peakRawR);
}

function trackBlink(
  s: TdAdaptiveState,
  t: number,
  fastV: number,
  cl: TdEyeCalibration,
  cr: TdEyeCalibration,
) {
  const level = s.blinkLevel;
  const b = s.blink;
  if (!b) {
    if (fastV >= level) {
      s.blink = {
        start: t,
        frames: 1,
        tooLong: false,
        preL: s.L.recent.length ? Math.min(...s.L.recent) : s.L.ncSmooth,
        preR: s.R.recent.length ? Math.min(...s.R.recent) : s.R.ncSmooth,
        peakRawL: s.L.smooth,
        peakRawR: s.R.smooth,
        peakL: s.L.ncSmooth,
        peakR: s.R.ncSmooth,
      };
    }
    return;
  }
  if (fastV >= level) {
    b.frames += 1;
    b.peakRawL = Math.max(b.peakRawL, s.L.smooth);
    b.peakRawR = Math.max(b.peakRawR, s.R.smooth);
    b.peakL = Math.max(b.peakL, s.L.ncSmooth);
    b.peakR = Math.max(b.peakR, s.R.ncSmooth);
    if (t - b.start > T.TD_BLINK_SAMPLE_MAX_MS) b.tooLong = true;
    return;
  }
  s.blink = null;
  s.quietUntil = t + T.TD_BLINK_QUIET_MS;
  if (b.frames < 2) return;
  s.lastBlinkT = t;
  // Long excursions (glances, real long closures) do not size the blink range, and neither does
  // drift while the open level is still catching up with a light change.
  if (b.tooLong) return;
  if (s.shareL * b.preL + (1 - s.shareL) * b.preR > T.TD_BLINK_PRE_MAX) return;
  recordBlink(s, b, cl, cr);
}

function updateNoise(s: TdAdaptiveState, t: number) {
  while (s.devT.length && s.devT[0] < t - T.TD_NOISE_WINDOW_MS) {
    s.devT.shift();
    s.devL.shift();
    s.devR.shift();
    s.devN.shift();
    s.devC.shift();
  }
  if (s.devT.length < 10) return;
  s.L.noise = jitterSigma(s.devL);
  s.R.noise = jitterSigma(s.devR);
  s.noiseN = jitterSigma(s.devN);
  s.noiseC = jitterSigma(s.devC);
}

/** Noise left after a running median of k frames (median of normal noise: σ·√(π/2k)). */
const afterMedian = (sigma: number, k: number) => sigma * Math.sqrt(Math.PI / (2 * k));

/**
 * Glance guard (step 2b): is the driver looking down, by ARKit's own gaze estimate? Compared with
 * the gaze's 30 s median, so the phone's mounting angle does not matter. Never changes while the
 * eyes are judged closed.
 */
function updateLook(s: TdAdaptiveState, t: number, look: number | null) {
  if (look == null || !Number.isFinite(look)) {
    s.lookRise = null;
    if (!s.closed) s.lookingDown = t < s.lookUntil;
    return;
  }
  s.lookT.push(t);
  s.lookV.push(look);
  while (s.lookT.length && s.lookT[0] < t - T.TD_BASELINE_WINDOW_MS) {
    s.lookT.shift();
    s.lookV.shift();
  }
  if (s.lookBase == null || t - s.lastLookBaseT >= T.TD_BASELINE_UPDATE_MS) {
    s.lastLookBaseT = t;
    s.lookBase = median(s.lookV);
  }
  pushCapped(s.lookFast, look, T.TD_EYE_MEDIAN_FRAMES);
  s.lookRise = median(s.lookFast) - s.lookBase;
  if (s.closed) return;
  if (s.lookRise >= T.TD_LOOK_DOWN_RISE) s.lookUntil = t + T.TD_LOOK_DOWN_HOLD_MS;
  s.lookingDown = t < s.lookUntil;
}

/**
 * One tracked frame through the adaptive logic → eyes closed? `lookDown` is ARKit's mean
 * eyeLookDown (null when the plugin does not send it: the glance guard then stays off).
 */
export function stepTdAdaptive(
  s: TdAdaptiveState,
  t: number,
  left: number,
  right: number,
  cal: TrueDepthCalibration,
  lookDown: number | null = null,
): boolean {
  if (s.lastT != null) {
    const dt = t - s.lastT;
    if (dt > 0 && dt < 200) s.dtMs = s.dtMs == null ? dt : 0.9 * s.dtMs + 0.1 * dt;
  }
  s.lastT = t;
  s.lastBlinkT ??= t;
  const cl = eyeCal(cal, 'left');
  const cr = eyeCal(cal, 'right');

  // 1–3. Per eye (2b: glance guard sets the floor), then the trust-weighted combination.
  updateLook(s, t, lookDown);
  const floor = s.lookingDown ? T.TD_RANGE_MIN_SCALE_LOOKING_DOWN : T.TD_RANGE_MIN_SCALE;
  stepEye(s.L, t, left, cl, floor);
  stepEye(s.R, t, right, cr, floor);
  s.shareL = leftShare(s, cl, cr);
  const wl = s.shareL;
  const fusedN = wl * s.L.n + (1 - wl) * s.R.n;
  s.fast.push(wl * s.L.nc + (1 - wl) * s.R.nc);
  if (s.fast.length > T.TD_EYE_MEDIAN_FRAMES) s.fast.shift();
  const fastV = median(s.fast);

  // 4. Noise-adaptive running median on the decision signal.
  const liveScale = (e: EyeTrack, c: TdEyeCalibration) =>
    (c.closed - c.open) / Math.max(1e-6, e.closedLevel - (e.open ?? c.open));
  const sigmaN =
    s.noiseN ??
    wl * eyeNoise(s.L, cl) * liveScale(s.L, cl) + (1 - wl) * eyeNoise(s.R, cr) * liveScale(s.R, cr);
  const maxFrames = maxWindowFrames(s);
  s.bufV.push(fusedN);
  while (s.bufV.length > maxFrames) s.bufV.shift();
  s.windowFrames = windowFramesFor(sigmaN, maxFrames);
  const v = median(s.bufV.slice(-s.windowFrames));
  s.value = v;
  s.noiseValue = s.noiseN == null ? null : afterMedian(s.noiseN, s.windowFrames);

  // 5. P80 with a hysteresis band sized to the remaining noise.
  s.reopenLevel = reopenLevel(s);
  s.closed = s.closed ? v >= s.reopenLevel : v >= T.TD_EYE_CLOSED_FRACTION;

  // Learning for later frames: natural blinks (range, responsiveness) and noise.
  const sigmaC = s.noiseC ?? wl * eyeNoise(s.L, cl) + (1 - wl) * eyeNoise(s.R, cr);
  s.blinkLevel = Math.max(
    T.TD_BLINK_CANDIDATE_MIN,
    T.TD_BLINK_CANDIDATE_SIGMAS * afterMedian(sigmaC, T.TD_EYE_MEDIAN_FRAMES),
  );
  trackBlink(s, t, fastV, cl, cr);
  // Jitter samples on frames the decision calls open, outside blinks and just after them.
  const fusedC = s.fast[s.fast.length - 1];
  if (s.prev && !s.closed && s.blink == null && t >= s.quietUntil) {
    s.devT.push(t);
    s.devL.push(Math.abs(s.L.nc - s.prev.l));
    s.devR.push(Math.abs(s.R.nc - s.prev.r));
    s.devN.push(Math.abs(fusedN - s.prev.n));
    s.devC.push(Math.abs(fusedC - s.prev.c));
  }
  s.prev = { l: s.L.nc, r: s.R.nc, n: fusedN, c: fusedC };
  if (t - s.lastNoiseT >= T.TD_NOISE_UPDATE_MS) {
    s.lastNoiseT = t;
    updateNoise(s, t);
  }
  pushCapped(s.L.recent, s.L.ncSmooth, 4);
  pushCapped(s.R.recent, s.R.ncSmooth, 4);
  return s.closed;
}

/** Reopen level: P80 minus a band of TD_EYE_HYST_SIGMAS × remaining noise (0.5 … 0.7). */
function reopenLevel(s: TdAdaptiveState): number {
  const sigma = s.noiseValue ?? T.TD_EYE_NOISE_TARGET;
  const band = Math.max(T.TD_EYE_HYST_MIN, T.TD_EYE_HYST_SIGMAS * sigma);
  return Math.max(T.TD_EYE_REOPEN_FRACTION, T.TD_EYE_CLOSED_FRACTION - band);
}

/** Reliability of the adaptive reading right now (display only). */
export function tdReliability(
  s: TdAdaptiveState,
  t: number,
): { level: TdReliability | null; reason: TdReliabilityReason } {
  const nv = s.noiseValue;
  if (nv == null) return { level: null, reason: null };
  if (nv >= T.TD_EYE_NOISE_FAIR) return { level: 'poor', reason: 'noise' };
  if (nv >= T.TD_EYE_NOISE_GOOD) return { level: 'fair', reason: 'noise' };
  if (s.lastBlinkT != null && t - s.lastBlinkT >= T.TD_NO_BLINK_WARN_MS) {
    return { level: 'fair', reason: 'no_blinks' };
  }
  return { level: 'good', reason: null };
}

// ------------------------------------------------------------------ both, as used by episodes.ts

export interface TdEyeState {
  simple: TdSimpleState;
  adaptive: TdAdaptiveState;
  /** Each logic's decision on the last frame (both always run). */
  closedSimple: boolean;
  closedAdaptive: boolean;
  logic: TdEyeLogic;
  /** Calibration of the last frame (diagnostics need the calibrated spans). */
  lastCal: TrueDepthCalibration | null;
}

export const createTdEyeState = (): TdEyeState => ({
  simple: createTdSimpleState(),
  adaptive: createTdAdaptiveState(),
  closedSimple: false,
  closedAdaptive: false,
  logic: 'adaptive',
  lastCal: null,
});

/** The frame had no usable eye value (face not tracked): keep learned levels, reset the filters. */
export function tdEyeGap(s: TdEyeState) {
  s.simple.raw = [];
  s.simple.value = null;
  const a = s.adaptive;
  a.fast = [];
  a.bufV = [];
  a.blink = null;
  a.value = null;
  a.lastT = null;
  a.lastBlinkT = null;
  a.prev = null;
  a.lookFast = [];
  a.lookRise = null;
  a.lookUntil = -Infinity;
  a.lookingDown = false;
  for (const e of [a.L, a.R]) {
    e.fast = [];
    e.recent = [];
  }
}

/**
 * One tracked TrueDepth frame → eyes closed? `left` / `right` are ARKit eyeBlinkLeft / Right,
 * `lookDown` the mean eyeLookDown (adaptive glance guard; null if not sent).
 * Both logics run; `cal.logic` (default 'adaptive') decides.
 */
export function stepTdEye(
  s: TdEyeState,
  t: number,
  left: number,
  right: number,
  cal: TrueDepthCalibration,
  lookDown: number | null = null,
): boolean {
  s.lastCal = cal;
  s.closedSimple = stepTdSimple(s.simple, t, (left + right) / 2, cal);
  s.closedAdaptive = stepTdAdaptive(s.adaptive, t, left, right, cal, lookDown);
  s.logic = cal.logic ?? 'adaptive';
  return s.logic === 'simple' ? s.closedSimple : s.closedAdaptive;
}

/** Live numbers for the face monitor, debug panel and night-test log. */
export interface TdEyeDiagnostics {
  logic: TdEyeLogic;
  /** Adaptive combined closure, smoothed (0 = open level, 1 = closed level). */
  value: number | null;
  /** Noise left after smoothing (fraction of the open-to-closed span). */
  noise: number | null;
  reliability: TdReliability | null;
  reliabilityReason: TdReliabilityReason;
  /** Left eye's share of the combined value (0–1). */
  leftShare: number;
  /** Live open-to-closed span / calibrated span (mean of the usable eyes): < 1 = squeezed. */
  rangeScale: number | null;
  /** Length of the decision median, ms. */
  windowMs: number;
  /** Mean open level and mean P80 cut-off of the eyes, in raw ARKit units (comparable to blink). */
  openRaw: number | null;
  closedCutRaw: number | null;
  closedAdaptive: boolean;
  closedSimple: boolean;
  /** Gaze-down rise above its 30 s median, and whether the glance guard is on. */
  lookRise: number | null;
  lookingDown: boolean;
}

export function tdEyeDiagnostics(s: TdEyeState, t: number): TdEyeDiagnostics | null {
  const cal = s.lastCal;
  if (!cal) return null;
  const a = s.adaptive;
  const pairs: [EyeTrack, TdEyeCalibration][] = [
    [a.L, eyeCal(cal, 'left')],
    [a.R, eyeCal(cal, 'right')],
  ];
  const eyes = pairs.filter(([, c]) => c.usable);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : null);
  const opens = eyes.map(([e, c]) => e.open ?? c.open);
  const { level, reason } = tdReliability(a, t);
  return {
    logic: s.logic,
    value: a.value,
    noise: a.noiseValue,
    reliability: level,
    reliabilityReason: reason,
    leftShare: a.shareL,
    rangeScale: avg(eyes.map(([e, c], i) => (e.closedLevel - opens[i]) / Math.max(1e-6, c.closed - c.open))),
    windowMs: Math.round(a.windowFrames * (a.dtMs ?? 1000 / 60)),
    openRaw: avg(opens),
    closedCutRaw: avg(eyes.map(([e], i) => opens[i] + T.TD_EYE_CLOSED_FRACTION * (e.closedLevel - opens[i]))),
    closedAdaptive: s.closedAdaptive,
    closedSimple: s.closedSimple,
    lookRise: a.lookRise,
    lookingDown: a.lookingDown,
  };
}

/** Compact per-frame fields for the opt-in night-test log (numbers and flags only). */
export function tdEyeLogFields(s: TdEyeState): Record<string, number | boolean | null> | null {
  const cal = s.lastCal;
  if (!cal) return null;
  const a = s.adaptive;
  const r3 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
  const scale = (e: EyeTrack, c: TdEyeCalibration) =>
    r3((e.closedLevel - (e.open ?? c.open)) / Math.max(1e-6, c.closed - c.open));
  const cl = eyeCal(cal, 'left');
  const cr = eyeCal(cal, 'right');
  return {
    v: r3(a.value),
    c2: s.closedAdaptive,
    c1: s.closedSimple,
    sig: r3(a.noiseValue),
    wL: r3(a.shareL),
    win: a.windowFrames,
    oL: r3(a.L.open ?? cl.open),
    oR: r3(a.R.open ?? cr.open),
    kL: scale(a.L, cl),
    kR: scale(a.R, cr),
    lk: r3(a.lookRise),
    ld: a.lookingDown,
  };
}
