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
 * - 2026-12-10: iPhone TrueDepth (ARKit) face source added (TD_*). Durations, windows and head
 *   pose limits are shared with the camera path; only the eye / jaw cut-offs differ, and those
 *   are per driver from a guided calibration. NOT validated on recorded drives yet.
 * - 2026-12-11: device test: TrueDepth eye closure unreliable in dim light. Added a 3-frame
 *   median, an open level that follows the light (30 s rolling median, capped) and hysteresis
 *   (TD_EYE_*, TD_BASELINE_*); ARKit events now at 60 Hz.
 * - 2026-12-11 (evening): device test: still not accurate in low (not dark) light. Eye decision
 *   is now per eye: each eye's closed level follows the size of the driver's natural blinks
 *   (dim light squeezes ARKit's range), the two eyes are weighted by how cleanly they follow
 *   blinks versus their noise, and the smoothing grows with the measured noise (TD_RANGE_*,
 *   TD_BLINK_*, TD_NOISE_*, TD_EYE_MEDIAN_MAX_MS). The previous logic stays selectable
 *   ('simple'). Glance guard: while ARKit's gaze-down value is raised, the closed level may not
 *   follow the squeeze as far (TD_LOOK_DOWN_*), so a dashboard glance in very dim light is not
 *   read as closed eyes. Optional night camera mode and screen face light (TD_NIGHT_*,
 *   TD_FACE_LIGHT_*). All checked in simulation only.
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

// ---------- iPhone TrueDepth / ARKit face source (docs/IPHONE_TRUEDEPTH.md) ----------
// ARKit blend shapes are 0–1 coefficients, not EAR / MAR, so the EAR / MAR cut-offs above do not
// apply. Every duration, window and head-pose limit above (LONG_BLINK_MS, MICROSLEEP_MS,
// PERCLOS_WINDOW_MS, YAWN_HOLD_MS, HEAD_NOD_*, LOOK_AWAY_*, ...) is reused unchanged.
/**
 * Eye counts as closed when it is at least this fraction of the way from the driver's own open
 * level to their own closed level (both measured in calibration). 0.8 is the standard PERCLOS
 * "P80" definition (eyelid ≥ 80 % closed). It is a definition, not a value validated on ARKit.
 */
export const TD_EYE_CLOSED_FRACTION = 0.8;
/**
 * Yawning when jawOpen is at least this fraction of the way from the driver's neutral jaw to
 * their deliberate wide-open jaw: the midpoint between the two measured levels. PROVISIONAL,
 * not validated; YAWN_HOLD_MS (2 s) still has to pass, so talking does not count.
 */
export const TD_YAWN_FRACTION = 0.5;
/** Guided calibration steps after the 10 s look-ahead: eyes closed, then mouth wide open. */
export const TD_CALIB_STEP_MS = 5000;
/** Samples before this point of a step are ignored (spoken instruction + reaction time). */
export const TD_CALIB_STEP_SETTLE_MS = 2500;
/** A guided step needs at least this many tracked frames after settling. */
export const TD_CALIB_MIN_STEP_FRAMES = 15;
/** Plugin event rate requested from ARKit: its full face-tracking rate (was 30 until 11 Dec). */
export const TD_MAX_RATE_HZ = 60;
/**
 * Low-light conditioning of the TrueDepth eye signal (pipeline/face/tdEye.ts), added 11 Dec after
 * the device test showed noisy eyeBlink values in dim light. Signal-processing settings, not
 * validated detection thresholds; tune them from night-test logs.
 */
/** Median of this many frames removes one-frame spikes (3 frames ≈ 33 ms at 60 Hz). */
export const TD_EYE_MEDIAN_FRAMES = 3;
/** The open-eye level follows the light: median of the last 30 s of tracked frames... */
export const TD_BASELINE_WINDOW_MS = 30_000;
/** ...recomputed once a second. */
export const TD_BASELINE_UPDATE_MS = 1000;
/** It may rise at most halfway from the calibrated open to the calibrated closed level. */
export const TD_BASELINE_MAX_SHIFT = 0.5;
/** Hysteresis: once closed (P80), the eye counts as open again only below this fraction. */
export const TD_EYE_REOPEN_FRACTION = 0.5;
/**
 * Round 2 (11 Dec evening), adaptive eye decision (pipeline/face/tdEye.ts). Also signal-processing
 * settings, not validated detection thresholds: the P80 cut-off and hysteresis above still decide.
 * All "noise" values are fractions of the driver's own open-to-closed span.
 */
/** Noise is measured on open-eye frames over the last 2 s (robust MAD), refreshed every 250 ms. */
export const TD_NOISE_WINDOW_MS = 2000;
export const TD_NOISE_UPDATE_MS = 250;
/** Noise assumed per eye before any is measured (old profiles without per-eye calibration). */
export const TD_NOISE_DEFAULT = 0.1;
/** Smoothing grows until the remaining noise is about this (the P80 cut-off is then 10 σ away)... */
export const TD_EYE_NOISE_TARGET = 0.08;
/** ...but the running median never spans more than this, so 1 s / 2 s episode rules stay on time. */
export const TD_EYE_MEDIAN_MAX_MS = 300;
/** A noise floor for the eye weights, so a near-silent (possibly stuck) eye cannot take over. */
export const TD_EYE_NOISE_FLOOR = 0.03;
/** Each usable eye keeps at least this share of the combined value. */
export const TD_EYE_MIN_SHARE = 0.1;
/**
 * Natural blinks (used to follow the current range and to check each eye responds): a combined
 * excursion, in units of the calibrated span, above max(TD_BLINK_CANDIDATE_MIN,
 * TD_BLINK_CANDIDATE_SIGMAS × noise), at least 2 frames long and at most TD_BLINK_SAMPLE_MAX_MS
 * (longer ones may be glances, not blinks). Blink sizes only update the range while that level is
 * at most TD_BLINK_RANGE_MAX_LEVEL: in heavier noise blinks cannot be told from noise, so the range
 * stays where it was.
 */
export const TD_BLINK_CANDIDATE_MIN = 0.25;
export const TD_BLINK_CANDIDATE_SIGMAS = 4;
export const TD_BLINK_RANGE_MAX_LEVEL = 0.5;
export const TD_BLINK_SAMPLE_MAX_MS = 500;
/** Median of the last 7 natural blinks per eye; estimates need at least 3. */
export const TD_BLINK_SAMPLES = 7;
export const TD_BLINK_MIN_SAMPLES = 3;
/**
 * A natural blink must start from the open level (combined value below this just before it), so
 * that while the open level is still catching up with a light change, drift is not taken for blinks.
 */
export const TD_BLINK_PRE_MAX = 0.2;
/** An eye's blink size only counts if it moved at least this share of the other eye's movement. */
export const TD_BLINK_MIN_RESPONSE = 0.5;
/** After a blink, skip this long before measuring noise again (the eyelid is still settling). */
export const TD_BLINK_QUIET_MS = 150;
/**
 * The closed level may follow smaller natural blinks down to this fraction of the calibrated
 * open-to-closed span above the current open level; it never rises above the calibrated level.
 * Simulation (11 Dec): 0.4 keeps closures found when dim light squeezes the range to 40 %, 0.5
 * misses some of them; but at 0.4 a long look down at the dashboard can then read like a closed
 * eye, so the glance guard below raises this floor while ARKit reports a downward gaze.
 */
export const TD_RANGE_MIN_SCALE = 0.4;
/**
 * Glance guard. The upper eyelid follows the eye when you look down, so a glance at the
 * dashboard raises eyeBlink as well. While ARKit's gaze value (mean of eyeLookDownLeft/Right,
 * 3-frame median) is at least TD_LOOK_DOWN_RISE above its own 30 s median (and for
 * TD_LOOK_DOWN_HOLD_MS after, while the lids come back up), the closed level may only fall to
 * TD_RANGE_MIN_SCALE_LOOKING_DOWN of the span. The guard never changes while the eyes are judged
 * closed, so a closure already found is never cut short by a gaze reading. It only matters when
 * the range is squeezed below that floor (very dim light). Engineering guesses checked in
 * simulation only; tune from the night-test log ("look", "lk", "ld" columns).
 */
export const TD_LOOK_DOWN_RISE = 0.2;
export const TD_LOOK_DOWN_HOLD_MS = 300;
export const TD_RANGE_MIN_SCALE_LOOKING_DOWN = 0.5;
/**
 * Display only: remaining noise after smoothing (upper spread plus any offset towards "closed")
 * below GOOD reads "good", below FAIR "fair", else "noisy".
 */
export const TD_EYE_NOISE_GOOD = 0.1;
export const TD_EYE_NOISE_FAIR = 0.2;
/**
 * Adaptive logic's hysteresis: once closed (P80), the eye counts as open again below
 * 0.8 − max(TD_EYE_HYST_MIN, TD_EYE_HYST_SIGMAS × remaining noise), never below
 * TD_EYE_REOPEN_FRACTION. A band sized to the noise stops flicker without latching a droopy
 * (60–70 % closed) eye as "closed" after a blink, which the fixed 0.5 band did.
 */
export const TD_EYE_HYST_MIN = 0.1;
export const TD_EYE_HYST_SIGMAS = 3;
/** Display only: no natural blink seen for this long while tracked = the reading may be stuck. */
export const TD_NO_BLINK_WARN_MS = 30_000;
/**
 * Night camera "auto": during the first 1.5 s of tracking, if the camera's exposure already fills
 * ≥ 90 % of the frame time (it cannot gather more light at this frame rate), switch once to the
 * iPhone's slower face-tracking video format (if it has one) so each frame can expose longer.
 */
export const TD_NIGHT_DECIDE_MS = 1500;
export const TD_NIGHT_EXPOSURE_FILL = 0.9;
/** Screen face light levels (off, low, medium, high): screen brightness and ring width (vw). */
export const TD_FACE_LIGHT_BRIGHTNESS = [0, 0.6, 0.8, 1] as const;
export const TD_FACE_LIGHT_RING_VW = [0, 6, 9, 12] as const;
/**
 * Sign applied to ARKit's face pitch (camera space) so that looking DOWN is negative.
 * Derived from ARKit's axes (docs); verify on the first device test like PITCH_SIGN.
 */
export const TD_PITCH_SIGN = -1;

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
