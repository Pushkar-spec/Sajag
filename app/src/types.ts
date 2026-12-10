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
};
export type Sample = FrameSample | MotionSample | GeoSample;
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
  quality: 'good' | 'low_light' | 'no_face' | 'moving';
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
  | 'rash_driving'
  | 'phone_use'
  | 'lane_weave'
  | 'alert_raised'
  | 'alert_cleared'
  | 'im_ok'
  | 'rest_suggested'
  | 'break_reminder'
  | 'sos';

/**
 * Event types the backend has accepted since the first release. Anything else (added later) is
 * sent in its own batch, and dropped from SOS reasons, so an older API that rejects a new type
 * can never cause these to be lost.
 */
export const LEGACY_EVENT_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'long_blink',
  'microsleep',
  'yawn',
  'head_nod',
  'look_away',
  'face_lost',
  'harsh_brake',
  'rapid_accel',
  'sharp_turn',
  'swerve',
  'speeding',
  'alert_raised',
  'alert_cleared',
  'im_ok',
  'rest_suggested',
  'sos',
]);

/** Which detector found a driving event: the rules, the 1D-CNN, or both. Stays on the phone. */
export type EventSource = 'rule' | 'model' | 'both';

/** Last night's sleep from the pre-trip check (hours). */
export type SleepBand = 'lt4' | '4to5' | '5to6' | '6to7' | 'ge7';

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
  /** Driving events only: rule, model or both. Never synced (the API mapper picks its fields). */
  source?: EventSource;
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
  /** Highest tiredness trend of the trip (0–100). Local only: not in the API payload. */
  tirednessMax?: number;
  /** Driving events found by the AI driving model alone (the rules missed them). Local only. */
  modelOnlyEvents?: number;
  /** This trip against the driver's learned usual (profile/driverProfile.ts). Local only. */
  usual?: { label: string; trip: number; usual: number; unit: string; worse: boolean }[];
  /** The driver profile learned from this trip (trip count after it), when it counted. Local only. */
  learnedTrips?: number;
}

export type Language = 'en' | 'hi' | 'kn';
