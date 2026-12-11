# Sajag: Implementation Roadmap & Task Matrix

**Window:** 4 Dec → 12 Dec 2026 (Grand Finale: live demo + pitch).
**Principle:** rules first, models next. A working rules-only app on day 2 is worth more than a perfect model on day 8.

> This plan supersedes the deck's slide-10 roadmap ("2–5 Dec train models, 6–8 Dec PWA"). We now build the rules-based app first and train models in parallel, so the app never waits on training.

---

## 1. Team Allocation (3 workstreams)

```mermaid
flowchart TD
    subgraph WA["Workstream A: ML"]
        A1["Dataset download + NTHU-DDD request"]
        A2["Python EAR/MAR/axis-fix reference + fixtures"]
        A3["MobileNetV2 eye-state + yawn"]
        A4["1D-CNN driving events"]
        A5["Quantised TF.js export + golden tests"]
    end

    subgraph WB["Workstream B: PWA + Fusion"]
        B1["PWA scaffold, camera + sensors, wake lock"]
        B2["Rules detectors + 10 s calibration"]
        B3["Fusion engine + Alert Manager"]
        B4["Drive UI, I'm OK, voice, trip summary"]
        B5["Replay mode + SessionRecorder"]
    end

    subgraph WC["Workstream C: Backend + Dashboard"]
        C1["FastAPI skeleton, schema, auth"]
        C2["Ingest, trips, SOS endpoints"]
        C3["Offline sync queue (with B)"]
        C4["Dashboard: drivers, trends, trips"]
        C5["Hotspots map, SOS live feed, deploy"]
    end

    A1 --> A2 --> A3 --> A4 --> A5
    B1 --> B2 --> B3 --> B4 --> B5
    C1 --> C2 --> C3 --> C4 --> C5
    A2 -. fixtures .-> B2
    A5 -. models .-> B4
    A5 & B5 & C5 --> Integration["Integration, evaluation, demo video, finale"]
```

---

## 2. Day-by-Day Execution Plan

### 4–5 Dec | Foundation, rules-based detectors, calibration
- [ ] Create monorepo (`ml/`, `app/`, `backend/`, `dashboard/`, `docs/`), lint configs, CI (lint + unit tests).
- [ ] **Go/No-Go gate (B, end of 4 Dec):** on the team's mid-range Android phone, the PWA shows the front camera with Face Landmarker at ≥ 15 fps **and** logs DeviceMotion + GPS over HTTPS. If fps < 10, drop to 320 px input before anything else.
- [ ] **A:** download MRL Eye, Mendeley, Ferreira; **send NTHU-DDD access request today**. Write Python reference for EAR, MAR, head pose and axis fix; export shared JSON fixtures.
- [ ] **B:** `LiveSource`, `SampleBus`, EAR/MAR/head pose, blink / long blink / microsleep / PERCLOS / yawn / look-away detectors, 10 s calibration with quality gates. Harsh brake / accel / turn rules on axis-fixed IMU.
- [ ] **C:** FastAPI skeleton, SQLite schema, device registration, `/healthz`, Pydantic models from `SPECIFICATION.md`.

### 5–7 Dec | Fusion, Alert Manager, driver UI
- [ ] **B:** Fatigue score, driving score, Driver Risk Score, agreement rule, safety overrides, full L0–L4 ladder with hysteresis and cooldowns. Unit tests from `SCORING_AND_ALERTS.md §10`.
- [ ] **B:** Drive screen (risk gauge, reasons, large I'M OK), alarm audio + vibration, English voice clips, trip summary screen. Speed vs OSM limit with IndexedDB cache.
- [ ] **B:** `SessionRecorder` (opt-in, local only) so the team can start collecting replay sessions early.
- [ ] **C:** trips, events batch ingest (idempotent), SOS endpoint, viewer tokens and scoping.

### 6–8 Dec | ML training in parallel (rules stay as fallback)
- [ ] **A:** Train eye-state and yawn MobileNetV2 (subject split), then 1D-CNN (trip split). Write `ml/reports/*.json`.
- [ ] **A:** Quantised TF.js export, size and accuracy checks, golden-input fixtures.
- [ ] **B + A:** load models in the app behind a feature flag; "basic mode" badge when a model fails.
- [ ] **Midpoint check (8 Dec):** demoable rules-only app end to end on a replay session; model metrics in hand.

### 8–9 Dec | Backend, dashboard, offline sync
- [ ] **C + B:** IndexedDB sync queue, retry with backoff, SOS fast path, `sms:` fallback.
- [ ] **C:** Dashboard: driver list, per-driver 30-day trend (Chart.js), trip timeline, SOS live feed with acknowledge, harsh-braking hotspots map (≥ 3 drivers per cell).
- [ ] **B:** Hindi and Kannada voice clips recorded and wired; language picker in onboarding.

### 9–11 Dec | Replay mode, tests, README, deploy, demo video
- [ ] **B:** `ReplaySource` (video + `sensors.jsonl`), replay screen with speed control and event overlay.
- [ ] **All:** record labelled replay sessions (parked and as a passenger only, see `DEMO_AND_EVALUATION.md`). Run `scripts/evaluate_replay.py`; tune thresholds; fill the evaluation table and model cards with real numbers.
- [ ] Deploy: app + dashboard on HTTPS static hosting, backend on a small VM or free-tier service, seeded demo fleet.
- [ ] Write `README.md`, record the 3-minute backup demo video, rehearse twice.

### 12 Dec | Grand Finale
- [ ] Code freeze the night before. Tag `v1.0-finale`.
- [ ] Live demo on the phone (replay mode as primary, live camera segment for the "wow"), backup video ready offline.

---

## 3. Definition of Done (per feature)
- Code merged with tests and lint passing.
- Thresholds in `config/thresholds.ts`, not inline.
- Works offline (airplane mode test) where it runs on the phone.
- The matching `docs/` file is updated if behaviour changed.

---

### 10 Dec | Advanced driver intelligence (beta)
- Built behind flags (off by default): personal baseline, fatigue trend, context, adaptive alert delivery. See `ADVANCED_INTELLIGENCE.md` §5 for what is still open (evaluation, Hindi prompt review, lead-time script).
- First to cut if time runs short: this whole layer (it is additive and off by default).

## 4. Risk Mitigation & Feature Cut Hierarchy

Cut strictly in this order. Never cut into the **DO NOT CUT** list.

1. **Cut 1 (first to drop):** TFLite export for Phase 2. Mention as roadmap only.
2. **Cut 2:** Hotspots map on the dashboard. Keep the backend query; show a static screenshot if needed.
3. **Cut 3:** Rest-stop lookup from OSM POIs. Use the generic "please stop at the next safe place" prompt.
4. **Cut 4:** Yawn MobileNetV2. MAR rule alone detects yawns.
5. **Cut 5:** 1D-CNN driving model. Threshold rules alone detect brake / accel / turn (report rules-only metrics honestly).
6. **Cut 6:** Kannada voice clips (keep Hindi + English). Use on-screen Kannada text.
7. **Cut 7:** Backend SSE. Dashboard polls every 10 s instead.

**DO NOT CUT:**
- Face landmarks + EAR / PERCLOS / microsleep detection (the core of Focus Area 03).
- Harsh brake / rapid acceleration / sharp turn rules and speeding check (the other half of the problem statement).
- Fusion engine with the agreement rule and safety overrides (our differentiator).
- Alert ladder up to SOS with the I'm OK button.
- Replay mode (our safe testing story and our demo fallback).
- "Video never leaves the phone" privacy guarantee.

| Risk | Early signal | Mitigation |
| :--- | :--- | :--- |
| NTHU-DDD access does not arrive | No reply by 6 Dec | Yawn fallback dataset + team clips; MAR rule ships anyway |
| Low fps on mid-range phone | Go/No-Go gate fails | 320 px input, classifier on alternate frames, rules only |
| iOS sensor permissions / no vibration | Testing on iPhone | Demo on Android; permission button on iOS; vibration is best-effort |
| False alarms in testing | Evaluation shows > 2 L2 alarms per hour on normal replays | Raise thresholds, lengthen hold times, rely on agreement rule |
| Live demo venue: bad network, bright stage lights | Rehearsal at venue | Everything runs offline; replay mode primary; backup video |
