# Sajag: Advanced Driver Intelligence (beta)

Implementation notes for [`specs/ADVANCED_DRIVER_INTELLIGENCE_SPEC.md`](specs/ADVANCED_DRIVER_INTELLIGENCE_SPEC.md) (v1.0, 10 Dec 2026). That spec is the requirement; this file records what was built, the decisions taken, and what is **not** yet known.

> **Status (11 Dec 2026):** the four features are **always on** (Patil, 11 Dec: no switches in Settings; `resolveFlags` ignores stored switches, and a feature that throws is still switched off for that trip). Drivers are recognised automatically from face proportions (D-11). Earlier: four feature flags, all off by default. Unit, scenario and engine-integration tests pass, and a simulation evaluation on 100 held-out simulated drivers is in [`evaluation/advanced_intelligence_sim.md`](evaluation/advanced_intelligence_sim.md) (trend: 86/100 fatiguing drivers warned a median 3.1 min before severe fatigue, 0 warnings in 66.7 h of alert driving; baseline: 1/100 false insights, 94/100 drowsier trips flagged; about 1 µs added per frame). **None of this is validated on real driving data.** Present simulation figures only as simulation figures.

## 1. What exists

| Capability | Flag | Code | What it does | What it can never do |
| :--- | :--- | :--- | :--- | :--- |
| Personal baseline | `personalizedBaseline` | `app/src/personalization/` | Opt-in, per local driver profile. Learns median / MAD / p10 / p90 of open-eye EAR, normal blink length, neutral head pose, head-movement variability, gentle braking / acceleration / cornering and trip length, from gated samples only. Trip summary says what was different from the driver's usual pattern. | Change a time limit, a safety override, the risk score or the ladder (since 11 Dec it keeps each calibration near the driver's usual eye and mouth size, see D-03); learn from replays, long blinks, episodes, a remounted phone or an unconfirmed driver; leave the phone. |
| Fatigue trend | `fatigueTrendPrediction` | `app/src/fatigue/` | Every 5 s compares the last 5 min with the 10 min before (PERCLOS, long-blink rate, blink length, yawn rate, nod rate, F slope). Hysteresis state machine `insufficient_data → stable → worsening → persistent`. On `worsening` / `persistent` it asks for one calm voice prompt ("Your fatigue indicators have been increasing...") at most every 10 min. | Raise L2/L3/L4, change R, delay the microsleep / PERCLOS rules, claim a prediction or a diagnosis. |
| Context | `contextAwareRisk` | `app/src/context/` | Builds a `DrivingContext` where every value has source, age, confidence and validity (clock, gap-aware continuous driving, GPS speed, OSM road class and limit, camera brightness, weather = always unknown). Applies the **existing** night and long-trip factors once, with reasons, and explains the rest. | Lower risk; add a new multiplier (none is enabled); treat missing data as safe ("no OSM limit" ≠ "no limit", "no weather" ≠ "clear"). |
| Adaptive alert delivery | `adaptiveAlertDelivery` | `app/src/alerts/alertPolicy.ts`, `alertHistory.ts`, `alertCapabilities.ts` | Separates the risk decision (ladder) from delivery. L1 and the trend prompt follow the driver's preferences (voice on/off, vibration on/off) with a vibration fallback when sound is unavailable. Records delivery outcomes locally (one alert instance per episode; escalation stays in the instance; I'M OK acknowledges the active record). | Change a level; soften L2 (alarm), L3 (rest) or L4 (SOS countdown); learn automatically from outcomes. |

Integration is in one place: `app/src/intelligence/IntelligenceHub.ts`, called by `Engine` **after** its detectors. Every hub call is wrapped: a capability that throws is switched off for the rest of the trip (counted in diagnostics) and the Engine continues with its existing behaviour.

## 2. Safety contract (tested)

`app/src/intelligence/__tests__/integration.test.ts` runs the real Engine with each flag on and off and checks that:

- the alert **level timeline and risk values are identical** with any combination of flags on (microsleeps, I'M OK, night clock, 22-minute gradual-fatigue scenario);
- a microsleep at 50 km/h still reaches L2 within 2.3 s while the trend has no data;
- the trend prompt is only spoken at L0/L1 and never accompanies a level change;
- a capability that throws is switched off and the engine output is unchanged;
- a replay never learns; an unconfirmed driver's trip is excluded;
- nothing from the layer appears in synced events or the trip summary.

The 97 tests that existed on `main` pass unchanged.

## 3. Decisions (spec §16)

| ID | Decision | Built as |
| :--- | :--- | :--- |
| D-01 | Baseline opt-in | Yes: creating a local driver profile in Settings is the opt-in. |
| D-02 | Cloud-synced | No. Stores `personal_baselines`, `trip_intelligence`, `alert_history` are local only; no backend change. |
| D-03 | Baseline changes thresholds | Spec: no. **Since 11 Dec (Patil's choice): only the eye-shut and yawn measurement cut-offs**, never a time limit or override. From the 5th stored calibration, a new calibration is kept within ±15 % (open-eye EAR) / ±0.05 (resting mouth) of the driver's usual (`personalization/faceCutoffs.ts`). The generic closed-eye floor dropped 0.15 → 0.10 so narrow eyes are judged by their own size from the first trip. See SCORING_AND_ALERTS §1. |
| D-04 | Trips before active | `minEligibleTrips = 5` per metric (provisional from 2); configurable. |
| D-05 | Trend affects R | No. Soft prompt only. |
| D-06 | Weather affects risk | No. Always unknown. |
| D-07 | Context reduces risk | No. Combined multiplier ≥ 1, enforced in `riskScoreWithMultiplier`. |
| D-08 | Personalised L1 channels | Yes, within safe constraints. |
| D-09 | L2+ can be disabled | No. |
| D-10 | Dashboard gets baseline | No. |
| D-11 | Multiple drivers | Since 11 Dec (Patil's choice): recognised automatically from **face proportions** measured during calibration (`personalization/faceSignature.ts`: 13 ratios of rigid-landmark distances over the outer-eye distance, median of the near-frontal calibration frames; numbers only, no image or embedding, stays on the phone). Mean abs log-ratio ≤ 0.03 = same driver; a known face loads its profile, the first face for a profile without one enrols it, a new face creates "Driver N". The drive screen shows who was recognised with **Not me** (another driver, new driver, or don't learn this trip). The threshold is a starting value, **not validated on real faces** (tested on synthetic faces only: pose, scale and jitter invariance); the debug panel shows the nearest-face distance for tuning. Before 11 Dec: "Who is driving?" at Start. |
| D-12 | Vehicle / mount change | A lasting (≥ 10 s) change of gravity direction > 20° during a trip excludes the trip; a mount different from the learned one restarts the motion metrics. |
| D-13 | Face recognition, known drivers skip calibration, driver change during a trip | Since 11 Dec evening (Patil's request; mid-trip switch reworked the same night after his phone test missed a swap). **Face code:** face-api.js FaceRecognitionNet (dlib ResNet-34 weights, MIT, 128 numbers per face, 6.4 MB: over the 5 MB model budget, accepted as an exception because nothing smaller recognises faces this well), re-implemented on the app's TensorFlow.js core (`pipeline/face/FaceIdModel.ts`); output checked against face-api.js on CPU and WebGL (max difference 0.0002). Weights downloaded by `scripts/fetch-models.mjs`, pinned by SHA-256. The code is kept only in the driver profile on the phone; never uploaded. **Start:** the first 2 s of the calibration screen ("Recognising driver…") take up to 8 face codes; a driver matched by code (distance ≤ 0.55, no other driver within 0.05) who has a saved calibration starts at once with their saved eye and mouth values and today's head pose and phone mount. Waits up to 5 s for the model; a new, unsure or proportions-only match does the full 10 s calibration. **Learning:** a driver's first calibration becomes their saved calibration; every 5 min of driving refines it (80th-percentile open-eye EAR, median mouth, frontal frames only, 50/50 with the calibration the first time) until 1 h is learned, kept within ±15 % EAR / ±0.05 MAR of the first calibration, and a 5-minute window with any warning above "low" is never learned (drowsy eyes must not become "normal"). **During the trip:** every 12 s the face is compared with the current driver; when the face comes back after being gone 3 s or more (a seat change), it is checked every 2 s for 20 s. "Different" = code distance > 0.6, or clearly closer to another stored driver (≤ 0.55 and 0.05 nearer), or proportions > 0.06 without a code; "same" = code distance ≤ 0.5 (only then is the trip's code updated, so a new face is never averaged in); in between = unsure. Head within 25° of the calibrated pose. Two "different" checks in a row (~4 s after a seat change) switch the driver silently; frames from before the gap are dropped so the new calibration uses only the new driver: the previous driver's data is saved, a known driver's saved calibration is loaded, a new face gets a new profile calibrated from the last 10 s of frames. **A shared trip is split per driver** (since 12 Dec): at each change the outgoing driver's part of the trip (if at least 2 min) is learned into their own profile and saved at once with their face code and calibration; the new driver's samples, fatigue trend and calibration start from zero (frames from before their face was first seen are dropped); a new driver is saved with their face code immediately; a returning driver is matched to the nearest stored driver within 0.6 (no duplicate "Driver N"); the last driver's part is learned at trip end. The trip record and insights belong to the last driver. **After every trip:** face code, proportions, calibration history and saved calibration are updated. Thresholds in `config/thresholds.ts` (`FACE_ID_*`, `DRIVER_*`, `CAL_REFINE_*`). **Not validated on real faces or phones**; the debug panel shows match and check distances for tuning. |

### Notes where the spec and the existing system had to be reconciled

- **`maxRiskMultiplier = 1.15` vs the existing factors.** Night (1.10) × long trip (1.10) = 1.21 already. Phase 3's exit criterion is "existing behaviour identical", so the cap applies only to new (phase-2) modifiers; the existing factors are reproduced exactly (`fusion/scores.ts` is the single definition).
- **Continuous driving.** With context on, the long-trip factor uses gap-aware driving time (a GPS gap > 60 s is not counted). The ladder's own L3 long-drive rule is unchanged.
- **Trend events.** No new synced event type (the backend's strict schema would reject it). Trend transitions are stored in the local `trip_intelligence` record and in the replay `report.json` (`trend` array) for evaluation.
- **Lighting** comes from the mean brightness of a 16×12 thumbnail every 5 s. Phone cameras auto-expose, so it is always low confidence and explanation only.
- **IndexedDB v3** migration is additive; if a stored baseline fails validation it is ignored and safety monitoring is unaffected.

## 4. How to try it

1. Nothing to switch on: the features are always on. Home → Settings → *Drivers on this phone* lists the recognised drivers (delete one to erase what was learned).
2. Personal baseline: the first trip creates *Driver 1*; a new face creates the next driver. It shows *Learning* until about 5 eligible trips (good calibration, not a replay, phone not remounted).
3. Turn on *Show debug values*: the drive screen shows baseline status, trend status / score / coverage, the context multiplier and its inputs, and any capability errors.
4. Trip summary: *Sajag insights (beta)* shows the personal comparison (when active), the trend outcome and the context used.

For a demo, the trend needs **about 10 minutes** of face data before it can say anything (by default); use a long replay, or shorten it under *Settings → Learning times*.

### Learning times (Settings, since 11 Dec, Patil's request)

`app/src/config/learning.ts`, set in *Settings → Learning times*, applied at the start of each trip. Defaults are the values above. None of them changes an alarm limit, a safety override or the ladder.

| Setting | Choices | Default | What it changes |
| :-- | :-- | :-- | :-- |
| Fatigue trend starts after | 2, 4, 6, 8, 10 min | 10 | The two halves the trend compares (recent half vs the half before; the span kept is 1.5 × this) |
| Gap between trend reminders | 2, 5, 10 min | 10 | Least time between two spoken trend prompts |
| Trips before a driver's profile is used | 1–5 | 5 | Trips before a metric is trusted (provisional from min(2, this)); read when used, so it applies to stored profiles at once |
| Trips before eye and yawn memory is used | 1–5 | 5 | Stored calibrations before `faceCutoffs` keeps a new one near the usual |

Simulation, 11 Dec (60 alert + 60 tiring drivers per row, held-out seeds; simulated faces only):

| Trend starts after | Spoken warnings per hour, alert drivers | Tiring drivers warned before severe | Median lead |
| :-- | :-- | :-- | :-- |
| 10 min | 0.08 | 51/60 | 3.1 min |
| 8 min | 0.05 | 49/60 | 2.5 min |
| 6 min | 0.00 | 48/60 | 2.3 min |
| 4 min | 0.03 | 45/60 | 2.3 min |
| 2 min | 0.00 | 15/60 | 1.9 min |

Shorter windows do not add false warnings here (the count tests scale with the window), but they see too little change to catch a slow rise: 2 min is for a demo only. Trusting a profile after 1, 2, 3 or 5 trips gave 1–2/40 false insights and 37–40/40 drowsier trips flagged, but the simulator's day-to-day variation is mild (EAR ±3 %, blink length ±10 %), so on real drivers fewer trips will mean more false insights than this.

## 5. Not done / open

- Thresholds were tuned on simulated drivers only. Spec Phase 5 on real labelled replays (lead time, false warnings per hour, battery on a phone) has not been run.
- `scripts/evaluate_replay.py` does not yet compute trend lead time from the new `trend` array.
- Hindi `trend_rest` text needs review by a native speaker; Kannada falls back to English as before.
- Swift / iOS TrueDepth branch is separate and untouched.
- No backend endpoint (spec §9.2 says to add one only after a consent and minimisation review).
