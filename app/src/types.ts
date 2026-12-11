/**
 * Shared on-device types (docs/SPECIFICATION.md §1).
 * Time `t` is always milliseconds on the session clock (performance.now() live, video time in replay).
 * Must never hold image data in anything that is synced: only RiskEvent and TripSummary leave the phone.
 */

// ---------- Raw samples (SignalSource → SampleBus) ----------
export type FrameSample = { kind: 'frame'; t: number; frame: HTMLVideoElement };
export type MotionSample = {
  kind: 'motion';
  t: number;
  /** m/s², without gravity (phone frame). May be null on devices that only report accG. */
  acc: [number, number, number] | null;
  /** m/s², including gravity (phone frame). */
  accG: [number, number, number];
  /** deg/s (alpha, beta, gamma rates). */
  gyro: [number, number, number];
};
export type GeoSample = {
  kind: 'geo';
  t: number;
  lat: number;
  lon: number;
  speedKmh: number | null;
  accuracyM: number;
  heading: number | null;
  /**
   * Set when the speed comes from Settings → simulate speed (parked desk demos). The phone is
   * not really moving, so calibration's "please stop the car" speed gate ignores these samples.
   */
  simulated?: true;
};
/**
 * Face features computed outside the web view (iPhone TrueDepth / ARKit, see
 * sources/TrueDepthSource.ts). Only numbers travel: never an image.
 */
export type FaceSample = { kind: 'face'; t: number; features: FaceFeatures };
export type Sample = FrameSample | MotionSample | GeoSample | FaceSample;
export type SensorSample = MotionSample | GeoSample;

export type Vec3 = [number, number, number];

// ---------- Calibration ----------
export interface CalibrationProfile {
  createdAt: string;
  earOpen: number;
  earClosedThreshold: number;
  marClosed: number;
  neutralYawDeg: number;
  neutralPitchDeg: number;
  /** Median head roll while calibrating (phone not perfectly upright). Missing = 0. */
  neutralRollDeg?: number;
  gravityPhone: Vec3;
  forwardPhone: Vec3 | null;
  /**
   * Personal p_closed threshold of the eye-state model, set from the calibration's open eyes.
   * null or missing: the model is off for this profile and eye closure uses EAR alone.
   */
  eyeModelThreshold?: number | null;
  /**
   * Set only for a TrueDepth (ARKit) calibration: per-driver cut-offs on ARKit blend-shape
   * coefficients, which are not on the EAR / MAR scale. Missing or null = camera profile.
   */
  trueDepth?: TrueDepthCalibration | null;
  quality: 'good' | 'low_light' | 'no_face' | 'moving';
}

/** Per-driver TrueDepth cut-offs (calibration/trueDepthCalibration.ts). All values are 0–1. */
export interface TrueDepthCalibration {
  /** Median ARKit eye-blink coefficient while looking ahead with eyes open. */
  blinkOpen: number;
  /** Median eye-blink coefficient during the guided "close your eyes" step. */
  blinkClosed: number;
  /** Eyes count as closed at or above this coefficient. */
  eyeClosedThreshold: number;
  /** Median ARKit jawOpen coefficient while looking ahead. */
  jawNeutral: number;
  /** Median jawOpen during the guided "open your mouth wide" step; null = step failed. */
  jawYawn: number | null;
  /** Yawning at or above this jawOpen; null = TrueDepth yawn detection is off for this profile. */
  yawnJawThreshold: number | null;
  /**
   * Per-eye levels (calibrations from 11 Dec evening on). Missing on older profiles: both eyes then
   * use the mean levels above.
   */
  left?: TdEyeCalibration | null;
  right?: TdEyeCalibration | null;
  /**
   * Which eye-closure logic decides (pipeline/face/tdEye.ts): 'adaptive' (per eye, default) or
   * 'simple' (the 11 Dec morning logic). Both always run so they can be compared.
   */
  logic?: 'adaptive' | 'simple';
}

/** One eye's TrueDepth calibration (ARKit eyeBlink coefficient, 0–1). */
export interface TdEyeCalibration {
  /** Median eyeBlink while looking ahead with eyes open. */
  open: number;
  /** Median eyeBlink during the guided "close your eyes" step. */
  closed: number;
  /**
   * Size of this eye's natural blinks during the look-ahead (median peak minus open level), or
   * null if no blink was seen. Reference for following dim-light range changes.
   */
  blinkAmp: number | null;
  /** Noise of the open eye as a fraction of (closed − open), or null if not measured. */
  noise: number | null;
  /** false = this eye's closed level did not separate from its open level: never used. */
  usable: boolean;
}

// ---------- Per-frame face features ----------
export interface FaceFeatures {
  t: number;
  faceFound: boolean;
  ear: number;
  mar: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  pEyesClosed: number | null;
  pYawn: number | null;
  /** Sensor that produced this frame. Missing = 'camera' (MediaPipe landmarks on RGB frames). */
  source?: 'camera' | 'truedepth';
  /**
   * TrueDepth only: mean of ARKit eyeBlinkLeft/Right (0 = neutral open … 1 = fully closed).
   * A blend-shape coefficient, NOT an eye aspect ratio. For TrueDepth frames `ear` is NaN.
   */
  eyeClosure?: number | null;
  /** TrueDepth only: ARKit jawOpen coefficient (0–1). NOT a MAR. For TrueDepth frames `mar` is NaN. */
  jawOpen?: number | null;
  /** TrueDepth only: ARKit ambient light estimate (lumens, ~1000 = well lit), for the low-light study. */
  ambientIntensity?: number | null;
  /** TrueDepth only: ARKit eyeBlinkLeft / eyeBlinkRight coefficients (0–1), per eye. */
  eyeClosureL?: number | null;
  eyeClosureR?: number | null;
  /** TrueDepth only: mean ARKit eyeLookDownLeft/Right (0–1). Logged to study look-down cross-talk. */
  eyeLookDown?: number | null;
  /** TrueDepth only: camera exposure time of this frame (ms) and ARKit's image-noise level (0–1). */
  exposureMs?: number | null;
  grain?: number | null;
  /** Face proportions (personalization/faceSignature.ts); only filled during calibration. */
  shape?: number[];
}

// ---------- Events ----------
export type EventType =
  | 'long_blink'
  | 'microsleep'
  | 'yawn'
  | 'head_nod'
  | 'look_away'
  | 'face_lost'
  | 'harsh_brake'
  | 'rapid_accel'
  | 'sharp_turn'
  | 'swerve'
  | 'speeding'
  | 'alert_raised'
  | 'alert_cleared'
  | 'im_ok'
  | 'rest_suggested'
  | 'sos';

export type AlertLevel = 0 | 1 | 2 | 3 | 4;

/**
 * Output of a pure detector. Detectors may emit the same `id` more than once while an
 * episode is ongoing (e.g. a microsleep is emitted the moment it crosses 2 s so the alarm
 * is not delayed, then re-emitted with the final duration). Consumers upsert by `id`.
 */
export interface DetectorEvent {
  id: string;
  type: EventType;
  /** Session-clock start time, ms. */
  t: number;
  durationMs: number;
  severity: number;
  peakValue: number | null;
  /** false while the episode is still running. */
  final: boolean;
}

export interface RiskEvent {
  id: string;
  tripId: string;
  type: EventType;
  startedAt: string;
  durationMs: number;
  severity: number;
  peakValue: number | null;
  riskScore: number;
  alertLevel: AlertLevel;
  speedKmh: number | null;
  lat: number | null;
  lon: number | null;
}

export interface RiskState {
  t: number;
  fatigue: number;
  driving: number;
  risk: number;
  level: AlertLevel;
  reasons: EventType[];
  mode: 'full' | 'basic';
}

export interface TripSummary {
  tripId: string;
  startedAt: string;
  endedAt: string;
  distanceKm: number;
  durationMin: number;
  avgRisk: number;
  maxRisk: number;
  counts: Partial<Record<EventType, number>>;
  safetyScore: number;
}

export type Language = 'en' | 'hi' | 'kn';

// ---------- Advanced driver intelligence (docs/ADVANCED_INTELLIGENCE.md) ----------
// Local, on-device types. None of these is synced: they never go into RiskEvent or TripSummary.

export type Confidence = 'low' | 'medium' | 'high';

/** A value with its provenance. `value` is null when unavailable: missing is never zero. */
export interface Measurement<T> {
  value: T | null;
  confidence: Confidence;
  /** Session-clock milliseconds. */
  observedAt: number;
  /** e.g. "face", "gps", "osm", "device-clock". */
  source: string;
  valid: boolean;
  reason?: string;
}

export interface PersonalMetricBaseline {
  metric: string;
  sampleCount: number;
  /** Eligible trips that contributed to this metric. */
  tripCount: number;
  median: number;
  /** 20 %-trimmed mean: the centre trips are compared with (see robustStats.trimmedMean). */
  center: number;
  mad: number;
  p10: number | null;
  p90: number | null;
  updatedAt: string;
  quality: Confidence;
}

export type BaselineStatus = 'collecting' | 'provisional' | 'active' | 'stale' | 'disabled';

export interface PersonalBaselineProfile {
  schemaVersion: 1;
  profileId: string;
  /** Display name: the phone owner's name for the first driver, else "Driver N"; editable in Settings. */
  driverLocalId: string;
  createdAt: string;
  updatedAt: string;
  baselineVersion: number;
  status: BaselineStatus;
  metrics: Record<string, PersonalMetricBaseline>;
  /** Bounded sample reservoir per metric. Stays on the phone. */
  samples: Record<string, number[]>;
  /**
   * Centre (trimmed mean) of each eligible trip, per metric (newest last, capped). Their spread
   * is the day-to-day variation a new trip is compared against.
   */
  tripCenters?: Record<string, number[]>;
  eligibleTripCount: number;
  excludedTripCount: number;
  lastEligibleTripAt: string | null;
  /** Gravity direction of the phone mount the motion metrics were learned with. */
  mountGravity: Vec3 | null;
  /** Normal blinks per minute, one value per learned trip (newest last; shown, not alarmed on). */
  blinkRateTrips?: number[];
  qualityNotes: string[];
  /**
   * Face proportions measured during calibration (ratios of landmark distances: numbers only, no
   * image), used to recognise this driver on later trips. `n` = trips averaged (capped).
   */
  faceSignature?: { version: 1; v: number[]; n: number };
  /**
   * Open-eye EAR and resting mouth ratio from this driver's last trip calibrations (newest last,
   * capped). From the 5th trip they keep a new calibration near the usual (faceCutoffs.ts).
   */
  calibrationHistory?: { version: 1; earOpen: number[]; marClosed: number[] };
  /**
   * Face code (128 numbers from the face recognition network, averaged over trips; `n` capped).
   * Stays on this phone like the rest of the profile: never uploaded (AGENTS.md privacy rules).
   */
  faceDescriptor?: { version: 1; v: number[]; n: number };
  /** Eye and mouth calibration a recognised driver starts with instead of the 10 s calibration. */
  savedCalibration?: SavedCalibration;
}

/** A driver's stored calibration, refined during their first hour of driving (driverId.ts). */
export interface SavedCalibration {
  version: 1;
  earOpen: number;
  earClosedThreshold: number;
  marClosed: number;
  /** Personal eye-model threshold from the calibration (null = model not used for this driver). */
  eyeModelThreshold: number | null;
  /** The first 10 s calibration: refinements stay within a band around it. */
  baseEarOpen: number;
  baseMarClosed: number;
  /** Driving time learned into it so far (refinement stops at CAL_REFINE_MAX_MS). */
  learnedMs: number;
  updatedAt: string;
}

export interface PersonalDeviation {
  metric: string;
  currentValue: number;
  baselineMedian: number;
  /** The centre the z-score is measured from (trimmed mean). */
  baselineCenter: number;
  baselineP10: number | null;
  baselineP90: number | null;
  robustZScore: number;
  direction: 'higher' | 'lower' | 'outside_range';
  confidence: Confidence;
  /** true only when reliable and in the metric's risk direction (may drive a non-critical insight). */
  insightEligible: boolean;
}

export type TrendStatus = 'stable' | 'worsening' | 'persistent' | 'insufficient_data';

export interface FatigueTrendState {
  startedAt: number | null;
  windowMs: number;
  /** 0–100, trend evidence only; not the Driver Risk Score. */
  trendScore: number;
  slope: number | null;
  confidence: Confidence;
  indicators: string[];
  coverage: number;
  status: TrendStatus;
  lastUpdatedAt: number;
}

export type DrivingContext = {
  localTimeBucket: 'day' | 'evening' | 'night' | 'unknown';
  tripDurationMs: number | null;
  continuousDrivingMs: number | null;
  roadClass: Measurement<string>;
  speedLimitKmh: Measurement<number>;
  speedKmh: Measurement<number>;
  weather: Measurement<'rain' | 'clear' | 'fog' | 'unknown'>;
  lighting: Measurement<'daylight' | 'low_light' | 'dark' | 'unknown'>;
  contextConfidence: Confidence;
};

export interface ContextAdjustment {
  factor: string;
  multiplier: number;
  applied: boolean;
  reason: string;
  confidence: Confidence;
}

export type AlertChannel = 'visual' | 'beep' | 'voice' | 'vibration' | 'rest_prompt' | 'sos';

export interface AlertDeliveryRecord {
  id: string;
  /** One alert instance runs from leaving L0 until back at L0; escalations share it. */
  instanceId: string;
  alertLevel: AlertLevel;
  selectedChannels: AlertChannel[];
  promptKey: string;
  startedAt: string;
  acknowledgedAt: string | null;
  dismissedAt: string | null;
  outcome: 'acknowledged' | 'expired' | 'cancelled' | 'escalated' | 'unknown';
  policyVersion: string;
}
