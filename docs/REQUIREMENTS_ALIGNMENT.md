# Sajag vs the Focus Area 03 problem statement

> **Problem statement (IITB Hackathon, Focus Area 03: Driver Behavior Monitoring & Fatigue Detection)**
> 1. Identify driver drowsiness, distraction, and signs of fatigue using cameras, sensors, or AI models.
> 2. Develop real-time driver alerts and preventive safety interventions.
> 3. Detect risky driving patterns such as harsh braking, rapid acceleration, speeding, and rash driving.

This page maps each requirement to what Sajag does, where it lives in the code and how to check
it. Hard-coded, explainable rules are used wherever data is too thin to train a model; every
number is in `app/src/config/thresholds.ts` (phone) or `backend/app/services/profile.py`
(dashboard). The plan this implements (6 Dec): Claude Doc "Sajag: problem-statement gap
analysis and plan".

## 1. Drowsiness, distraction and fatigue (cameras, sensors, AI models)

| Sign | How it is detected | Code |
| :--- | :--- | :--- |
| Eyes closing, long blinks, microsleep, PERCLOS | MediaPipe face mesh EAR vs a personal threshold; on-phone eye-state CNN as a veto-only second opinion | `pipeline/face/*`, `SCORING_AND_ALERTS.md` §2–3 |
| Yawning | MAR vs personal baseline | `pipeline/face/*` |
| Head nod, looking away, face missing | Head pose (pitch / yaw) and face-lost timers | `pipeline/face/*` |
| **Phone use while moving** (new) | Sajag's screen left (app hidden) for 3 s to 5 min at ≥ 10 km/h. Fatigue score F gets a floor of 50 for 30 s; own voice line | `engine/DriveSession.ts` (visibility), `Engine.phoneUse`, `scores.ts` |
| **Lane weaving** (new, sensors only) | ≥ 6 alternating lateral swings of 0.08–0.4 g, 0.5–4 s each, within 20 s at ≥ 40 km/h. Counts as a fatigue sign: F ≥ 20 per weave in 5 min (40 at two) | `pipeline/motion/weave.ts` |
| **Tiredness trend** (new, slow layer) | 0–100 over the whole trip: fatigue signs in the last 30 min (fading) + time since break + body clock (2–6 am, 10 pm–2 am, 2–4 pm) + reported sleep + PERCLOS above the driver's normal | `fusion/tiredness.ts` |

The fast alarm ladder (F, D, R, agreement rule, safety overrides) is unchanged; see
`SCORING_AND_ALERTS.md`. The tiredness trend is a separate, slower view that never sounds the
siren.

## 2. Real-time alerts and preventive interventions

| Intervention | Rule | Code |
| :--- | :--- | :--- |
| Alarm ladder L1 → L4 (voice, beep, siren, SOS countdown) | Unchanged (`SCORING_AND_ALERTS.md` §7) | `alerts/*` |
| **Pre-trip sleep check** | Home asks hours slept (5 bands, optional, valid 16 h). Under 5 h adds 25–35 trend points and a spoken notice at the start (AAA Foundation 2016: about 4× crash risk under 5 h) | `ui/Home.tsx`, `tiredness.ts` |
| **Break reminders** | Every 2 h of driving (90 min at night or after under 6 h of sleep); trend ≥ 35 → "plan a break in 15 min", ≥ 60 → "stop at the next safe place". Repeats every 20 min; a 10-min stop counts as a break. Chime + voice only, skipped while a level-2+ alarm is active | `tiredness.ts`, `AlertManager.ts` |
| **Personal reminder** | 10 min before the driver's learned "usually tires after N min" (needs ≥ 30 min) | `tiredness.ts`, `profile/driverProfile.ts` |
| **Risky-hour notice** | At the start of a trip in one of the driver's learned risky hours | same |
| Live tiredness chip | "Fresh / Getting tired / Tired: take a break", driving minutes and minutes to the next break | `ui/DriveScreen.tsx` |
| Trip summary coaching | Tip for the top reason, tiredness peak, "compared with your usual" rows | `ui/SummaryScreen.tsx`, `fusion/tripSummary.ts` |
| Fleet / family coaching | Up to three plain-language coaching lines per driver | `backend/app/services/profile.py` |

## 3. Risky driving patterns

| Pattern | Rule (vehicle frame, after axis fix and 5 Hz low-pass) | Code |
| :--- | :--- | :--- |
| Harsh braking, rapid acceleration, sharp turn, swerve | g-force rules (`a_fwd < −0.4 g`, `> +0.3 g`, `|a_lat| > 0.4 g`) | `pipeline/motion/*` |
| **Driving 1D-CNN next to the rules** (new) | 2 s windows, 1 s hop, ≥ 10 km/h. A window counts when p ≥ 0.8 and its peak is at least 60 % of the rule threshold. A rule event the model also sees within ±2 s is marked "confirmed by both"; a model-only event adds 60 % of the rule's points. The rules always count, so a missing, failed or slow model (> 60 ms) leaves the app on rules alone | `pipeline/motion/DrivingEventModel.ts`, `modelEvents.ts`, `modelWindow.ts` |
| Speeding | GPS speed > OSM limit × 1.10 for ≥ 5 s | unchanged |
| **Rash driving** (new) | ≥ 3 harsh events within 2 min, or ≥ 2 while speeding, or a swerve while speeding. 30 points, 2-min cooldown | `pipeline/motion/rash.ts` |

Driving events alone stay capped at L1 (a voice cue), as before; the higher alarms still need
fatigue or agreement.

## 4. Per-driver learning

Everything is learned **on the phone** from numbers the app already computes (no video, no
images). After each trip with ≥ 3 min of driving the profile is updated with an exponential
moving average (weight `max(0.2, 1/n)`), saved in IndexedDB, and, if the driver linked a family
or fleet, uploaded as numbers (`PUT /api/v1/devices/me/profile`, best effort).

| Learned | Used for |
| :--- | :--- |
| Eye-open level, eye-closed threshold, mouth at rest (good calibrations only) | From the 3rd trip, today's calibration is kept within ±15 % (EAR) / ±0.05 (MAR) of the learned values, so a bad calibration cannot make the alarms too loose or too jumpy |
| Normal PERCLOS (first 15 min of trips with no fatigue sign) | The tiredness trend only counts PERCLOS above this driver's normal |
| "Usually starts to tire after N min" | Personal break reminder 10 min earlier |
| Fatigue signs and driving minutes by hour of day | Risky hours: ≥ 20 min of driving, ≥ 2 signs and at least twice the rest of the day's rate (with ≥ 20 min of driving to compare with) |
| Harsh events, speeding minutes, distractions, fatigue signs per hour; usual safety score | "Compared with your usual" on the trip summary |

Never relaxed by learning: the microsleep (eyes closed 2 s at > 20 km/h) and look-away (4 s at
> 40 km/h) safety overrides. Home → "What Sajag learned" shows the profile and has a "Forget
what Sajag learned" button.

The dashboard computes its own profile from synced trips and events
(`GET /api/v1/drivers/{id}/profile`): habits per 100 km and per hour, tiredness signs per hour
of driving by hour of day (India time) with risky hours highlighted, the safety trend (last 5
trips vs the 5 before, ±3 points), the top risks, coaching lines, and the phone's learned
profile when it has been uploaded.

## 5. Compatibility and rollout

- The API from before this change rejects unknown event types (strict schemas). The app sends
  the new types (`rash_driving`, `phone_use`, `lane_weave`, `break_reminder`) in their own
  batches, keeps SOS reasons to the original types, closes a trip again without the new counts
  if the summary is rejected, and ignores a failed profile upload. Old phones keep working with
  the new API.
- The new table `driver_profiles` is created by `create_all` on start-up (additive).
- Production stays on the previous build until the team's phone re-test passes.

## 6. How to check

- Unit and engine tests: `cd app && npm test` (driving model golden outputs, fusion with the
  model, rash / weave / phone use, tiredness trend, profile learning, old-API sync).
- Backend: `cd backend && pytest -q` (`tests/test_profile.py`).
- On the phone (debug panel on): "driving AI ready" with its latency; brake hard three times
  within 2 min → "Rash driving" voice line; switch to another app for 5 s while moving
  (simulated 50 km/h) → "Please don't use the phone while driving"; pick "4–5 h" sleep → spoken
  notice at the start and the tiredness chip starts at "Getting tired" sooner.
- Not yet tested on real roads: the weaving thresholds and the model's 0.8 cut-off need a
  passenger-held test drive to tune.
