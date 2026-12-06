# Sajag: Models, Datasets & Training

Sajag uses **small, proven, open-source models** so there is no research risk inside a 10-day build. Every model has a rules-based fallback that ships first (see `SCORING_AND_ALERTS.md`). Models make the rules more robust; they never replace the safety logic.

| # | Model | Role | Input | Output | Runs on |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | MediaPipe Face Landmarker | Face geometry (pretrained, not trained by us) | Camera frame | 478 landmarks + 4×4 transform matrix | Phone (WASM/WebGL) |
| 2 | MobileNetV2 eye-state | Robust open/closed eyes | 64×64 eye crop | `p_closed` | Phone (TF.js) |
| 3 | MobileNetV2 yawn | Robust yawn detection | 96×96 mouth crop | `p_yawn` | Phone (TF.js) |
| 4 | 1D-CNN driving events | Confirms and labels manoeuvres | 6 × 100 IMU window (2 s @ 50 Hz) | 5-class softmax | Phone (TF.js) |

Models 2 and 3 can share one MobileNetV2 backbone with two heads if time allows (one file, one load).

---

## 1. Datasets

| Dataset | Used for | What it contains | Access notes |
| :--- | :--- | :--- | :--- |
| **MRL Eye** | Eye-state model | ~85k cropped eye images (mostly infrared), labelled open/closed, with subject IDs, glasses and reflection tags | Public download. Infrared-heavy, which suits Phase 2 IR cameras; add colour augmentation for phone RGB. |
| **NTHU-DDD** | Yawn model + drowsiness validation | Videos of subjects in simulated driving, with per-frame labels for drowsiness, eye state, yawning and head nodding, day and night, with and without glasses | Released on request for research use. **Request access on day 1**; if it does not arrive, use the fallback below. |
| **Mendeley "Driver Behavior Detection Using Smartphone"** (`data.mendeley.com/datasets/9vr83n7z5j`) | 1D-CNN driving events | Smartphone accelerometer / gyroscope recordings of driving behaviour, collected in India | Public. Check sampling rate and label set on download and map to our 5 classes. |
| **Ferreira et al. driverBehaviorDataset** (`github.com/jair-jr/driverBehaviorDataset`) | 1D-CNN driving events | Smartphone sensor trips with labelled aggressive events (braking, acceleration, left/right turns, lane changes) and non-aggressive segments | Public. Small number of trips: split by trip. |

**Fallback if NTHU-DDD access is late:** train the yawn head on mouth crops from a public yawning dataset (for example YawDD) plus team-recorded clips, and validate drowsiness only on team replay sessions. Record which path was used in `ml/reports/`.

**Team-recorded data** (with written consent from every person filmed): short clips for calibration testing, Indian lighting conditions and phone mounts. Stored in `ml/data/team/` (git-ignored), never uploaded anywhere.

---

## 2. Eye-State & Yawn Model (`ml/eye_yawn/`)

### Pre-processing
1. Run the same MediaPipe Face Landmarker used on the phone over each video frame / face image. **Using the same landmarker in training and inference keeps the crops identical.**
2. Eye crop: bounding box of the eye contour landmarks, expanded 20%, square, resized to 64×64, greyscale replicated to 3 channels.
3. Mouth crop: outer lip landmarks, expanded 25%, resized to 96×96.
4. MRL Eye images are already eye crops: resize only.

### Architecture
```text
Input (64×64×3 or 96×96×3)
→ MobileNetV2 (ImageNet weights, alpha = 0.35, include_top = False)
→ GlobalAveragePooling2D → Dropout(0.2) → Dense(1, sigmoid)
```
- `alpha = 0.35` keeps each model around 1–2 MB after quantisation.
- Stage 1: freeze backbone, train head 5 epochs (Adam 1e-3). Stage 2: unfreeze last 30 layers, train 10 epochs (Adam 1e-5), early stopping on validation AUC.

### Augmentation (to match phone conditions)
Brightness ±40%, contrast ±30%, Gaussian noise, motion blur, ±15° rotation, random horizontal flip, simulated glasses glare patches, JPEG quality 40–90. Low-light augmentation is important: the deck names night driving as the danger zone.

### Splits & targets
- Split **by subject** (MRL Eye subject ID, NTHU-DDD subject). 70 / 15 / 15.
- Target on the held-out test subjects: eye-state accuracy ≥ 95%, yawn F1 ≥ 0.85. These are goals, not results. Report the real numbers.

---

## 3. Driving-Event 1D-CNN (`ml/driving_events/`)

### Pre-processing (must match `app/src/pipeline/motion/` exactly)
1. Resample to 50 Hz.
2. **Axis fix:** rotate phone-frame accelerometer and gyroscope into vehicle frame (forward, lateral, up) using the gravity vector from the first still seconds and the forward direction from the first acceleration. The same function is ported to TypeScript and tested against shared fixtures (`ml/driving_events/fixtures/*.json`).
3. Convert acceleration to g. Low-pass at 5 Hz.
4. Windows of 2 s (100 samples), 50% overlap. Channels: `a_fwd, a_lat, a_up, g_x, g_y, g_z` → shape `(100, 6)`.

### Label mapping
| Sajag class | Ferreira labels | Mendeley labels |
| :--- | :--- | :--- |
| `normal` | `evento_nao_agressivo` + unlabelled driving ≥ 1 s from any event | normal / safe |
| `harsh_brake` | `freada_agressiva` | sudden / harsh braking |
| `rapid_accel` | `aceleracao_agressiva` | sudden acceleration |
| `sharp_turn` | `curva_esquerda_agressiva`, `curva_direita_agressiva` | sharp turn |
| `swerve` | `troca_faixa_esquerda_agressiva`, `troca_faixa_direita_agressiva` | swerve / lane change |

Ferreira labels are confirmed (5 Dec). Mendeley could not be downloaded from the build
environment, so its column and label names are set in a JSON map when the notebook runs
(`ml/driving_events/generic_csv.py`); update this table once confirmed.

**Ferreira is recorded in the earth frame** (`*_terra.csv`), not the phone frame, so the car's
heading has to be recovered: integrate the yaw rate, re-anchor it on straight-line
acceleration/braking segments, and fix the sign with physics (lateral acceleration `v·ω` follows
the yaw rate). See `ml/driving_events/ferreira.py`. A window takes an event's class when it
overlaps the event by ≥ 1 s; partial overlaps are dropped.

**Model input contract** (`ml/driving_events/preprocess.py`, fixtures in
`ml/driving_events/fixtures/`): channels `a_fwd, a_lat, a_up` in g and `w_fwd, w_lat, w_up` in
deg/s, all in the vehicle frame (lateral = up × forward, so + is left), each low-passed at 5 Hz
with the app's one-pole filter. The gyro channels are rotated with the same basis as the
accelerometer.

### Architecture
```text
Input (100, 6)
→ Conv1D(32, k=5, relu) → BatchNorm → MaxPool(2)
→ Conv1D(64, k=5, relu) → BatchNorm → MaxPool(2)
→ Conv1D(64, k=3, relu) → GlobalAveragePooling1D
→ Dropout(0.3) → Dense(5, softmax)
```
About 30k parameters, well under 1 MB. Class weights for imbalance (most windows are `normal`).

### Splits & targets
- **Leave-one-trip-out** cross-validation on Ferreira; trip-level 80 / 20 on Mendeley. Report macro-F1 per class.
- Target macro-F1 ≥ 0.80 on held-out trips. Compare against rules alone on the same windows (see `DEMO_AND_EVALUATION.md`).

---

## 4. Export & On-Device Packaging (`ml/export/`)

```bash
cd ml
# Browser (Phase 1): Keras → SavedModel → TF.js graph model, uint8 weights, float16 fallback
python -m export.package --kind eye --run out/eye_state --dest out/models

# Native / in-car (Phase 2): full-integer TFLite with a representative dataset
python -m export.to_tflite --model out/eye_state/eye_state.keras --out out/eye_state.tflite \
  --int8 --representative out/eye_state/eval_sample.json
```

Keras 3 `.keras` files cannot be read by the TF.js *layers* converter, so models ship as **graph
models** (`tf.loadGraphModel`). The quantisation check runs the converted model in Node, not a
simulation; in a smoke test uint8 weights broke MobileNetV2 completely (50 % accuracy) while
float16 matched the float model, so the float16 fallback matters.

Export checklist (scripted in `ml/export/package.py`):
- [ ] Quantised model accuracy within **1 point** of the float model on the test set. If not, use `float16` instead.
- [ ] Each model folder ≤ 5 MB.
- [ ] A golden-input test: 10 fixed inputs and expected outputs saved to `app/src/pipeline/__fixtures__/`, checked by `vitest` in the browser runtime.
- [ ] `app/public/models/manifest.json` updated with model name, version, input shape, threshold and dataset version.

---

## 5. Model Card

| Field | Eye-state | Yawn | Driving 1D-CNN |
| :--- | :--- | :--- | :--- |
| Training data | MRL Eye (Kaggle mirror), 84,898 images, 37 people | NTHU-DDD multi-class (Kaggle mirror): only **4 people**; run 2 adds Kaggle drowsiness-dataset (1,448 images, training only) | Ferreira, 4 trips, 2,792 windows (69 labelled events) |
| Test split | by person (run 2: 20 train / 8 val / 9 test people) | run 2: leave-one-person-out over the 4 NTHU people | leave-one-trip-out, pooled |
| Headline metric (run 2, 6 Dec, Kaggle) | accuracy **0.941** at the fixed threshold, **0.955 with the 10 s calibration** (target 0.95); AUC 0.986; open eyes called closed 8.3 %, **3.9 %** with calibration | F1 **0.77** pooled (target 0.85), AUC 0.97; labels come from MAR | macro-F1 **0.73** (rules on the same windows: 0.32) |
| Run 1 (5 Dec, Colab) | accuracy 0.864, 18 % of open eyes called closed | failed: AUC 0.47 (video-level labels) | |
| Size (quantised) | 2.8 MB (MobileNetV2 α 0.75, float16; uint8 broke it) | 0.92 MB (float16), not shipped | 44 KB (uint8, no loss vs float) |
| Latency | ~30 ms for both eyes in headless Chromium on a software GPU; phone not yet measured (the app switches the model off above 80 ms) | | |
| Known weaknesses | trained and tested on infrared MRL crops, not yet on phone RGB crops; two test people have 26 % and 36 % open-eye false alarms at the fixed threshold (calibration fixes most of it) | labels derived from MAR, so it cannot beat the MAR rule by construction; 4 people only | rapid_accel F1 0.43 (Ferreira accelerations are mild, ~0.3 g); swerve 0.54 (only 22 windows); one car, one phone; potholes and speed breakers not in data |

**Status (6 Dec, run 2):**
- **Eye-state: shipped** as the app's "AI eye check" (Settings, on by default). It meets the
  0.95 target only with the 10 s personal calibration, which the app always runs, so it is used
  exactly that way: calibration sets a personal threshold from the driver's open eyes
  (`max(0.545, p95 + 0.05)`), and switches the model off for the trip if that threshold would
  exceed 0.95. The model is a second opinion: it can veto a borderline EAR closure (squint,
  smile, glance at the dashboard) but never a clear one, and never adds a closure the rule did
  not see (`SCORING_AND_ALERTS.md` §2). Any load failure, a slow phone, or the switch in
  Settings leaves the app on rules alone. Report: `ml/reports/eye_state_2026-12-06.json`.
- **Driving 1D-CNN: wired next to the rules** (7 Dec, "AI driving check" in Settings, on by
  default). It runs on 2 s windows while moving, can confirm a rule event or add a moderate
  event the rules miss (p ≥ 0.8 and at least 60 % of the rule's g threshold, worth 60 % of the
  points), and never removes a rule event. Golden outputs and the preprocessing fixture are
  checked in `app/src/pipeline/motion/drivingModel.golden.test.ts`. Its 0.73 macro-F1 is under
  the 0.80 target, which is why the rules stay in charge (`SCORING_AND_ALERTS.md` §5).
- **Yawn: not shipped.** F1 0.77 is under the 0.85 target, and its labels come from the MAR
  rule, so it would only imitate the rule the app already runs. Report:
  `ml/reports/yawn_2026-12-06.json`.
- **Check on the phone** (Go/No-Go test, debug panel on): `eye AI ready` with a threshold
  after calibration; `p_closed` stays low with open eyes, smiling and squinting, and goes high
  when the eyes close; a 3 s eye closure at simulated speed still raises the microsleep alarm.

**Run 2 changes (notebook 01, version 2):**
- Eye: MobileNetV2 α 0.75 (≈ 2.8 MB float16), 80 backbone layers fine-tuned with a cosine
  learning rate, threshold chosen on validation so at most 5 % of open eyes are called closed,
  and a simulation of the app's 10 s calibration (each test person gets a personal threshold
  from 30 of their own open-eye images). Splits are now sized by images, and results are
  reported per test person.
- Yawn: frame-level labels from MAR (per person, a yawning-video frame is a yawn only if its
  MAR is above the 95th percentile of that person's normal frames; closed-mouth frames become
  negatives; frames in between are dropped). Talking frames from normal videos stay negatives,
  which the MAR rule alone cannot separate. Adds the frame-labelled Kaggle
  `dheerajperumandla/drowsiness-dataset` (yawn / no_yawn) for training only, and evaluates
  leave-one-person-out over all NTHU people.
- A model goes into the app only if it meets its target; even then it confirms the rule (both
  must agree) rather than replacing it.
- Run on Kaggle Notebooks (free GPU) because Colab's GPU quota ran out; same notebook.

Driving per-class F1 (model / rules): normal 0.98 / 0.98, harsh_brake 0.78 / 0.48,
rapid_accel 0.43 / 0.00, sharp_turn 0.93 / 0.00, swerve 0.54 / 0.15. Full report:
`ml/reports/driving_events_2026-12-05.json`. The 0.80 target is not met yet; more trips
(Mendeley, team recordings) are the main lever. The rules score low partly because Ferreira's
aggressive turns peak around 0.36 g, under the app's 0.4 g threshold.

Known limitation to state honestly in the pitch: an RGB phone camera is weak in very low light. When the face pipeline reports low confidence at night, Sajag shows a "camera limited" badge and leans more on motion signals; Phase 2 adds an IR camera.
