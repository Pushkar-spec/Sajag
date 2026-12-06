# Sajag: An AI Co-Driver for Safer Indian Roads

**IITB Hackathon · Focus Area 03: Driver Behaviour Monitoring & Fatigue Detection**
Team Sajag · Grand Finale: 12 Dec 2026

> *Sajag* (सजग) means "alert" in Hindi. Sajag is an AI co-driver on one smartphone. It watches the driver **and** the drive, and steps in before a mistake becomes a crash.

---

## Why

- India recorded about **4.88 lakh road accidents and 1.77 lakh deaths in 2024**, roughly 20 deaths every hour (MoRTH, *Road Accidents in India 2024*).
- Over-speeding is linked to about **70%** of road deaths; expert consensus puts **15–20%** of transport accidents down to fatigue (PMC5299817).
- Camera-based driver monitoring ships mostly in premium cars. Challans and trip reports arrive **after** the risk.

## What it does

| Module | Sees | Detects |
| :--- | :--- | :--- |
| **1 · Fatigue & distraction** | Front camera, motion sensors | Long blinks (PERCLOS), micro-sleeps, yawns, head nods, looking away, phone use while moving, lane weaving, and a 0–100 **tiredness trend** over the trip |
| **2 · Risky driving** | Accelerometer, gyroscope, GPS | Harsh braking (< −0.4 g), rapid acceleration (> +0.3 g), sharp turns and swerves (> 0.4 g), speeding vs the OpenStreetMap limit, **rash driving** (several harsh moves close together); an on-phone **1D-CNN** works next to the g-force rules |
| **3 · Risk score & alerts** | Both | One **0–100 Driver Risk Score** that escalates: soft beep → loud alarm + vibration → rest-stop suggestion → SOS to family / fleet. Voice in **Hindi, Kannada and English**, a big **I'M OK** button, and a **10-second personal calibration**. Preventive: pre-trip **sleep check** and **break reminders** |
| **Per-driver learning** | Past trips (numbers only) | Learns each driver's normal eye levels, when they usually tire, their risky hours and habits; personal reminders and "compared with your usual" after each trip; fleet / family **driver profile** with coaching |

**Why it is different:** a sleepy driver who is also swerving is an emergency, not two separate beeps. Sajag scores both together, and high alarms need both signals to agree, which cuts false alarms (with a narrow override for micro-sleeps at speed).

**Privacy:** everything runs on the phone, offline. Only scores and events are synced. **Video never leaves the phone.**

---

## Architecture at a glance

```mermaid
flowchart LR
    Cam["Front camera"] --> Face["Face landmarks + MobileNetV2"] --> F["Fatigue score"]
    IMU["IMU + GPS"] --> Mot["Axis fix → 1D-CNN + rules"] --> D["Driving score"]
    F --> R["Driver Risk Score 0–100"]
    D --> R
    R --> A["Alert ladder"]
    R -- "scores only" --> B["FastAPI backend"] --> Dash["Fleet / family dashboard"]
```

Full details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Repository layout

| Folder | What | Stack |
| :--- | :--- | :--- |
| `ml/` | Datasets, training, quantised export | Python, TensorFlow / Keras, OpenCV |
| `app/` | Driver phone app (installable, offline) | React PWA, TypeScript, MediaPipe, TensorFlow.js |
| `backend/` | Ingest, trips, SOS, dashboard APIs | FastAPI, SQLite (Postgres-ready) |
| `dashboard/` | Fleet / family web dashboard | React, Chart.js, Leaflet + OSM |
| `docs/` | Specs and plans | Markdown |
| `replays/` | Sample replay sessions for testing and demo | WebM + JSONL |

---

## Quick start

```bash
# 1. Backend (FastAPI + SQLite)
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env            # DATABASE_URL=sqlite:///./sajag.db
uvicorn app.main:app --reload --port 8000
python -m app.cli create-viewer --kind fleet --name "Demo Fleet"   # prints a viewer token + invite code
pytest -q

# 2. Driver app (needs HTTPS for camera + motion sensors on a phone)
cd app
npm install                     # also downloads the MediaPipe face model (postinstall)
npm run dev                     # serves https://<LAN-IP>:5173 with a self-signed cert; open it on the phone
npm test                        # detector, fusion, ladder and engine unit tests

# 3. Dashboard (fleet / family)
cd backend && python -m app.seed  # synthetic demo fleet; prints a viewer token
cd dashboard
npm install
npm run dev                     # http://localhost:5174, sign in with the viewer token

# 4. ML reference + fixtures (training scripts arrive with the datasets)
python ml/reference/features.py --write-fixtures
```

### Deploy

Live demo (5 Dec 2026): driver app https://sajag-app.vercel.app · dashboard https://sajag-dashboard-three.vercel.app · API https://sajag-api.vercel.app/healthz. The demo fleet's viewer token is shared privately, never in the repo.

| Part | Where | How |
| :-- | :-- | :-- |
| Driver app | Vercel (static, HTTPS) | Project root `app/`; `app/vercel.json` sets the build. Set `VITE_API_URL` to the backend URL. |
| Dashboard | Vercel (static) | Project root `dashboard/`; set `VITE_API_URL`. |
| Backend | Vercel Python function (`backend/app/main.py`) | Project root `backend/`. Set `DATABASE_URL` to a Postgres URL (Supabase: use the session pooler URL, Vercel has no IPv6); without it the API uses a temporary SQLite file in `/tmp` that resets. Set `CORS_ORIGINS` or `CORS_ORIGIN_REGEX` for the app and dashboard URLs. The build step (`backend/vercel_build.py`) creates the tables and, with `SEED_DEMO=1`, `SEED_VIEWER_TOKEN` and `SEED_INVITE_CODE`, seeds the synthetic demo fleet once. Locally: `python -m app.seed`. |

### Try it without driving
Open the app → **Replay** → pick a sample session from `replays/` (for example `S7 drowsy + swerving`). The full pipeline, alerts and SOS run exactly as they would in a car. See [`docs/DEMO_AND_EVALUATION.md`](docs/DEMO_AND_EVALUATION.md).

---

## Documentation

| Doc | Read it for |
| :--- | :--- |
| [`AGENTS.md`](AGENTS.md) | Rules for contributors and coding agents: stack, conventions, privacy, repo structure |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | On-device pipeline, replay abstraction, sync, backend, Phase 2 |
| [`docs/SPECIFICATION.md`](docs/SPECIFICATION.md) | Data models, REST API, database and on-device schemas, replay format |
| [`docs/MODELS_AND_TRAINING.md`](docs/MODELS_AND_TRAINING.md) | Datasets, model design, training, quantised export, model cards |
| [`docs/SCORING_AND_ALERTS.md`](docs/SCORING_AND_ALERTS.md) | EAR / PERCLOS / MAR / head pose, driving rules, risk score, alert ladder |
| [`docs/REQUIREMENTS_ALIGNMENT.md`](docs/REQUIREMENTS_ALIGNMENT.md) | Each problem-statement requirement → what Sajag does, where in the code, how to check |
| [`docs/DEMO_AND_EVALUATION.md`](docs/DEMO_AND_EVALUATION.md) | Safe testing, replay mode, scenario library, evaluation tables, pitch script |
| [`docs/ROADMAP_AND_TASKS.md`](docs/ROADMAP_AND_TASKS.md) | Day-by-day plan, workstreams, feature-cut hierarchy |

---

## Results

*To be filled from `scripts/` runs before the finale (see `DEMO_AND_EVALUATION.md §4`). No numbers are claimed until measured.*

---

## Roadmap beyond the hackathon

- **Phase 1 · Phone app** for cars already on the road: free for individuals, per-vehicle fleet subscription.
- **Phase 2 · Built into new cars:** cabin IR camera for night, auto-start with ignition, CAN-bus steering / brake / speed data, integration with connected-car platforms such as Suzuki Connect.
- **Insurance partnerships:** consent-based safety scores for usage-based premiums.
- **Cities:** anonymised harsh-braking hotspots to flag danger spots before crashes.

## Datasets & credits

MRL Eye · NTHU-DDD · Mendeley "Driver Behavior Detection Using Smartphone" (`data.mendeley.com/datasets/9vr83n7z5j`) · Ferreira et al. driverBehaviorDataset (`github.com/jair-jr/driverBehaviorDataset`) · MediaPipe · TensorFlow.js · OpenStreetMap contributors.

## Safety notice

Sajag is a driver-assistance prototype. It does not replace rest, sober driving or attention. Never interact with the phone while driving.
