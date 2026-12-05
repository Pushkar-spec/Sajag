# Sajag: Agent Coding Guidelines & Context

This file defines the project instructions, architectural boundaries and implementation rules for building **Sajag** for the IITB Hackathon (Grand Finale: 12 Dec 2026).
**Focus Area 03:** Driver Behaviour Monitoring & Fatigue Detection.

Read this file first. Every human and every coding agent working in this repo follows it.

---

## 1. Project Mission & North Star

Sajag (Hindi for "alert") is an **AI co-driver on one smartphone**. It watches the driver *and* the drive, fuses both into one live **Driver Risk Score (0–100)**, and steps in with escalating alerts before a lapse becomes a crash.

The problem statement asks for three things. Sajag maps one module to each:

| Problem statement asks for | Sajag module |
| :--- | :--- |
| Identify drowsiness, distraction and fatigue using cameras, sensors or AI models | **M1 Fatigue & Distraction:** front camera, MediaPipe face landmarks, EAR/PERCLOS, MAR, head pose, MobileNetV2 eye/yawn classifier |
| Detect harsh braking, rapid acceleration, speeding and rash driving | **M2 Risky Driving:** DeviceMotion + GPS, gravity axis fix, 1D-CNN + g-force rules, speed vs OpenStreetMap limit |
| Real-time driver alerts and preventive interventions | **M3 Fusion & Alerts:** Driver Risk Score, alert ladder (beep → alarm + vibration → rest stop → SOS), voice in Hindi / Kannada / English |

### The Sajag Advantage (protect this in every decision)
1. **Fusion, not two beeps.** A sleepy driver who is also swerving is an emergency. Scores are fused, and high alarms need both signals to agree (with one safety override, see `docs/SCORING_AND_ALERTS.md`).
2. **Zero extra hardware.** Runs on a mid-range Android phone the driver already owns. Works in budget and older cars.
3. **On-device and offline.** All camera and sensor processing happens on the phone. Only scores and events ever leave it, **never video or images**.
4. **Personal, not generic.** A 10-second calibration learns each driver's own baseline (eye openness, mouth, head pose, phone orientation) to cut false alarms.

---

## 2. Tech Stack & Environment Standards

| Component | Library / Tool | Requirements & Notes |
| :--- | :--- | :--- |
| **ML training** | Python 3.11, TensorFlow 2.x / Keras, OpenCV, NumPy, pandas, scikit-learn | Notebooks only drive the scripts (Colab runners in `ml/notebooks/`). Training must be reproducible from the `ml/*/train.py` modules. |
| **Model export** | `tensorflowjs` converter (browser), TFLite (Phase 2 / native) | Quantised (`uint8` or `float16`). Each model **≤ 5 MB**. |
| **Face landmarks** | `@mediapipe/tasks-vision` (Face Landmarker) | 478 landmarks incl. iris, plus facial transformation matrix for head pose. Model file is bundled, not fetched from a CDN at runtime. |
| **On-device inference** | `@tensorflow/tfjs` (WebGL backend, WASM fallback) | Models loaded from `/models/` and cached by the service worker. |
| **App** | React 18 + TypeScript (strict) + Vite + `vite-plugin-pwa` | Installable PWA, offline-first. Tailwind CSS for styling. |
| **Sensors** | `DeviceMotionEvent`, Geolocation API, Screen Wake Lock API | HTTPS required. iOS needs `DeviceMotionEvent.requestPermission()` from a tap. |
| **Maps / limits** | OpenStreetMap `maxspeed` via Overpass API, cached in IndexedDB | Fallback default limits by road class when a tag is missing (common in India). |
| **Local storage** | IndexedDB via `idb` | Trips, events, calibration profile, offline sync queue. |
| **Backend** | FastAPI + Pydantic v2 + SQLAlchemy 2.x, `uvicorn` | SQLite for dev and demo, Postgres-ready via `DATABASE_URL`. FastAPI was chosen over Firebase (pending final team OK); keep the API thin so swapping is cheap. |
| **Dashboard** | React 18 + TypeScript + Vite, Chart.js, Leaflet + OSM tiles | Fleet / family view, risk trends, trip reports, harsh-braking hotspots map. |
| **Tests** | `pytest` (ml, backend), `vitest` (app, dashboard) | Detector and fusion logic must have unit tests with recorded fixtures. |
| **Lint / format** | `ruff` + `black` (Python), `eslint` + `prettier` (TS) | Run before every commit. CI fails on lint errors. |

---

## 3. Strict Coding Conventions

### A. Detection pipeline (`app/src/pipeline/`)
- **One timeline.** Every signal (camera frame, motion sample, GPS fix) is a timestamped `Sample` with `t` in milliseconds from `performance.now()`. Detectors never call `Date.now()` directly. This is what makes **replay mode** possible.
- **Sources are swappable.** Detectors consume a `SignalSource` interface. `LiveSource` (camera + sensors) and `ReplaySource` (recorded video + JSONL sensor log) must be interchangeable with zero detector changes.
- **Pure detectors.** Detector functions take state + sample and return new state + events. No DOM, no audio, no network inside a detector. Side effects live only in the Alert Manager and Sync modules.
- **Rules first, models second.** Every ML model has a rules-based fallback that ships first and stays as the fallback. If a model fails to load, the app keeps working on rules and shows a small "basic mode" badge.
- **Frame budget.** Target ≥ 15 fps face processing on a mid-range phone. If the rolling average drops below 10 fps, skip the MobileNetV2 classifier on alternate frames before touching the landmark loop.
- **Thresholds live in config.** All thresholds and weights are in `app/src/config/thresholds.ts` with units in the name (`HARSH_BRAKE_G = -0.4`, `LONG_BLINK_MS = 1000`). No magic numbers inside detectors.

### B. Alerts (`app/src/alerts/`)
- **Only the Alert Manager makes noise.** No other module plays audio, vibrates or sends an SOS.
- **Hysteresis and cooldowns** on every level, so alerts do not flicker on and off.
- **The driver never needs to look at or touch the phone** to clear a level 1–2 alert. The "I'm OK" button is large (≥ 25% of screen height) and also accepts a voice "OK" where available.
- **Voice prompts are pre-recorded audio clips** in Hindi, Kannada and English, bundled with the app. Browser text-to-speech is a fallback only, because Kannada voices are often missing on Android.

### C. Backend (`backend/app/`)
- **Pydantic v2 for every request and response.** No untyped `dict` endpoints.
- **Idempotent ingest.** Every event carries a client-generated UUID. Re-sent batches from the offline queue must not create duplicates (`INSERT ... ON CONFLICT DO NOTHING`).
- **Scope every query by owner.** A fleet manager can read only their fleet's drivers; a family member only their linked driver. Check this in the dependency, not in each route.
- **Migrations via Alembic** once the schema leaves day-one prototyping.

### D. ML (`ml/`)
- **Split by person, never by frame.** Train / validation / test splits are by subject (eyes) or by trip (driving). Frame-level splits leak and inflate accuracy.
- **Fix every seed** and write the dataset version, split and metrics to `ml/reports/<model>_<date>.json`.
- **Do not commit datasets or raw weights over 10 MB.** Datasets go in `ml/data/` (git-ignored), with download steps in `ml/README.md`.

### E. Privacy & Safety (non-negotiable)
- **Video and images never leave the phone.** No frame, crop, face embedding or landmark array is uploaded, logged remotely or stored on the server. Only scores, event types, timestamps, speed and coarse location are synced.
- **No recording by default.** Live mode processes frames in memory and discards them. Session recording for replay is an explicit opt-in toggle, saved only on the device.
- **Location is minimised.** Events carry location rounded to ~100 m. The public hotspots map shows only cells with events from **at least 3 different drivers**.
- **Consent first.** The first-run screen explains what is processed and what is shared, and the family / fleet link is opt-in and revocable.
- **Never test while driving yourself.** Drowsiness and distraction scenarios are tested parked, as a passenger, or on recorded video (see `docs/DEMO_AND_EVALUATION.md`).
- Never commit `.env`, API keys, phone numbers or real driver data.

### F. General
- Conventional commits (`feat(app): ...`, `fix(ml): ...`, `docs: ...`). Small PRs, one reviewer from another workstream.
- Every new module gets a short header comment saying what it does and what it must never do.
- If a doc in `docs/` and the code disagree, fix one of them in the same PR.

---

## 4. Key Directory Structure

```text
sajag/
├── AGENTS.md                    # This file
├── README.md                    # Pitch, setup, run, demo and submission info
├── docs/
│   ├── ARCHITECTURE.md          # On-device pipeline, fusion, sync, backend, dashboard
│   ├── SPECIFICATION.md         # Data models, API contract, storage schemas, log formats
│   ├── MODELS_AND_TRAINING.md   # Datasets, model design, training, quantised export
│   ├── SCORING_AND_ALERTS.md    # EAR/PERCLOS/MAR/head pose, driving rules, risk score, alert ladder
│   ├── DEMO_AND_EVALUATION.md   # Replay/test mode, demo script, evaluation plan
│   └── ROADMAP_AND_TASKS.md     # Day-by-day plan, workstreams, feature-cut hierarchy
├── ml/                          # Workstream A: data + training (Python)
│   ├── data/                    # Git-ignored datasets
│   ├── eye_yawn/                # MobileNetV2 eye-state + yawn classifier
│   ├── driving_events/          # 1D-CNN driving-event classifier
│   ├── export/                  # TF.js / TFLite quantised export scripts
│   ├── reports/                 # Metrics JSON per training run
│   └── README.md
├── app/                         # Workstream B: React PWA (driver phone)
│   ├── public/models/           # Exported TF.js + MediaPipe model files
│   ├── public/audio/            # Voice prompts: hi/, kn/, en/
│   └── src/
│       ├── sources/             # LiveSource, ReplaySource, SessionRecorder
│       ├── pipeline/
│       │   ├── face/            # Landmarks, EAR, MAR, head pose, eye/yawn model
│       │   ├── motion/          # Axis fix, event rules, 1D-CNN
│       │   └── speed/           # GPS speed, OSM limit lookup
│       ├── calibration/         # 10 s personal baseline
│       ├── fusion/              # Fatigue score, driving score, Driver Risk Score
│       ├── alerts/              # Alert Manager, audio, vibration, SOS
│       ├── sync/                # IndexedDB store + offline sync queue
│       ├── config/              # thresholds.ts, i18n strings
│       └── ui/                  # Screens: onboarding, calibrate, drive, summary, replay
├── backend/                     # Workstream C: FastAPI service
│   ├── app/
│   │   ├── main.py              # App factory, routers, CORS
│   │   ├── models.py            # Pydantic schemas
│   │   ├── db.py                # SQLAlchemy models + session
│   │   ├── auth.py              # Device keys, viewer tokens, scoping
│   │   ├── routers/             # devices, trips, events, sos, fleet, hotspots
│   │   └── services/            # Aggregation, hotspot grid, SOS fan-out
│   ├── tests/
│   └── requirements.txt
├── dashboard/                   # Workstream C: fleet / family web dashboard
├── replays/                     # Sample replay sessions (video + sensor JSONL), team-recorded with consent
└── scripts/                     # Evaluation, replay batch runner, seed data
```
