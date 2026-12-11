# Sajag: System Architecture

## 1. High-Level Concept

Sajag is an on-device, offline-first driver-safety co-pilot. A phone mounted on the dashboard runs two perception pipelines in parallel: one watches the **driver** (front camera), one watches the **drive** (motion sensors + GPS). A fusion engine merges them into a single **Driver Risk Score (0–100)** that drives an escalating alert ladder. Only scores and events are synced to a small cloud backend that powers a fleet / family dashboard.

```mermaid
flowchart TD
    subgraph Phone["On the phone · real-time · works offline"]
        Cam["Front camera (driver's face)"]
        IMU["DeviceMotion (accel + gyro)"]
        GPS["Geolocation (speed, position)"]

        Face["Face Landmarker (478 pts)<br/>+ MobileNetV2 eye/yawn"]
        Motion["Gravity axis fix<br/>→ 1D-CNN + g-force rules"]
        Speed["Speed vs OSM limit"]

        FScore["Fatigue Score 0–100"]
        DScore["Driving Score 0–100"]
        Fusion["Fusion Engine<br/>Driver Risk Score 0–100"]
        Alerts["Alert Manager<br/>beep → alarm + vibration → rest stop → SOS"]
        Store["IndexedDB<br/>trips · events · sync queue"]
    end

    subgraph Cloud["Cloud (scores and events only, never video)"]
        API["FastAPI backend"]
        DB[("SQLite / Postgres")]
        Dash["Fleet / Family Dashboard<br/>trends · trip reports · hotspots"]
    end

    Cam --> Face --> FScore --> Fusion
    IMU --> Motion --> DScore
    GPS --> Speed --> DScore
    DScore --> Fusion
    Fusion --> Alerts
    Fusion --> Store
    Alerts --> Store
    Store -- "sync when online" --> API --> DB --> Dash
    Alerts -- "SOS" --> API
```

### User flow (from the deck)
`Mount phone` → `Auto-calibrate (10 s)` → `Live monitoring` → `Smart alerts` → `Trip summary`

---

## 2. Signal Sources & the Replay Abstraction

All detectors read from one `SignalSource`. This lets the exact same pipeline run live in the car or on a recorded session at a desk.

```mermaid
flowchart LR
    subgraph Sources
        Live["LiveSource<br/>getUserMedia + DeviceMotion + Geolocation"]
        Replay["ReplaySource<br/>video file + sensors.jsonl"]
    end
    Live --> Bus["SampleBus<br/>(timestamped Samples)"]
    Replay --> Bus
    Bus --> FacePipe["Face pipeline"]
    Bus --> MotionPipe["Motion pipeline"]
    Bus --> SpeedPipe["Speed pipeline"]
    Live -. "opt-in" .-> Recorder["SessionRecorder<br/>(local only)"]
```

- **`LiveSource`** emits `FrameSample` (video frame via `requestVideoFrameCallback`), `MotionSample` (~60 Hz) and `GeoSample` (~1 Hz).
- **`ReplaySource`** plays a recorded video and a JSONL sensor log on the same clock, at 1× or faster. Used for testing parked or as a passenger, for regression tests and as the demo fallback.
- **`SessionRecorder`** (opt-in) saves the camera stream with `MediaRecorder` and every sensor sample to JSONL, on the device only.

---

## 3. Module Pipelines

### M1 · Fatigue & Distraction (front camera)

```mermaid
stateDiagram-v2
    [*] --> landmarks: FrameSample (~15 fps)
    landmarks --> features: 478 landmarks + transform matrix
    features --> classifier: EAR · MAR · yaw/pitch/roll · gaze
    classifier --> episodes: eye-state prob · yawn prob (MobileNetV2)
    episodes --> fatigue_score: long blink · PERCLOS · yawn · nod · look-away
    fatigue_score --> [*]: FatigueState (0–100 + active episodes)
```

1. **`landmarks`**: MediaPipe Face Landmarker in VIDEO mode. If no face for > 2 s while moving, emit `face_lost` (counts as distraction).
2. **`features`**: Eye Aspect Ratio (EAR) per eye, Mouth Aspect Ratio (MAR), head pose from the facial transformation matrix, all normalised against the calibration baseline.
3. **`classifier`**: MobileNetV2 on eye and mouth crops gives `p_closed` and `p_yawn`. Blended with EAR/MAR to stay robust with glasses, beards and phone tilt. Optional: rules alone are enough to ship.
4. **`episodes`**: Turns per-frame features into events: long blink, micro-sleep, yawn, head nod, looking away / at phone.
5. **`fatigue_score`**: 0–100, decays over time. Formula in `SCORING_AND_ALERTS.md`.

**Alternative face source (experimental, iOS app only):** on an iPhone with Face ID, the Capacitor
iOS app can replace steps 1–3 with ARKit TrueDepth face tracking (`sources/TrueDepthSource.ts`).
It sends numbers only (blend-shape coefficients and head pose), skips the RGB eye-state model, and
feeds the same `episodes` step through per-driver cut-offs. It is not guaranteed to work in total
darkness. See [`IPHONE_TRUEDEPTH.md`](IPHONE_TRUEDEPTH.md).

### M2 · Risky Driving (IMU + GPS)

```mermaid
stateDiagram-v2
    [*] --> axis_fix: MotionSample (~60 Hz, phone frame)
    axis_fix --> filter: vehicle frame (forward · lateral · up), in g
    filter --> rules: low-pass 5 Hz, 0.5 s rolling mean
    filter --> cnn: 2 s windows, 50% overlap
    rules --> events: harsh brake · rapid accel · sharp turn / swerve
    cnn --> events: confirms or labels the window
    events --> driving_score
    driving_score --> [*]: DrivingState (0–100 + recent events)
```

1. **`axis_fix`**: The phone can be mounted at any angle. During calibration (car still), the average of `accelerationIncludingGravity` gives the **up** axis. The **forward** axis is the dominant horizontal acceleration direction while GPS speed rises from a stop; **lateral** is the cross product. Re-estimated automatically if the phone is moved.
2. **Rules** (ship first): harsh brake `a_fwd < −0.4 g`, rapid acceleration `a_fwd > +0.3 g`, sharp turn / swerve `|a_lat| > 0.4 g`, each held ≥ 300 ms.
3. **`cnn`** (1D-CNN on 6 channels × 2 s): labels windows as normal / brake / accel / turn / lane-change and reduces false positives from potholes and speed breakers.
4. **Speeding**: GPS speed compared with the OSM `maxspeed` for the current road, + 10% tolerance, sustained ≥ 5 s.

### M3 · Fusion & Alerts

```mermaid
flowchart LR
    F["Fatigue Score"] --> R["Driver Risk Score 0–100"]
    D["Driving Score"] --> R
    Ctx["Context: speed, night time,<br/>trip duration"] --> R
    R --> AM{"Alert Manager"}
    AM -->|L1| Beep["Soft beep + voice"]
    AM -->|L2| Alarm["Loud alarm + vibration"]
    AM -->|L3| Rest["Rest-stop suggestion"]
    AM -->|L4| SOS["SOS to family / fleet"]
    OK["I'm OK button"] --> AM
```

High alarms (L2+) require **both** signals to agree, except for a sustained eye closure at speed, which alarms on its own. Full rules in `SCORING_AND_ALERTS.md`.

---

## 4. On-Device Performance Budget

| Stage | Target on a mid-range Android phone | Degradation step if over budget |
| :--- | :--- | :--- |
| Face landmarks | ≤ 40 ms / frame, ≥ 15 fps | Drop input resolution to 320 px wide |
| MobileNetV2 eye/yawn | ≤ 15 ms / frame | Run on alternate frames, then rules only |
| Motion rules + CNN | ≤ 5 ms / window | CNN every other window |
| Eye closed → L2 alarm | ≤ 2.3 s (2.0 s rule + ≤ 300 ms processing) | Never degraded |
| Battery | ≤ 15% per hour of driving | Lower camera fps when the car is stopped |

The screen is kept on with the Screen Wake Lock API. When speed is 0 for > 60 s, face processing drops to 5 fps.

---

## 5. Offline Sync & Backend

```mermaid
sequenceDiagram
    participant Fusion as Fusion / Alert Manager
    participant IDB as IndexedDB queue
    participant SW as Sync worker
    participant API as FastAPI
    participant DB as SQLite / Postgres
    participant Dash as Dashboard

    Fusion->>IDB: append RiskEvent {uuid, t, type, score, coarse location}
    loop every 30 s while online
        SW->>IDB: read up to 200 unsent events
        SW->>API: POST /api/v1/events:batch
        API->>DB: INSERT ... ON CONFLICT(uuid) DO NOTHING
        API-->>SW: {accepted, duplicates}
        SW->>IDB: mark sent
    end
    Fusion->>API: POST /api/v1/sos (immediate, with retry)
    API-->>Dash: SOS shown live (polling or SSE)
```

- **The phone works fully offline.** Detection, scoring and alerts never wait on the network.
- **SOS** tries the backend first. If offline, the app opens a pre-filled `sms:` message to the saved emergency contact as a fallback.
- **Backend** is a thin FastAPI service: device registration, trip and event ingest, SOS, and read APIs for the dashboard. Postgres-ready; SQLite for the hackathon.
- **Dashboard** shows a per-driver risk timeline, trip reports and an anonymised **harsh-braking hotspots map** (grid cells with ≥ 3 distinct drivers).

---

## 5b. Advanced Driver Intelligence (beta, flags off by default)

Personal baseline, fatigue trend, context and adaptive alert delivery plug into the Engine through one `IntelligenceHub`, after the detectors and before the ladder. They add evidence, explanations and a soft rest prompt; they never add a detector, a second score or a second alert ladder, and a failing capability falls back to the existing behaviour. Everything stays on the phone. Details and the tested safety contract: [`ADVANCED_INTELLIGENCE.md`](ADVANCED_INTELLIGENCE.md).

---

## 6. Phase 2: In-Car (out of hackathon scope, shapes design)

| Phase 1 · phone limitation | Phase 2 · in-car fix | Design choice today |
| :--- | :--- | :--- |
| Weak in low light (no IR) | Cabin IR camera | Face pipeline takes any frame source; models trained on IR-heavy MRL Eye data |
| Driver must mount phone and open app | Starts with ignition | Pipeline has no UI dependency |
| Noisy phone sensors | CAN-bus steering, brake, speed | Motion pipeline consumes vehicle-frame samples, so CAN data plugs in after `axis_fix` |
| Battery drain and heat | Car power and hardware | TFLite export path kept alongside TF.js |
