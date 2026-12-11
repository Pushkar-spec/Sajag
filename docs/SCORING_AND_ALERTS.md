# Sajag: Scoring, Fusion & Alert Logic

This is the safety core of Sajag. It is **deterministic, rule-based and unit-tested**, and it works even if no ML model loads. ML outputs (`p_closed`, `p_yawn`, CNN class) only sharpen the inputs.

All numbers below are **starting defaults** in `app/src/config/thresholds.ts`. Tune them on replay sessions (`DEMO_AND_EVALUATION.md`), and record every change in that file's header with the reason.

---

## 1. Personal Calibration (10 s)

Runs after the phone is mounted, with the car still and the driver looking at the road.

| Measured | How | Used for |
| :--- | :--- | :--- |
| `earOpen` | 80th percentile of EAR over 10 s (ignores normal blinks) | Personal eye-closed threshold |
| `earClosedThreshold` | `clamp(0.70 × earOpen, 0.10, 0.25)` (floor 0.15 until 11 Dec, see below) | Closed-eye test |
| `marClosed` | Median MAR | Yawn threshold |
| `neutralYaw`, `neutralPitch` | Median head pose | Look-away and nod detection |
| `gravityPhone` | Mean of `accelerationIncludingGravity`, normalised | Axis fix (up axis) |
| `eyeModelThreshold` | `max(0.545, 95th percentile of p_closed + 0.05)`; null (model off) if above 0.95 or < 20 model outputs | Eye-state model's personal threshold |

**Quality gates:** face found in ≥ 70% of frames, speed < 2 km/h, accelerometer variance low. Otherwise retry with a voice hint ("Please face the road", "Please stop the car to calibrate"). The forward axis is learned automatically on the first clear acceleration from a stop.

**Narrow and wide eyes (11 Dec 2026, Patil's choice).** EAR is eye height over eye width, so face size and distance cancel out but eye shape does not: narrow eyes have a lower open-eye EAR. The closed-eye cut-off is therefore 70 % of the driver's own open eye. Until 11 Dec a fixed floor of 0.15 overrode that for anyone with an open-eye EAR below 0.214 (at 0.18 an eye narrowed by only 17 % counted as shut, so squinting into the sun looked like a long closure). The floor is now 0.10 and only catches a broken calibration: a closed eye measures about 0.05 ± 0.05 ([Soukupová & Čech 2016](https://vision.fe.uni-lj.si/cvww2016/proceedings/papers/05.pdf)).

**Per-driver memory.** Each recognised driver's calibrations (open-eye EAR, resting mouth) are stored on the phone (last 10). From the 5th trip on, a new calibration is kept within ±15 % of the driver's usual open-eye EAR and ±0.05 of their usual resting mouth, so a setup taken while tired, squinting or glancing down cannot set a wrong cut-off (`app/src/personalization/faceCutoffs.ts`). Correcting the driver mid-trip re-derives the cut-offs for the chosen driver. Replays always use their own calibration. **The time limits (long blink 1 s, microsleep 2 s, look-away 4 s) and the safety overrides are the same for every driver and are never personalised.**

Simulation (40 alert + 40 tiring drivers per row, 30–35 min trips, 11 Dec; simulated faces, not real ones):

| Drivers | Rule | False L1+ per h (alert) | False L2+ per h (alert) | First cue before severe (tiring) |
| :-- | :-- | :-- | :-- | :-- |
| Narrow eyes (open EAR 0.15–0.21) | old floor 0.15 | 94.6 | 165 | 0 min (alarms from the start) |
| Narrow eyes | 70 % of own eye | 9.0 | 11.5 | 6.4 min |
| Usual eyes (0.24–0.34) | old and new (identical) | 3.5 | 1.8 | 6.4 min |
| Setup with eyes wide open (×1.3) | no memory | 167 | 291 | — |
| Setup with eyes wide open (×1.3) | memory ±15 % | 40 | 68 | — |

Narrow eyes still give more false alarms than usual eyes: the same landmark jitter is a larger share of a smaller eye. A teammate with narrower eyes should check this on a real phone.

---

## 2. Face Features (per frame)

Landmark indices are MediaPipe Face Landmarker indices.

**Eye Aspect Ratio** for points p1…p6 around one eye:
```
EAR = (|p2 − p6| + |p3 − p5|) / (2 · |p1 − p4|)
right eye: p1..p6 = 33, 160, 158, 133, 153, 144
left eye:  p1..p6 = 362, 385, 387, 263, 373, 380
EAR = mean(left, right)
```

**Mouth Aspect Ratio:**
```
MAR = mean(|82 − 87|, |13 − 14|, |312 − 317|) / |78 − 308|
```

**Head pose:** yaw, pitch and roll in degrees from the facial transformation matrix, minus the calibrated neutral pose.

**Eye closed** for a frame:
- Rules only: `EAR < earClosedThreshold`
- With the eye-state model (calibrated for this driver): the rule decides, the model can only
  veto a borderline closure.
  - `EAR ≥ earClosedThreshold` → open (the model never adds a closure).
  - `EAR < 0.75 × earClosedThreshold` → closed (a clear closure stands, so a model miss can
    never hide a microsleep).
  - otherwise (squint, smile) → closed only if `p_closed ≥ eyeModelThreshold`.
  - The model only votes when the head is near-frontal (|roll| ≤ 20°, |yaw| ≤ 25°, |pitch| ≤ 20°
    from neutral): it was trained on upright eyes. A tilted or dropped head uses EAR alone.

---

## 3. Driver-State Episodes (Module 1)

| Episode | Rule (defaults) | Notes |
| :--- | :--- | :--- |
| Normal blink | Eyes closed < 400 ms | Ignored |
| `long_blink` | Eyes closed ≥ 1000 ms and < 2000 ms | The deck's "long blink 1.8 s" example |
| `microsleep` | Eyes closed ≥ 2000 ms | Safety override (see §6). Includes a **head drop**: see below |
| PERCLOS | % of frames with eyes closed over the last 60 s | Drowsy ≥ 15%, severe ≥ 30% |
| `yawn` | `MAR > marClosed + 0.35` (or `p_yawn > 0.7`) for ≥ 2 s | Counted per 5 min |
| `head_nod` | Pitch drops > 15° below neutral and recovers within 2 s | Counted per 5 min |
| `look_away` | `|yaw| > 30°` or pitch < −25° (looking down at a phone) for ≥ 2 s | Only when speed > 10 km/h |
| `face_lost` | No face for ≥ 2 s | Only when speed > 10 km/h |

**Head drop (phone test, 6 Dec):** a driver nodding off often tips the head sideways or forward
until the camera loses the face. If the face disappears within 0.7 s of eyes that had been closed
for ≥ 0.3 s, or of a head tilt |roll| ≥ 25° or pitch ≤ −25° from neutral, the eyes are treated
as still closed while the face is missing, so the `microsleep` fires 2 s after the eyes closed
(or the face vanished), at any speed. A face lost after an upright, open-eyed frame (turning to a
mirror) stays a `face_lost` distraction.

**Why these numbers (checked 11 Dec 2026 against published data):**

| Human reference | Value | Source | Sajag default |
| :--- | :--- | :--- | :--- |
| Normal blink duration | 100–400 ms (often 100–150 ms) | Harvard BioNumbers BNID 100706 and UCL, via [Wikipedia: Blink](https://en.wikipedia.org/wiki/Blink) | Normal blink < 400 ms |
| Spontaneous blink rate | about 17 per minute at rest (men about 11, women about 19); about 4–5 per minute while reading | Bentivoglio et al. 1997, via Wikipedia; [optoelectronic eyelid study, PubMed 18565090](https://pubmed.ncbi.nlm.nih.gov/18565090/) | Not used as a trigger (varies too much between people) |
| Slow / long blink in sleepiness studies | > 250, > 400 or > 500 ms, depending on the study; "behavioural microsleep" > 500 ms | Review [PMC10108649](https://pmc.ncbi.nlm.nih.gov/articles/PMC10108649/) | `long_blink` ≥ 1000 ms |
| Microsleep | eye closure of 1–2 s; sleep = continued closure ≥ 3 s; warn immediately | [Euro NCAP Safe Driving – Driver Engagement protocol v1.1](https://www.euroncap.com/media/91704/euro-ncap-protocol-safe-driving-driver-engagement-v11.pdf) §1.3.3–1.3.4, §1.4.2 | `microsleep` ≥ 2000 ms (siren at speed) |
| PERCLOS | share of time the eyes are ≥ 80% closed, over 1 min | Dinges et al. 1998 ([FHWA](https://rosap.ntl.bts.gov/view/dot/113)) | 60 s window; drowsy ≥ 15%, severe ≥ 30% |

Sajag measures a closure from the camera (EAR below 70% of the driver's own open-eye value at
15 fps), which reads a blink longer and noisier than an eyelid sensor. A simulation sweep (40 alert
and 40 tiring simulated drivers, 11 Dec) tested the shorter literature values: `long_blink` 500 ms
raised alert-driver alarms (L2+) from 1.5 to 10 per hour; `microsleep` 1.5 s to 33 per hour and
1.0 s to 69 per hour, while the first cue to tiring drivers came only 0–3 min earlier. So the
defaults stay at the conservative end (long blink 1 s, microsleep 2 s = the upper bound of Euro
NCAP's 1–2 s). Retune only with labelled real drives.

**Flicker:** a closure ends only after the eyes have looked open for 0.3 s (its end time is the
first open frame), so landmark jitter on heavy eyelids cannot split one microsleep into blinks.

---

## 4. Fatigue Score F (0–100)

F combines slow fatigue signals with fast distraction signals and takes the higher one.

```
perclos_n = min(1, PERCLOS_60s / 0.30)
blink_n   = min(1, long_blinks_5min / 3)
yawn_n    = min(1, yawns_5min / 3)
nod_n     = min(1, nods_5min / 2)

fatigue     = 100 · (0.45·perclos_n + 0.20·blink_n + 0.20·yawn_n + 0.15·nod_n)
distraction = 0 if no look_away / face_lost
            = 50 at 2 s, rising linearly to 90 at 4 s

F = max(fatigue, distraction)
F = max(F, 90) while a microsleep lasts and for 10 s after the eyes reopen
    (until 11 Dec 2026: 30 s from the 2 s detection mark)
```

---

## 5. Driving Score D (0–100, Module 2)

Vehicle-frame acceleration in g after the axis fix and a 5 Hz low-pass filter. Each event must hold for ≥ 300 ms.

| Event | Rule (from the deck) | Points added | CNN role |
| :--- | :--- | :--- | :--- |
| `harsh_brake` | `a_fwd < −0.4 g` | 25 × s | Rejects pothole / speed-breaker spikes (`a_up` dominant) |
| `rapid_accel` | `a_fwd > +0.3 g` | 15 × s | Confirms |
| `sharp_turn` | `|a_lat| > 0.4 g`, steady yaw rate | 20 × s | Splits turn vs swerve |
| `swerve` | `|a_lat| > 0.4 g` with a sign flip within 2 s | 30 × s | Splits turn vs swerve |
| `speeding` | GPS speed > OSM limit × 1.10 for ≥ 5 s | 10 per 10% over, refreshed each 5 s | None |

`s = min(2, |peak| / threshold)` is the severity scale. When the CNN is loaded, a rule event is kept only if the CNN's top class for that window is not `normal` with probability > 0.8.

```
D(t) = min(100, Σ points_i · 0.5^((t − t_i) / 60 s))     # half-life 60 s
```

**Speed limits:** OSM `maxspeed` for the nearest way, cached in IndexedDB. Many Indian roads have no tag, so fall back to conservative, configurable defaults by road class, and treat them as "advisory" in the UI. GPS speed is ignored when `accuracyM > 20`.

---

## 6. Driver Risk Score R & Agreement Rule (Module 3)

```
R0 = max(F, D) + 0.5 · min(F, D)          # both high → much higher than either alone
R  = min(100, R0 · night · long_trip)
night     = 1.10 between 22:00 and 06:00 local time
long_trip = 1.10 after 2 h of continuous driving
```

Examples: F = 60, D = 0 → R = 60. F = 60, D = 60 → R = 90 ("a sleepy driver who is also swerving is an emergency").

The night and long-trip factors are defined once in `fusion/scores.ts` (`nightFactor`, `longTripFactor`). With the beta *context* flag on, the context engine applies the same two factors (with explanations); the values do not change and context can never lower R. See `ADVANCED_INTELLIGENCE.md`.

**Agreement** (from the deck's risk table: "both signals must agree before an alarm"):
`agree = F ≥ 40 AND D ≥ 30` at any point in the last 30 s.

**Safety overrides** (alarm without agreement). These are kept deliberately narrow because the cost of a miss is a crash:
1. `microsleep` while speed > 20 km/h, or while the speed is unknown (no GPS fix; since 11 Dec 2026).
2. `look_away` or `face_lost` ≥ 4 s while speed > 40 km/h.

> Design note for the team: the deck says both signals must agree. We keep that for everything except these two cases, because a 2-second eye closure at 60 km/h means about 33 m driven blind, and a smooth highway may produce no driving signal at all. Mention this in the pitch as a deliberate choice.

---

## 7. Alert Ladder (Alert Manager)

| Level | Trigger | Action |
| :--- | :--- | :--- |
| **L0** Monitoring | R < 40 | Green status, no sound |
| **L1** Soft alert | R ≥ 40 | Soft beep + short voice prompt. **Single-signal risk is capped at L1.** |
| **L2** Alarm | (R ≥ 60 AND agree) OR a safety override | Loud alarm + vibration + full-screen red with large **I'M OK** button |
| **L3** Rest stop | Two L2 within 15 min, OR R ≥ 75 for 30 s (with F ≥ 75 or agreement), OR PERCLOS ≥ 30%, OR three L1 within 10 min (with F ≥ 40 or agreement), OR > 2.5 h driving with F ≥ 40 | Voice: "Take a break, rest stop in N km" with the nearest cached fuel station / rest area / dhaba from OSM; else "Please stop at the next safe place" |
| **L4** SOS | L2/L3 active and no I'm OK within 15 s, OR three alarms (L2+) within 5 min, OR a second microsleep within 10 min | 10 s on-screen + voice countdown ("Alerting your family in 10 seconds, press I'm OK to cancel"), then SOS to linked family / fleet via backend; offline fallback is a pre-filled SMS |

**I'm OK button:** clears the current alarm, logs `im_ok`, and starts a 2-minute cooldown **for that level and every level below it** (a higher level can still fire). The cooldown only mutes the risk the driver already acknowledged: **any new risk event** after the press ends it, and the next voice prompt is spoken even within 60 s. New evidence = a new face episode (long blink, microsleep, yawn, nod, look-away, face lost), a new driving event (harsh brake, rapid acceleration, sharp turn, swerve), a new speeding episode, or speeding still going 60 s after its last cue or the press. Three I'm OK presses within 20 minutes force an L3 rest-stop suggestion.

**Driving and speeding alone stay at L1:** they give a beep and a voice ("Please drive smoothly", "You are over the speed limit"), repeated for each new event and once a minute while speeding continues, but never a siren or an SOS. They reach L2+ only together with fatigue (the agreement rule).

**Hysteresis & cooldowns:** a level clears only after R stays 10 points below its trigger for 10 s. The same voice prompt does not repeat within 60 s at L1. L2 alarms are never suppressed by cooldowns.

**Parked:** when speed < 5 km/h for > 30 s, camera-only alerts are capped at L1 (except in replay mode): resting in a parked car is what we want, so there is no siren. At L1, each new risk event repeats the beep (at most one cue per 5 s) and the voice (at most once a minute). To test the moving behaviour at a desk, use Settings → simulate speed.

**No face in view:** separate from the scores and the ladder, so it works parked and right after I'M OK. When the camera sees no face for 2 s while moving (> 10 km/h) or 3 s otherwise, the phone gives two low beeps, says `face_missing` and shows a banner. It repeats every 15 s while the face stays missing (parked: at most 3 times, the driver may have left the car). The face must be back for 1 s before a new absence counts, so landmark flicker does not restart it. The spoken warning waits for any alert sentence in progress, and is skipped during the SOS countdown.

**SOS recipients:** the SOS goes to linked family / fleet viewers through the backend (dashboard) and, with no tap, to every Telegram contact who opted in to this driver (backend/README.md, "Telegram SOS alerts"). The SOS screen also offers *Text family*, *Text emergency service* and *Call emergency service* buttons for the numbers in Settings: a web app cannot send an SMS or place a call without a tap. Sajag never dials 108 / 112 on its own; for demos the "emergency service" number is a teammate's phone.

**Implementation notes (app/src/alerts/ladder.ts):**
- The I'm OK cooldown suppresses agreement-based re-entry at that level for 2 minutes; a safety override still fires during the cooldown ("L2 alarms are never suppressed by cooldowns").
- The rest suggestion forced by three I'm OK presses is a voice prompt only; it does not arm the SOS countdown.
- PERCLOS only triggers L3 once at least 30 s of face history exists, so a few closed frames at trip start cannot read as "100%".
- In F, PERCLOS is multiplied by `min(1, face history / 60 s)` (missing history counts as open), so one blink just after calibration cannot raise a cue (11 Dec 2026).
- The microsleep override also applies when the speed is **unknown** (no GPS fix, indoors, tunnel): only a known parked speed keeps the no-siren rule. When parked, a microsleep gets three loud beeps and "Wake up!" every time instead of the soft L1 cue (11 Dec 2026).
- `microsleep` is emitted the moment closure reaches 2 s (not when the eyes reopen), then updated with the final duration under the same event id.

```mermaid
stateDiagram-v2
    [*] --> L0
    L0 --> L1: R ≥ 40
    L1 --> L2: R ≥ 60 and agree, or override
    L0 --> L2: override
    L2 --> L3: repeated L2 / sustained R ≥ 75
    L1 --> L3: three L1 in 10 min
    L2 --> L4: no I'm OK in 15 s, or 3 alarms in 5 min
    L3 --> L4: no I'm OK in 15 s
    L2 --> L0: I'm OK + R falls
    L3 --> L0: trip paused / R falls
    L4 --> L0: SOS sent, driver stops
```

---

### 7a. Five warning modes (11 Dec 2026, Patil): what the driver sees and hears

Since 11 Dec the ladder above still computes and records levels (scores, events, dashboard), but
**`app/src/alerts/warningModes.ts` decides every sound and the SOS path** (the ladder runs with
its own L4 routes switched off). Settings are in `thresholds.ts` (`WARN_*`); they are product
decisions, not validated thresholds.

| Mode | When | Screen and sound |
| :--- | :--- | :--- |
| Low | yawn, speeding, sharp turn, swerve, short look-away, face lost, a first L1 risk rise | small banner, **no sound** |
| Mid | eyes closed 1–3 s, head nod, rapid acceleration, harsh braking, looking away ≥ 4 s at speed | banner + **2 beeps** |
| High | eyes closed ≥ 3 s ("long sleep") | red screen + **continuous siren** + "Wake up!" |
| SOS | high with no response for 15 s (eyes still shut or face out of view) | 10 s countdown, then SOS |
| Driving fatigue | ladder ≥ L2 from fatigue / agreement, sustained risk, severe PERCLOS, long drive, fatigue trend | banner + **1 beep** (repeated at most once a minute), never a siren or an SOS |

High and SOS stop, and the screen returns to normal, as soon as the eyes are seen open again
(0.3 s reopen + 0.7 s) or I'M OK is pressed. A face out of view is not "open". Parked (known speed
below 5 km/h) the siren still sounds but no SOS is sent. The "I can't see your face" cue is a
camera status and keeps its own beeps and voice. Removed with this change: SOS after three alarms
in 5 minutes, after a second microsleep in 10 minutes, and voice prompts on L1.

## 8. Voice Prompts (`app/public/audio/{en,hi,kn}/`)

Pre-recorded clips, one file per key per language. Kannada and Hindi clips are recorded by native speakers on the team or friends; text below is the source script.

| Key | English | Hindi |
| :--- | :--- | :--- |
| `l1_drowsy` | "You seem tired. Stay alert." | "आप थके हुए लग रहे हैं। सतर्क रहें।" |
| `l1_distracted` | "Eyes on the road, please." | "कृपया सड़क पर ध्यान दें।" |
| `l1_harsh` | "Please drive smoothly." | "कृपया आराम से गाड़ी चलाएँ।" |
| `l1_speeding` | "You are over the speed limit." | "आप गति सीमा से तेज़ चल रहे हैं।" |
| `l2_alarm` | "Wake up! Press I'm OK." | "जागिए! 'मैं ठीक हूँ' दबाइए।" |
| `l3_rest` | "Take a break. Rest stop in {n} kilometres." | "थोड़ा आराम कीजिए। {n} किलोमीटर पर रुकने की जगह है।" |
| `l4_countdown` | "Alerting your family in 10 seconds. Press I'm OK to cancel." | "10 सेकंड में आपके परिवार को सूचना भेजी जाएगी। रद्द करने के लिए 'मैं ठीक हूँ' दबाइए।" |
| `face_missing` | "I can't see your face. Please look at the road and check the phone camera." | "मुझे आपका चेहरा नहीं दिख रहा। कृपया सड़क की ओर देखें और फ़ोन का कैमरा जाँचें।" (to be checked by a native speaker) |

Kannada column: to be written and recorded by a native speaker; do not machine-translate safety prompts without review.

---

## 9. Trip Safety Score (Trip Summary & Dashboard)

```
penalty_per_hour = (2·harsh_brake + 2·rapid_accel + 2·sharp_turn + 3·swerve
                    + 1·speeding_minutes + 2·long_blink + 5·microsleep
                    + 3·L2_alarms + 10·L4_sos) / driving_hours
safety_score = clamp(100 − penalty_per_hour, 0, 100)
```

Shown at the end of each trip with the top three reasons and one tip, and synced as part of `TripSummary`.

---

## 10. Required Unit Tests (`app/src/fusion/__tests__/`)

- EAR / MAR on fixed landmark fixtures match the Python implementation to 1e-3.
- A synthetic 1.8 s eye closure produces exactly one `long_blink` and no `microsleep`.
- F = 60, D = 60 gives R = 90 and L2; F = 80, D = 0 stays at L1 unless an override fires.
- Microsleep at 50 km/h reaches L2 within 2.3 s of eye closure, with no driving events.
- No I'm OK for 15 s at L2 starts the L4 countdown; pressing I'm OK during the countdown cancels SOS.
- No face for 2 s while moving (3 s parked) gives one `face_missing` warning, repeated every 15 s; gaps under 2 s and one-frame flickers do not.
- After I'M OK, a new harsh brake is announced again, and speeding that continues is announced again about a minute after the press.
- Speeding or driving events alone never go past L1 (no siren, no SOS countdown).
- A pothole fixture (`a_up` spike, short `a_fwd` dip) does not produce `harsh_brake` when the CNN is loaded.
