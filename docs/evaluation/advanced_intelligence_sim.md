# Advanced intelligence: simulation evaluation (10 Dec 2026)

**What this is:** an end-to-end test of the beta layer through the real calibration, face-episode detector, scores, alert ladder and IntelligenceHub, driven by **simulated** drivers (`app/src/intelligence/eval/simulator.ts`). The simulator follows the qualitative findings on drowsiness (longer and more frequent slow blinks, lower eye openness, more yawns and nods as fatigue grows) plus confounders (bored yawns, mirror checks, face-tracking dropouts, squinting into the sun, day-to-day variation of the same driver).

**What this is not:** a measurement on real drivers. These numbers show the logic behaves as designed on a model of fatigue; they are **not** accuracy claims. Real accuracy needs labelled replays (spec §12.5, docs/DEMO_AND_EVALUATION.md E5).

Reproduce: `cd app && EVAL_N=100 npx vitest run src/intelligence/eval` (writes `advanced_intelligence_sim.json`).

| Item | Value |
| :--- | :--- |
| Code | branch `claude/project-thread-yujmo6`, after commit feced0c |
| Config | `app/src/config/intelligence.ts` (change log 10 Dec) |
| Tuning / test split | thresholds tuned on seeds 1000–3999; results below on **held-out** seeds 101000+ (different simulated drivers) |
| Trips | 100 per experiment, 15 fps face stream, 60 km/h |

## Fatigue trend

| Metric | Result (simulated) |
| :--- | :--- |
| Spoken trend warnings on 100 alert drivers (66.7 h) | **0 per hour** |
| Fatiguing drivers warned before severe fatigue (φ = 0.75) | **86 / 100** |
| Warning lead time before severe fatigue | median **3.1 min** (p10 0.7, p90 6.5) |
| Warnings before the fatigue onset (false early) | 2 / 100 trips |
| Warned before the existing ladder's first alarm after onset | 47 / 100 (median 0.4 min after it when both fire) |

The trend needs about 10 minutes of face data before it can speak; fatigue starting earlier than that is only covered by the existing rules.

## Personal baseline (6 learning trips of 12 min, then test trips of 15 min)

| Metric | Result (simulated) |
| :--- | :--- |
| Profiles active after 6 trips | 100 / 100 |
| Normal trips with a false "different from usual" insight | **1 / 100** |
| Drowsier trips (φ = 0.5) flagged (longer blinks or less open eyes) | **94 / 100** |
| Another driver's normal trip compared with this profile | flagged 36 / 99: profiles must not be shared, which is why Sajag asks who is driving |

## Efficiency

| Metric | Result |
| :--- | :--- |
| Engine time per face frame, layer off / all on | 2.8 µs / 3.9 µs (Node, cloud container) |
| Added by the layer | **about 1 µs per frame** (a 15 fps frame has a 66 ms budget; MediaPipe dominates) |
| Memory | bounded: trend keeps 180 ticks and the last 15 min of blinks; baseline reservoir 600 samples per metric; in-trip samples thinned |

Not measured here: battery and timing on a real phone (needs the team's device), and the 16×12 brightness thumbnail taken every 5 s (expected negligible).

## What the testing changed (10 Dec)

1. Event counts (long blinks, yawns, nods) now rise only on a Poisson z-score: raw rate differences fired on chance clusters of 2–3 events.
2. The trend also compares with the trip's own first 10 minutes, so a slow rise is not absorbed by the sliding window.
3. Eye-closure time and normal blink length count as separate indicators (the score still takes only their maximum, so nothing is counted twice).
4. Warning threshold 60 → 50, clear 45 → 35, indicator 0.5 → 0.4, blink-length scale 150 → 100 ms.
5. Baseline: a trip is compared through its trimmed mean against the day-to-day spread of past trips (the old comparison against single-sample spread missed real changes, and blink medians jumped a whole 67 ms frame). Insight threshold z 2 → 2.5.

## Observation about the existing detector (not changed)

The head-drop rule (6 Dec phone test) continues an eye closure while the face is lost. A blink of about 0.5 s followed by a 1.6 s face-tracking dropout at speed is therefore counted as a microsleep and raises L2 (a 0.35 s blink + 1.8 s dropout does not). This is by design to catch a driver nodding off sideways, but it is a possible false-alarm source on phones with unstable tracking. Left unchanged: it is a safety rule and needs the team's decision.
