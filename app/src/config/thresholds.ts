/**
 * Every threshold and weight used by the detectors, fusion and alert ladder lives here,
 * with its unit in the name. Defaults come from docs/SCORING_AND_ALERTS.md and the deck.
 * Detectors must never hard-code a number that belongs in this file.
 *
 * Change log (record every tuning change with the reason):
 * - 2026-12-05: initial defaults from SCORING_AND_ALERTS.md.
 * - 2026-12-06: eye-state model (run 2) added as a second opinion on borderline eye closures.
 * - 2026-12-06: phone test: a head falling sideways lost the face and ended the closure, so it
 *   now continues as a closure (HEAD_DROP_*); the eye model only votes on a near-frontal head;
 *   a closure survives brief open-eye flicker (CLOSURE_REOPEN_MS). Faster SOS: an alarm left
 *   unanswered 15 s (was 30 s), or 3 alarms in 5 min, starts the countdown.
 * - 2026-12-06: phone test: no warning when the face left the camera. Spoken "I can't see your
 *   face" after NO_FACE_WARN_* (2 s moving, 3 s parked); looking away or losing the face also
 *   ends an I'M OK cooldown, like a new drowsiness episode.
 * - 2026-12-06: phone test: speeding and driving alerts also went quiet after I'M OK. Every new
 *   risk event (face, driving or speeding) now ends the cooldown and repeats the L1 cue; ongoing
 *   speeding counts again every SPEEDING_REMIND_MS.
 * - 2026-12-07: problem-statement alignment (docs/REQUIREMENTS_ALIGNMENT.md): driving 1D-CNN
 *   wired with the rules as the safety net (DRIVING_MODEL_*), rash driving pattern (RASH_*),
 *   phone use (PHONE_USE_*), lane weaving from sensors (WEAVE_*), the slow tiredness trend with
 *   break reminders (TREND_*, BREAK_*), and per-driver learning (PROFILE_*). None of these
 *   changes the alarm ladder: driving alone is still capped at L1.
 */

// ---------- Calibration (§1) ----------
export const CALIBRATION_DURATION_MS = 10_000;
export const CALIBRATION_EAR_OPEN_PERCENTILE = 0.8;
export const CALIBRATION_EAR_CLOSED_RATIO = 0.7;
export const CALIBRATION_EAR_CLOSED_MIN = 0.15;
export const CALIBRATION_EAR_CLOSED_MAX = 0.25;
export const CALIBRATION_MIN_FACE_RATIO = 0.7;
export const CALIBRATION_MAX_SPEED_KMH = 2;
/** Std-dev of |accelerationIncludingGravity| above this means the car or phone is moving. */
export const CALIBRATION_MAX_ACC_STD_MS2 = 0.6;
export const CALIBRATION_MIN_FRAMES = 30;

// ---------- Face episodes (§3) ----------
export const NORMAL_BLINK_MAX_MS = 400;
export const LONG_BLINK_MS = 1000;
export const MICROSLEEP_MS = 2000;
export const PERCLOS_WINDOW_MS = 60_000;
export const PERCLOS_DROWSY = 0.15;
export const PERCLOS_SEVERE = 0.3;
/** PERCLOS only drives L3 once this much face history exists (avoids a 3-frame "100%"). */
export const PERCLOS_MIN_COVERAGE_MS = 30_000;
export const YAWN_MAR_DELTA = 0.35;
export const YAWN_P_MODEL = 0.7;
export const YAWN_HOLD_MS = 2000;
export const HEAD_NOD_PITCH_DEG = 15;
export const HEAD_NOD_RECOVER_MS = 2000;
export const LOOK_AWAY_YAW_DEG = 30;
export const LOOK_DOWN_PITCH_DEG = 25;
export const LOOK_AWAY_HOLD_MS = 2000;
export const FACE_LOST_HOLD_MS = 2000;
export const DISTRACTION_MIN_SPEED_KMH = 10;
export const EPISODE_COUNT_WINDOW_MS = 5 * 60_000;
/**
 * Head drop: if the face is lost within this time of a closed-eye frame or of a sideways head
 * tilt (|roll − neutral| ≥ HEAD_DROP_ROLL_DEG), the eyes are treated as still closed while the
 * face is missing (a driver nodding off sideways often leaves the camera's view).
 */
export const HEAD_DROP_ROLL_DEG = 25;
/** Same for a forward head drop: pitch this far below neutral. */
export const HEAD_DROP_PITCH_DEG = 25;
export const HEAD_DROP_RECENT_MS = 700;
/** ...and closed eyes only count if they had been closed this long (not a blink). */
export const HEAD_DROP_MIN_CLOSED_MS = 300;
/** Eyes must look open this long to end a closure, so landmark flicker cannot split a microsleep. */
export const CLOSURE_REOPEN_MS = 300;

// ---------- Eye-state model (§3, docs/MODELS_AND_TRAINING.md §2) ----------
/** Operating point of the shipped model (ml/artifacts/models/manifest.json, 5 % false alarms on val). */
export const EYE_MODEL_BASE_THRESHOLD = 0.545;
/** Personal threshold = max(base, this quantile of p_closed on the calibration's open eyes + margin). */
export const EYE_MODEL_CALIB_QUANTILE = 0.95;
export const EYE_MODEL_CALIB_MARGIN = 0.05;
/** Above this personal threshold the model misreads this driver's open eyes: it is switched off. */
export const EYE_MODEL_MAX_THRESHOLD = 0.95;
export const EYE_MODEL_MIN_CALIB_FRAMES = 20;
/** EAR below this fraction of the closed threshold is a clear closure: the model cannot veto it. */
export const EYE_MODEL_CLEAR_CLOSURE_RATIO = 0.75;
/** The model only votes when the head is near-frontal (it was trained on upright eyes, ±15°). */
export const EYE_MODEL_MAX_ROLL_DEG = 20;
export const EYE_MODEL_MAX_YAW_DEG = 25;
export const EYE_MODEL_MAX_PITCH_DEG = 20;
/** Run the model at most this often (10 Hz); frames in between reuse the last value. */
export const EYE_MODEL_INTERVAL_MS = 100;
/** Average inference time above this switches the model off for the trip (slow phone). */
export const EYE_MODEL_MAX_LATENCY_MS = 80;
/**
 * Sign applied to the pitch extracted from MediaPipe's facial transformation matrix so that
 * looking DOWN is negative. Verify on the first real device test (Go/No-Go gate).
 */
export const PITCH_SIGN = -1;

// ---------- Fatigue score F (§4) ----------
export const F_W_PERCLOS = 0.45;
export const F_W_LONG_BLINK = 0.2;
export const F_W_YAWN = 0.2;
export const F_W_NOD = 0.15;
export const F_LONG_BLINKS_FULL = 3;
export const F_YAWNS_FULL = 3;
export const F_NODS_FULL = 2;
export const F_DISTRACTION_START_MS = 2000;
export const F_DISTRACTION_FULL_MS = 4000;
export const F_DISTRACTION_START = 50;
export const F_DISTRACTION_FULL = 90;
export const F_MICROSLEEP_FLOOR = 90;
export const F_MICROSLEEP_HOLD_MS = 30_000;

// ---------- Driving events (§5) ----------
export const G_MS2 = 9.80665;
export const MOTION_LOWPASS_HZ = 5;
export const MOTION_EVENT_HOLD_MS = 300;
export const HARSH_BRAKE_G = -0.4;
export const RAPID_ACCEL_G = 0.3;
export const SHARP_TURN_G = 0.4;
export const SWERVE_FLIP_WINDOW_MS = 2000;
/** If |a_up| exceeds this while a longitudinal event is active, treat it as a pothole / speed breaker. */
export const POTHOLE_UP_G = 0.5;
export const SEVERITY_MAX_SCALE = 2;
export const POINTS_HARSH_BRAKE = 25;
export const POINTS_RAPID_ACCEL = 15;
export const POINTS_SHARP_TURN = 20;
export const POINTS_SWERVE = 30;
export const POINTS_SPEEDING_PER_10PCT = 10;
export const DRIVING_HALF_LIFE_MS = 60_000;

// Forward-axis learning (ARCHITECTURE.md §3, M2 axis_fix)
export const FORWARD_LEARN_MIN_G = 0.08;
export const FORWARD_LEARN_MAX_START_KMH = 8;
export const FORWARD_LEARN_SAMPLES = 40;

// ---------- Driving-event model (1D-CNN, docs/MODELS_AND_TRAINING.md §3) ----------
/** Model input: 2 s at 50 Hz, 6 vehicle-frame channels (ml/driving_events/preprocess.py). */
export const DRIVING_MODEL_FS_HZ = 50;
export const DRIVING_MODEL_WINDOW = 100;
/** Classify once a second (50 % window overlap, as in training). */
export const DRIVING_MODEL_HOP_MS = 1000;
/** Only classify while moving: phone handling at a standstill is not driving. */
export const DRIVING_MODEL_MIN_KMH = 10;
/** A model event needs this class probability (the model's own confidence). */
export const DRIVING_MODEL_MIN_P = 0.8;
/**
 * ...and the car's own acceleration must pass this fraction of the rule threshold (0.24 g for
 * braking), so a model mistake on a smooth road can never raise an event.
 */
export const DRIVING_MODEL_FLOOR_RATIO = 0.6;
/** A rule event of the same kind within this time of a model event is the same event. */
export const DRIVING_MODEL_MATCH_MS = 2000;
/** Wait this long after a model window before deciding (lets a held-back sharp turn arrive). */
export const DRIVING_MODEL_DECIDE_MS = 4000;
/** Model-only events earn this share of a rule event's driving-score points. */
export const DRIVING_MODEL_POINTS_FACTOR = 0.6;
/** Gaps in the motion stream longer than this make a window unusable. */
export const DRIVING_MODEL_MAX_GAP_MS = 200;
/** Average inference time above this switches the model off for the trip. */
export const DRIVING_MODEL_MAX_LATENCY_MS = 60;

// ---------- Rash driving (pattern rule) ----------
export const RASH_WINDOW_MS = 120_000;
/** Harsh events (brake, acceleration, sharp turn, swerve) within the window that make it rash. */
export const RASH_MIN_EVENTS = 3;
/** ...or this many while speeding (a swerve while speeding is rash on its own). */
export const RASH_MIN_EVENTS_SPEEDING = 2;
export const RASH_COOLDOWN_MS = 120_000;
export const POINTS_RASH = 30;

// ---------- Lane weaving (fatigue sign from the motion sensors) ----------
export const WEAVE_MIN_KMH = 40;
/** Lateral acceleration inside ±this is "centred" (hysteresis band between half-swings). */
export const WEAVE_ZERO_BAND_G = 0.05;
/** A half-swing counts when its peak is in [MIN, MAX] g and it lasts [MIN, MAX] ms. */
export const WEAVE_MIN_G = 0.08;
export const WEAVE_MAX_G = 0.4;
export const WEAVE_SWING_MIN_MS = 500;
export const WEAVE_SWING_MAX_MS = 4000;
/** This many consecutive half-swings within the window is one weaving episode. */
export const WEAVE_MIN_SWINGS = 6;
export const WEAVE_WINDOW_MS = 20_000;
export const WEAVE_COOLDOWN_MS = 60_000;
/** Fatigue score from weaving: one episode in 5 min = half of this, two or more = all of it. */
export const F_WEAVE_FULL = 40;

// ---------- Phone use (distraction) ----------
/** Leaving the Sajag screen this long while moving counts as phone use. */
export const PHONE_USE_MIN_MS = 3000;
export const PHONE_USE_MIN_KMH = 10;
/** Longer than this away is not phone use (screen switched off, phone put away). */
export const PHONE_USE_MAX_MS = 5 * 60_000;
/** Fatigue-score floor after phone use (driver-state side), held for this long. */
export const F_PHONE_USE_FLOOR = 50;
export const F_PHONE_USE_HOLD_MS = 30_000;

// ---------- Speeding (§5) ----------
export const SPEEDING_TOLERANCE = 1.1;
export const SPEEDING_HOLD_MS = 5000;
export const SPEEDING_REFRESH_MS = 5000;
/** Ongoing speeding counts as new evidence again (ends an I'M OK cooldown, repeats the cue) this often. */
export const SPEEDING_REMIND_MS = 60_000;
export const GPS_MAX_ACCURACY_M = 20;
export const OSM_LOOKUP_RADIUS_M = 30;
export const OSM_MIN_QUERY_INTERVAL_MS = 15_000;
export const OSM_CACHE_TTL_MS = 30 * 24 * 3600_000;
/** Conservative advisory limits (km/h) when OSM has no maxspeed tag (common in India). */
export const DEFAULT_LIMIT_BY_ROAD_KMH: Record<string, number> = {
  motorway: 100,
  trunk: 80,
  primary: 60,
  secondary: 50,
  tertiary: 50,
  unclassified: 40,
  residential: 30,
  living_street: 20,
  service: 20,
};
export const DEFAULT_LIMIT_KMH = 50;

// ---------- Risk score & agreement (§6) ----------
export const R_MIN_WEIGHT = 0.5;
export const NIGHT_FACTOR = 1.1;
export const NIGHT_START_HOUR = 22;
export const NIGHT_END_HOUR = 6;
export const LONG_TRIP_FACTOR = 1.1;
export const LONG_TRIP_MS = 2 * 3600_000;
export const AGREE_F = 40;
export const AGREE_D = 30;
export const AGREE_WINDOW_MS = 30_000;
export const OVERRIDE_MICROSLEEP_MIN_KMH = 20;
export const OVERRIDE_LOOK_AWAY_MS = 4000;
export const OVERRIDE_LOOK_AWAY_MIN_KMH = 40;

// ---------- Alert ladder (§7) ----------
export const L1_RISK = 40;
export const L2_RISK = 60;
export const L3_RISK_SUSTAINED = 75;
export const L3_RISK_SUSTAINED_MS = 30_000;
export const L3_TWO_L2_WINDOW_MS = 15 * 60_000;
export const L3_THREE_L1_WINDOW_MS = 10 * 60_000;
export const L3_LONG_DRIVE_MS = 2.5 * 3600_000;
export const L3_LONG_DRIVE_F = 40;
/** An L2/L3 alarm with no I'M OK for this long starts the SOS countdown (was 30 s until 6 Dec). */
export const L4_NO_OK_MS = 15_000;
/** This many alarms (L2+) within the window also start the SOS countdown. */
export const L4_ALARMS_COUNT = 3;
export const L4_ALARMS_WINDOW_MS = 5 * 60_000;
export const L4_COUNTDOWN_MS = 10_000;
export const L4_SECOND_MICROSLEEP_WINDOW_MS = 10 * 60_000;
export const IM_OK_COOLDOWN_MS = 2 * 60_000;
export const IM_OK_FORCE_REST_COUNT = 3;
export const IM_OK_FORCE_REST_WINDOW_MS = 20 * 60_000;
export const HYSTERESIS_DROP = 10;
export const HYSTERESIS_HOLD_MS = 10_000;
export const VOICE_REPEAT_COOLDOWN_MS = 60_000;
/** A repeated L1 cue (beep) needs this gap after the last L1 cue, so one moment gives one cue. */
export const L1_REMIND_MIN_GAP_MS = 5000;
/** Spoken "I can't see your face" after this long with no face (moving = above DISTRACTION_MIN_SPEED_KMH). */
export const NO_FACE_WARN_MOVING_MS = 2000;
export const NO_FACE_WARN_PARKED_MS = 3000;
/** Repeat the warning while the face stays missing; parked, stop after a few (driver may have left). */
export const NO_FACE_REPEAT_MS = 15_000;
export const NO_FACE_PARKED_MAX_WARNINGS = 3;
/** The face must be back this long before a new absence counts as a new one (landmark flicker). */
export const NO_FACE_REARM_MS = 1000;
export const PARKED_SPEED_KMH = 5;
export const PARKED_HOLD_MS = 30_000;

// ---------- Tiredness trend: the slow layer (docs/REQUIREMENTS_ALIGNMENT.md) ----------
/** Fatigue signs fade out linearly over this window. */
export const TREND_SIGNS_WINDOW_MS = 30 * 60_000;
export const TREND_SIGN_POINTS: Partial<Record<string, number>> = {
  microsleep: 15,
  head_nod: 8,
  lane_weave: 6,
  long_blink: 4,
  yawn: 4,
};
export const TREND_SIGNS_MAX = 40;
/** Time since the last break: 0 under 1 h, 15 at 2 h, 30 at 3 h and above. */
export const TREND_BREAK_MAX = 30;
/** Body clock (Brake: drivers most often fall asleep 2–6 am and 2–4 pm). */
export const TREND_CLOCK_DEEP = 20; // 02:00–06:00
export const TREND_CLOCK_LATE = 10; // 22:00–02:00
export const TREND_CLOCK_AFTERNOON = 10; // 14:00–16:00
/** Last night's sleep (AAA 2016: 6–7 h ×1.3, 5–6 h ×1.9, 4–5 h ×4.3, < 4 h ×11.5 crash risk). */
export const TREND_SLEEP_POINTS: Record<string, number> = {
  lt4: 35,
  '4to5': 25,
  '5to6': 12,
  '6to7': 5,
  ge7: 0,
};
/** PERCLOS above the driver's normal: points from +MARGIN up to +MARGIN+SPAN over 5 minutes. */
export const TREND_PERCLOS_MAX = 20;
export const TREND_PERCLOS_MARGIN = 0.03;
export const TREND_PERCLOS_SPAN = 0.1;
export const TREND_PERCLOS_WINDOW_MS = 5 * 60_000;
/** Population normal PERCLOS until the driver profile has learned this driver's own. */
export const PERCLOS_NORMAL_DEFAULT = 0.06;
export const TREND_TIRING = 35;
export const TREND_TIRED = 60;
export const TREND_STEP_MS = 1000;
/** Break planning (Brake: a break every two hours). */
export const BREAK_INTERVAL_MS = 2 * 3600_000;
/** Shorter at night (22:00–06:00) or after under 6 hours of sleep. */
export const BREAK_INTERVAL_SHORT_MS = 90 * 60_000;
/** A stop this long counts as a break and resets the time since the last break. */
export const BREAK_MIN_STOP_MS = 10 * 60_000;
export const BREAK_REPEAT_MS = 20 * 60_000;
export const BREAK_SOON_REPEAT_MS = 30 * 60_000;
/** The personal reminder comes this long before the driver usually tires (never before 30 min). */
export const BREAK_PERSONAL_LEAD_MS = 10 * 60_000;
export const BREAK_PERSONAL_MIN_MS = 30 * 60_000;

// ---------- Per-driver learning (driver profile) ----------
/** Trips with less driving than this do not teach the profile (desk tests, false starts). */
export const PROFILE_MIN_TRIP_MS = 3 * 60_000;
/** Running average: trip n counts 1/n until it reaches this floor (from the fifth trip). */
export const PROFILE_MIN_WEIGHT = 0.2;
/** Today's calibration is kept within ±this of the learned eye values once the profile has... */
export const PROFILE_GUARD_RATIO = 0.15;
/** ...this many trips. */
export const PROFILE_GUARD_MIN_TRIPS = 2;
/** Mouth at rest: kept within ± this (MAR units) of the learned value. */
export const PROFILE_GUARD_MAR = 0.05;
/** Normal PERCLOS is learned from the first minutes of trips with no fatigue sign in them. */
export const PROFILE_EARLY_MS = 15 * 60_000;
export const PROFILE_EARLY_MIN_MS = 5 * 60_000;
/** Hour-of-day history fades by this factor per trip, so habits can change. */
export const PROFILE_HOUR_DECAY = 0.95;
/** A risky hour needs this much driving history and twice the driver's usual fatigue rate. */
export const PROFILE_RISKY_MIN_DRIVING_MIN = 20;
export const PROFILE_RISKY_RATE_FACTOR = 2;

// ---------- Engine / performance ----------
export const FUSION_TICK_MS = 100;
export const LOW_FPS = 10;
export const IDLE_FACE_FPS = 5;
export const IDLE_AFTER_STOPPED_MS = 60_000;

// ---------- Trip safety score (§9) ----------
export const SAFETY_PENALTY: Partial<Record<string, number>> = {
  harsh_brake: 2,
  rapid_accel: 2,
  sharp_turn: 2,
  swerve: 3,
  long_blink: 2,
  microsleep: 5,
  rash_driving: 5,
  phone_use: 3,
  lane_weave: 2,
};
export const SAFETY_PENALTY_SPEEDING_MIN = 1;
export const SAFETY_PENALTY_L2 = 3;
export const SAFETY_PENALTY_SOS = 10;
