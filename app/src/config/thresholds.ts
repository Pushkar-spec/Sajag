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
 * - 2026-12-11: phone test: after a microsleep the score stayed at 90 for 30 s and looked
 *   stuck. F_MICROSLEEP_HOLD_MS 30 s -> 10 s (Patil's choice), now counted from when the eyes
 *   reopen (before: from the 2 s detection mark, so a long closure could drop the score while
 *   the eyes were still shut). The alarm is unchanged: the microsleep override still raises L2
 *   at once, and a second microsleep within 10 min still starts the SOS countdown.
 * - 2026-12-11: phone test: the first long eye closure was sometimes only a red screen and a
 *   soft beep. With no GPS speed (indoors, no fix yet) the microsleep override did not apply;
 *   unknown speed now counts as moving for the microsleep override (a known parked speed keeps
 *   the no-siren rule, with a loud wake cue instead). PERCLOS in F is scaled by its face history
 *   until a full PERCLOS_WINDOW_MS exists, so one blink right after calibration no longer beeps.
 * - 2026-12-11: narrow eyes (Patil's question). The closed-eye cut-off is 70 % of the driver's
 *   own open-eye EAR, but a fixed 0.15 floor overrode that for anyone whose open EAR is below
 *   0.214 (at 0.18 the eye counted as shut when only 17 % narrowed, so squinting looked like a
 *   long closure). CALIBRATION_EAR_CLOSED_MIN 0.15 -> 0.10: the floor now only guards against a
 *   broken calibration (a closed eye measures about 0.05 ± 0.05, Soukupová & Čech 2016). From the
 *   5th trip a driver's calibration is also kept within ±15 % of their usual open-eye EAR
 *   (personalization/faceCutoffs.ts). Time limits (long blink, microsleep, look-away) unchanged.
 */

// ---------- Calibration (§1) ----------
export const CALIBRATION_DURATION_MS = 10_000;
export const CALIBRATION_EAR_OPEN_PERCENTILE = 0.8;
export const CALIBRATION_EAR_CLOSED_RATIO = 0.7;
/** Floor for the closed-eye cut-off: guards a broken calibration only (see change log 11 Dec). */
export const CALIBRATION_EAR_CLOSED_MIN = 0.1;
export const CALIBRATION_EAR_CLOSED_MAX = 0.25;
export const CALIBRATION_MIN_FACE_RATIO = 0.7;
export const CALIBRATION_MAX_SPEED_KMH = 2;
/** Std-dev of |accelerationIncludingGravity| above this means the car or phone is moving. */
export const CALIBRATION_MAX_ACC_STD_MS2 = 0.6;
export const CALIBRATION_MIN_FRAMES = 30;

// ---------- Driver recognition and learned calibration (Patil, 11 Dec 2026) ----------
// Face code = 128 numbers from the dlib ResNet face network (face-api.js weights), computed and
// kept on the phone. dlib's own same-person cut-off is 0.6 (99.38 % on LFW); a shared family
// phone uses a stricter 0.55 to recognise and a looser 0.65 to decide the driver has changed, so
// poor light cannot flip a driver back and forth. Starting values: not yet measured on our phones.
/** First part of the 10 s calibration given to recognising the driver. */
export const FACE_ID_RECOGNISE_MS = 2000;
/** If the face model is still loading, recognition may finish this late and still skip the rest. */
export const FACE_ID_RECOGNISE_MAX_MS = 5000;
/** Face codes needed before a recognition decision. */
export const FACE_ID_MIN_CODES = 2;
/** Face-code distance at or below this = the same driver (recognition). */
export const FACE_ID_MATCH_DIST = 0.55;
/** Two stored drivers closer to the face than this gap apart = unsure: calibrate normally. */
export const FACE_ID_AMBIGUOUS_GAP = 0.05;
/**
 * Face-code distance above this from the current driver counts as a different person. Was 0.65;
 * 0.6 (dlib's own cut-off) since Patil's phone test (11 Dec): a swap between two teammates was
 * not detected, and South Asian faces sit closer together on this network than on LFW.
 */
export const FACE_ID_SWITCH_DIST = 0.6;
/** At or below this the face is clearly the current driver (only then is their code updated). */
export const FACE_ID_SAME_DIST = 0.5;
/** Head turned more than this from the calibrated pose: no face code (frontal faces only). */
export const FACE_ID_MAX_POSE_DEG = 15;
/** Trips/codes averaged into a stored face code (later ones keep adapting it slowly). */
export const FACE_ID_MAX_COUNT = 20;
/** Background driver check: head within this of the calibrated pose (wider than for learning). */
export const FACE_ID_CHECK_POSE_DEG = 25;
/** During the trip, check who is driving this often (background, nothing shown). */
export const DRIVER_CHECK_INTERVAL_MS = 12_000;
/** Face gone at least this long (someone may have left the seat): check again quickly. */
export const DRIVER_GAP_MS = 3_000;
/** Quick re-check interval after a face gap or a first "different person" result. */
export const DRIVER_RECHECK_MS = 2_000;
/** Quick re-checks stop this long after the face came back (unless a check said "different"). */
export const DRIVER_SUSPECT_MS = 20_000;
/** Consecutive "different person" checks needed before the driver is switched (≈ 4 s after a seat change). */
export const DRIVER_SWITCH_CONFIRMATIONS = 2;
/** A new driver's calibration is refined from each window of this length… */
export const CAL_REFINE_WINDOW_MS = 300_000;
/** …until this much driving has been learned. */
export const CAL_REFINE_MAX_MS = 3_600_000;
/** A window needs this many frontal face frames to be used. */
export const CAL_REFINE_MIN_FRAMES = 300;
/** Weight of the 10 s calibration in the running average, as if it were this much driving. */
export const CAL_REFINE_CAL_WEIGHT_MS = 300_000;
/** The learned open-eye EAR stays within ±this share of the first calibration… */
export const CAL_REFINE_EAR_BAND = 0.15;
/** …and the resting mouth ratio within ±this. Drowsy windows (warnings) are never learned. */
export const CAL_REFINE_MAR_BAND = 0.05;

// ---------- Face episodes (§3) ----------
// Human reference (SCORING_AND_ALERTS.md §3, checked 11 Dec 2026): a normal blink lasts
// 100–400 ms; sleepiness studies call blinks > 250–500 ms "long"; Euro NCAP defines a microsleep
// as a 1–2 s eye closure and sleep as ≥ 3 s. Camera-measured closures are noisier, and shorter
// values multiplied false alarms in simulation (500 ms long blink: 1.5 → 10 alarms/h; 1 s
// microsleep: 69/h), so these stay at the conservative end.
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
export const F_MICROSLEEP_HOLD_MS = 10_000;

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
/** Speed-change braking / acceleration (pipeline/speed/speedChange.ts): window and repeat gap. */
export const SPEED_CHANGE_MIN_MS = 300;
export const SPEED_CHANGE_MAX_MS = 2500;
export const SPEED_CHANGE_COOLDOWN_MS = 3000;
/** A motion-sensor event of the same type this recently: the speed-change one is a duplicate. */
export const SPEED_CHANGE_DEDUP_MS = 4000;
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

// ---------- Speed gate for warnings (Patil, 12 Dec 2026) ----------
// Head nod, looking away, yawn, face lost, fatigue and risk warnings (and the "I can't see your
// face" voice) only at or above WARN_MIN_SPEED_KMH. Eye closures (long blink >= 1 s, eyes shut
// >= 3 s) and driving events already from WARN_EYES_MIN_SPEED_KMH (the car is rolling). Unknown
// speed (no GPS fix and no demo speed) counts as stopped: no warnings. Scores are still computed.
export const WARN_MIN_SPEED_KMH = 20;
export const WARN_EYES_MIN_SPEED_KMH = 1;

// ---------- Five warning modes (Patil, 11 Dec 2026; alerts/warningModes.ts) ----------
// The ladder above still scores and records levels; these modes decide what the driver sees
// and hears. Product decisions, not validated thresholds.
/** Mid warning (screen + 2 beeps): eyes closed this long (microsleep starts, Patil: 1–3 s). */
export const WARN_MID_CLOSED_MS = 1000;
/** High warning (screen + continuous siren): eyes closed this long ("long sleep"). */
export const WARN_HIGH_CLOSED_MS = 3000;
/** High warning with no response this long (eyes still shut, no I'M OK) starts the SOS countdown. */
export const WARN_SOS_AFTER_HIGH_MS = 15_000;
/** Eyes seen open this long (after the closure has ended) stops a high warning or SOS. */
export const WARN_CLEAR_OPEN_MS = 700;
/** How long a low / mid warning stays on screen. */
export const WARN_SHOW_MS = 5000;
/** How long a driving-fatigue warning stays on screen, and the gap before its beep repeats. */
export const WARN_FATIGUE_SHOW_MS = 10_000;
export const WARN_FATIGUE_REPEAT_MS = 60_000;
/** Two mid warnings closer than this share one double beep. */
export const WARN_MID_MIN_GAP_MS = 1500;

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
};
export const SAFETY_PENALTY_SPEEDING_MIN = 1;
export const SAFETY_PENALTY_L2 = 3;
export const SAFETY_PENALTY_SOS = 10;
