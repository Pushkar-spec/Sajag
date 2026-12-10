# Sajag — Advanced Driver Intelligence Feature Specification

**Document type:** Product + system + implementation specification  
**Status:** Proposed implementation specification  
**Target:** Sajag driver app, risk/fusion engine, alert manager, local storage, replay tooling and dashboard  
**Product direction:** Maruti Suzuki-oriented safety intelligence layer  
**Version:** 1.0  
**Date:** 10 December 2026

---

## 0. Purpose and implementation rules

This document specifies four proposed capabilities:

1. Personalized Driver Baseline
2. Fatigue Trend Prediction
3. Context-Aware Risk Intelligence
4. Adaptive Alert Intelligence

It is intended to be detailed enough to guide implementation, code review, testing and a staged pilot.

### 0.1 Relationship to the existing Sajag system

Sajag already has an offline-first, on-device pipeline:

- `SignalSource` supplies live or replay samples to `SampleBus`.
- The face pipeline derives EAR, MAR, head pose, gaze-related features and fatigue events.
- The motion pipeline transforms phone-frame acceleration into vehicle-frame signals and derives driving events.
- GPS supplies speed and location context.
- The fusion engine combines fatigue and driving scores into a 0–100 Driver Risk Score.
- The alert manager applies the existing L0–L4 ladder.
- IndexedDB stores profiles, trips, events, OSM cache and sync queue.
- The backend receives scores/events, not camera video. Video recordings remain local and opt-in.

These four capabilities extend that architecture. They must not create a second independent detector, a second risk score, or a second alert ladder.

### 0.2 Source-of-truth rules

The existing `SCORING_AND_ALERTS.md` remains the source of truth for the current starting thresholds and alert ladder unless a reviewed change is made there.

The existing 10-second calibration is a short sensor/pose calibration. It is **not** sufficient to establish a statistically reliable long-term driver baseline. This specification separates:

- **Trip calibration:** short, per-session calibration needed to orient sensors and establish neutral face pose.
- **Personal baseline:** a longitudinal profile learned from multiple high-quality, low-risk observations across trips.

Do not silently replace current thresholds with personalized thresholds. Personalization should initially modify confidence, expected-range comparisons and coaching insights—not weaken safety overrides.

### 0.3 Non-goals

This specification does not authorize:

- Autonomous vehicle control, steering, braking or throttle actuation.
- Claims that Sajag prevents crashes or guarantees detection.
- Medical diagnosis of fatigue, sleep disorders or fitness to drive.
- Continuous cloud upload of camera frames, face landmarks or raw sensor streams.
- Automatic insurance pricing, driver ranking or employment decisions.
- Personalization that suppresses microsleep, high-risk look-away or other critical safety rules.
- Use of unvalidated weather, road-condition or traffic data as a safety-critical input.

### 0.4 Safety principle

**Personalization may make a warning earlier or more relevant. It must not make a critical warning later or less likely.**

The deterministic safety rules and narrow overrides remain active even when personalization, context providers, ML models or network connectivity fail.

---

# 1. Goals, users and success criteria

## 1.1 Product goals

| ID | Goal | Expected outcome |
|---|---|---|
| G-01 | Adapt to a driver's normal behaviour | Fewer irrelevant deviations and more meaningful insights |
| G-02 | Identify worsening fatigue patterns | Warn before a severe event where evidence supports it |
| G-03 | Interpret behaviour in context | Avoid treating every event as equally risky in every situation |
| G-04 | Deliver useful, non-distracting alerts | Improve comprehension and response without alarm fatigue |
| G-05 | Preserve offline-first operation | Core detection and alerts work without internet |
| G-06 | Preserve privacy | Raw camera/video and raw sensor streams remain on-device |
| G-07 | Support future OEM integration | Keep vehicle/context inputs behind stable interfaces |
| G-08 | Be measurable | Every feature has observable metrics and replay-based tests |

## 1.2 Primary users

- **Driver:** receives immediate warnings, break recommendations and personal trip insights.
- **Family member:** receives only explicitly shared, meaningful safety notifications.
- **Fleet manager:** receives appropriately scoped aggregate or operational safety information when a driver and organisation have consented.
- **Maruti product/engineering stakeholder:** evaluates reliability, affordability, integration readiness, privacy and customer value.

## 1.3 Success metrics

Metrics must be measured from labelled replay sessions and controlled pilot observations. Do not present target values as achieved results.

| Area | Metric | Definition |
|---|---|---|
| Detection | Event precision / recall | Per event type against labelled ground truth |
| False alarms | False alerts per driving hour | Alerts not supported by the agreed event definition |
| Prediction | Warning lead time | Time between first valid trend warning and labelled severe fatigue event |
| Prediction | Trend precision | Fraction of trend warnings followed by the defined fatigue escalation within the evaluation horizon |
| Personalization | Baseline coverage | Fraction of eligible trips with a valid baseline |
| Personalization | Improvement over generic | Difference in false alerts / event recall versus fixed thresholds |
| Context | Context availability | Fraction of trip time with valid context and confidence |
| Context | Context-induced regression | False positives or missed events caused by contextual modifiers |
| Alerts | Acknowledgement latency | Time from alert to driver acknowledgement, where measurable |
| Alerts | Repeat-alert rate | Repeated prompts for the same continuing condition |
| Runtime | Processing latency | Added processing time per sample/window |
| Runtime | Battery | Battery consumption per hour |
| Reliability | Offline continuity | Core monitoring duration with network disabled |
| Privacy | Sensitive-data leakage | Confirmed raw frame / face feature / raw sensor data sent to backend; target is zero |

### 1.3.1 Suggested initial engineering gates

These are proposed release gates, not claims about current performance. The team should confirm thresholds against device capability and labelled data before locking them.

- No increase in missed critical microsleep alerts versus the current deterministic baseline.
- No critical alert suppressed by personalized thresholds or adaptive notification preferences.
- Context unavailable or stale must produce neutral fallback behaviour, not a lower risk score.
- Personalization must be disabled when baseline quality is insufficient.
- Trend prediction must be evaluated on held-out drivers/sessions, not only on sessions used to build the baseline.
- New processing should fit within the existing phone performance budget or have a documented degradation mode.

---

# 2. System placement and high-level architecture

## 2.1 Proposed pipeline

```mermaid
flowchart TD
    A[LiveSource / ReplaySource] --> B[SampleBus]
    B --> C[Face pipeline]
    B --> D[Motion + GPS pipeline]
    C --> E[Face features + fatigue episodes]
    D --> F[Driving events + speed]
    E --> G[Personal Baseline Engine]
    F --> G
    E --> H[Fatigue Trend Engine]
    F --> H
    B --> I[Context Provider]
    I --> J[Context State + Confidence]
    G --> K[Personalized Evidence]
    H --> K
    J --> L[Context Modifiers]
    K --> M[Existing Fusion Engine]
    L --> M
    M --> N[Existing deterministic Safety Rules]
    N --> O[Alert Policy / Alert Manager]
    O --> P[Voice / Beep / Vibration / Rest recommendation]
    O --> Q[Local event and trip store]
    Q --> R[Existing sync worker]
    R --> S[FastAPI: scores and events only]
    S --> T[Dashboard / trip insights]
```

## 2.2 Responsibilities

| Component | Responsibility | Must not do |
|---|---|---|
| Face pipeline | Produce existing face features and episodes | Learn or mutate personal baseline directly |
| Motion pipeline | Produce vehicle-frame motion features and events | Infer driver identity |
| Personal Baseline Engine | Maintain quality-gated per-driver reference distributions | Change critical safety thresholds |
| Fatigue Trend Engine | Detect sustained worsening patterns and estimate trend confidence | Claim medical diagnosis or guaranteed prediction |
| Context Provider | Resolve time, trip duration, road class, speed-limit and optional environmental context | Block real-time safety pipeline on network |
| Context Engine | Add bounded, explainable context modifiers | Turn missing data into evidence of safety |
| Fusion Engine | Calculate the single Driver Risk Score | Duplicate scoring in each feature |
| Safety Rule Evaluator | Apply mandatory overrides and deterministic escalation | Be bypassed by user preferences |
| Alert Policy | Choose the least distracting valid presentation for a risk level | Downgrade risk level or suppress critical safety actions |
| Persistence | Store versioned profile, summaries and events locally | Store raw video in cloud |
| Backend | Receive permitted scores/events and serve authorized views | Receive camera frames or face landmarks |

## 2.3 Runtime ordering

For each session-clock tick:

1. Receive samples from `SampleBus`.
2. Run existing face/motion/GPS detectors.
3. Validate sample freshness, sensor accuracy and calibration state.
4. Update rolling feature windows.
5. Update personal baseline only when baseline-learning eligibility is satisfied.
6. Calculate personal deviation features.
7. Update fatigue trend state.
8. Resolve current context and its confidence.
9. Calculate existing fatigue and driving scores.
10. Apply bounded context adjustment to the risk inputs or risk score, according to the configured policy.
11. Run existing fusion formula.
12. Run mandatory safety overrides and existing L0–L4 state machine.
13. Select alert presentation strategy.
14. Persist state transitions and events locally.
15. Sync only permitted event/summary fields when online.

**Important:** Steps 5–8 must not delay steps 9–12. If a feature computation is late, use its last valid state only within its freshness limit; otherwise use neutral fallback.

---

# 3. Shared domain model and configuration

## 3.1 Shared design principles

- TypeScript strict mode remains enabled.
- Session-clock timestamps remain milliseconds (`performance.now()` live; replay video time in replay).
- Every derived value must carry quality/confidence and provenance where appropriate.
- Use explicit `null` for unavailable measurements. Do not encode missing data as zero.
- Use versioned profile/config schemas so future app versions can migrate data safely.
- Use deterministic pure functions for feature calculations where possible.
- Keep safety thresholds in configuration, not scattered magic numbers.
- All thresholds are starting values until validated against labelled data.

## 3.2 Proposed shared types

The following are proposed additions to `app/src/types.ts`. Adapt names to existing repository conventions before implementation.

```typescript
export type Confidence = 'low' | 'medium' | 'high';

export interface Measurement<T> {
  value: T | null;
  confidence: Confidence;
  observedAt: number;       // session-clock milliseconds
  source: string;           // e.g. "face", "gps", "osm", "device-clock"
  valid: boolean;
  reason?: string;
}

export interface PersonalMetricBaseline {
  metric: string;
  sampleCount: number;
  median: number;
  mad: number;              // median absolute deviation
  p10: number | null;
  p90: number | null;
  updatedAt: string;
  quality: Confidence;
}

export interface PersonalBaselineProfile {
  schemaVersion: 1;
  profileId: string;
  driverLocalId: string;    // local pseudonymous identifier; never a name
  createdAt: string;
  updatedAt: string;
  baselineVersion: number;
  status: 'collecting' | 'provisional' | 'active' | 'stale' | 'disabled';
  metrics: Record<string, PersonalMetricBaseline>;
  eligibleTripCount: number;
  excludedTripCount: number;
  lastEligibleTripAt: string | null;
  qualityNotes: string[];
}

export interface PersonalDeviation {
  metric: string;
  currentValue: number;
  baselineMedian: number;
  robustZScore: number;
  direction: 'higher' | 'lower' | 'outside_range';
  confidence: Confidence;
}

export interface FatigueTrendState {
  startedAt: number | null;
  windowMs: number;
  trendScore: number;       // 0–100, trend evidence only; not Driver Risk Score
  slope: number | null;
  confidence: Confidence;
  indicators: string[];
  status: 'stable' | 'worsening' | 'persistent' | 'insufficient_data';
  lastUpdatedAt: number;
}

export type DrivingContext = {
  localTimeBucket: 'day' | 'evening' | 'night' | 'unknown';
  tripDurationMs: number | null;
  continuousDrivingMs: number | null;
  roadClass: Measurement<string>;
  speedLimitKmh: Measurement<number>;
  speedKmh: Measurement<number>;
  weather: Measurement<'rain' | 'clear' | 'fog' | 'unknown'>;
  lighting: Measurement<'daylight' | 'low_light' | 'dark' | 'unknown'>;
  contextConfidence: Confidence;
};

export interface ContextAdjustment {
  factor: string;
  multiplier: number;
  applied: boolean;
  reason: string;
  confidence: Confidence;
}

export type AlertChannel = 'visual' | 'beep' | 'voice' | 'vibration' | 'rest_prompt' | 'sos';

export interface AlertDeliveryRecord {
  id: string;
  alertLevel: 0 | 1 | 2 | 3 | 4;
  selectedChannels: AlertChannel[];
  promptKey: string;
  startedAt: string;
  acknowledgedAt: string | null;
  dismissedAt: string | null;
  outcome: 'acknowledged' | 'expired' | 'cancelled' | 'escalated' | 'unknown';
  policyVersion: string;
}
```

### 3.2.1 Type integration notes

- Existing `CalibrationProfile` remains the per-session calibration record.
- `PersonalBaselineProfile` is a separate long-lived record.
- Existing `RiskState` remains the authoritative current risk state. Add optional explainability fields only through a reviewed schema migration.
- Existing `RiskEvent` and backend `EventType` should be extended only when a new event is needed. Avoid sending high-frequency trend samples as events.
- Do not put raw EAR sequences, face landmarks, video frames, audio or full-resolution sensor streams in `RiskEvent`.

## 3.3 Proposed configuration structure

Suggested file: `app/src/config/intelligence.ts` (or merge into the repository's existing config layout).

```typescript
export const intelligenceConfig = {
  personalization: {
    enabled: true,
    minEligibleTrips: 5,
    minSamplesPerMetric: 100,
    maxProfileAgeDays: 90,
    staleAfterDays: 30,
    robustZClip: 4,
    minMadEpsilon: 0.01,
    updateRate: 0.05,
    requireDriverConfirmation: true,
  },
  fatigueTrend: {
    shortWindowMs: 5 * 60_000,
    longWindowMs: 15 * 60_000,
    minCoverage: 0.70,
    minIndicators: 2,
    warningThreshold: 60,
    persistenceMs: 60_000,
    cooldownMs: 10 * 60_000,
  },
  context: {
    maxContextAgeMs: 5 * 60_000,
    maxRiskMultiplier: 1.15,
    minRiskMultiplier: 1.0,
    unknownContextMultiplier: 1.0,
    requireSpeedAccuracyM: 20,
  },
  adaptiveAlerts: {
    enabled: true,
    l1RepeatCooldownMs: 60_000,
    channelPreferenceCanAffectL1: true,
    channelPreferenceCanAffectL2Plus: false,
    neverSuppressCritical: true,
  },
} as const;
```

**These values are initial engineering placeholders.** Confirm them through replay evaluation and device testing. Keep existing safety thresholds in `thresholds.ts` and do not duplicate them here.

---

# 4. Feature 1 — Personalized Driver Baseline

## 4.1 Objective

Build a local, consent-based profile of a driver's normal observable behaviour. Use it to identify meaningful deviations from that driver's own historical range.

The purpose is not to decide that one person is inherently a safe or unsafe driver. It is to understand whether the current observations differ from that person's reliable baseline.

## 4.2 User stories

- As a driver, I can opt into a personal baseline so Sajag can tailor non-critical insights to my normal patterns.
- As a driver, I can see whether my baseline is still being collected, provisional, active or stale.
- As a driver, I can reset or delete my personal baseline.
- As a driver, I am not penalized when data quality is poor or my baseline is incomplete.
- As a driver, critical safety alerts still work if personalization is disabled.

## 4.3 Metrics eligible for baseline learning

Only learn metrics that are sufficiently stable, interpretable and measurable.

| Metric | Source | Baseline representation | Notes |
|---|---|---|---|
| Open-eye EAR | Face features | Median and MAD while eyes confidently open | Do not learn during blinks or low-confidence frames |
| Blink duration | Eye episode detector | Median, p90 and distribution | Requires enough valid blink episodes |
| Neutral yaw/pitch | Face landmarks | Median and spread | Existing per-session neutral pose remains authoritative for that trip |
| Head movement variability | Face features | Robust spread over valid windows | Do not treat purposeful mirror checks as fatigue by themselves |
| Typical braking intensity | Vehicle-frame IMU | Median/p90 of valid braking episodes | Exclude potholes, speed breakers and poor axis calibration |
| Typical acceleration intensity | Vehicle-frame IMU | Median/p90 of valid acceleration episodes | Separate vehicle/mounting changes |
| Typical lateral acceleration | Vehicle-frame IMU | Distribution by valid turn/swerve class | Avoid learning road-induced shocks as driver style |
| Typical trip duration | Trip summaries | Median and p90 | Context only; not evidence of fatigue by itself |

Do not initially baseline:
- Raw face images, face embeddings or identity recognition.
- Emotion, personality or inferred health conditions.
- Unverified sleep quality.
- Driving behaviour from a different driver sharing the same phone unless the driver explicitly selects a separate local profile.

## 4.4 Learning eligibility and quality gates

A sample may update a metric only if all required gates pass.

### Face metric gates

- Face is detected and landmarks pass existing quality checks.
- Lighting and face visibility are adequate.
- The frame is not part of a long blink, microsleep, yawn, head nod or look-away episode when learning normal values.
- No camera movement or phone remount is detected.
- The sample is not from replay unless explicitly in a test-only profile.
- The driver profile selected for the trip is confirmed.

### Motion metric gates

- `CalibrationProfile.quality === 'good'`.
- Phone axis orientation is valid.
- GPS/speed is sufficiently accurate where speed context is required.
- Event is classified with adequate confidence.
- No known pothole/speed-breaker rejection condition is active.
- The sample is not from replay for production profile updates.
- Phone remount or vehicle change triggers revalidation.

### Trip eligibility

A trip can contribute to baseline learning only when:
- Driver has opted in.
- The profile identity has been selected/confirmed.
- Minimum sensor coverage is met.
- No data corruption or replay source is present.
- The trip has enough valid observations for the metric being updated.

Do not require a trip to be entirely risk-free. Instead, exclude the affected event/window from normal-behaviour learning and retain valid unaffected windows.

## 4.5 Baseline algorithm

Use robust statistics because driving data contains outliers.

For a metric with observations \(x_1, ..., x_n\):

1. Filter invalid samples using the quality gates.
2. Compute the median.
3. Compute median absolute deviation (MAD).
4. Optionally compute p10 and p90 for a human-readable reference range.
5. Store sample count, update time and quality.
6. Compare current values with the baseline using a robust deviation score.

Robust deviation:

```text
robust_z = (current_value - baseline_median)
           / max(1.4826 * MAD, minimum_epsilon)
```

Interpretation:
- `robust_z` near zero: close to the personal median.
- Positive: above the personal median.
- Negative: below the personal median.
- Large absolute values: unusual relative to that driver's observed distribution.

The direction of risk is metric-specific. For example, a longer blink duration may be concerning, while a larger open-eye EAR is not necessarily concerning. Define direction per metric in a registry; do not use `abs(robust_z)` as a universal risk rule.

### Online update

Use a bounded update method such as an exponentially weighted update or a bounded rolling sample reservoir. Do not allow a single trip to radically shift the baseline.

Recommended first implementation:
- Keep a capped local sample reservoir per metric.
- Recompute median/MAD after an eligible trip.
- Limit how much the baseline can change per trip.
- Store a baseline version and update reason.
- Make the update deterministic and testable.

A later optimisation may use streaming quantile estimation if memory becomes an issue.

## 4.6 Personal deviation output

The engine returns `PersonalDeviation[]` plus an overall quality state.

It must include:
- Metric name.
- Current value.
- Personal median and range.
- Robust deviation score.
- Direction.
- Confidence.
- Whether the metric is eligible to influence a non-critical insight.

The output is explanatory evidence. It must not directly trigger L2/L3/L4.

## 4.7 Baseline lifecycle

```mermaid
stateDiagram-v2
    [*] --> disabled
    disabled --> collecting: driver opts in
    collecting --> provisional: minimum samples reached
    provisional --> active: quality and trip gates pass
    active --> stale: no recent eligible observations
    stale --> active: refreshed with valid observations
    collecting --> disabled: driver opts out
    provisional --> disabled: driver resets
    active --> disabled: driver resets / deletes
```

Suggested lifecycle:
- `disabled`: no profile or consent withdrawn.
- `collecting`: collect eligible local observations.
- `provisional`: enough observations for limited comparison, not all metrics active.
- `active`: baseline quality meets per-metric gates.
- `stale`: baseline too old or conditions changed; do not use it until revalidated.

A profile may have some active metrics and some unavailable metrics. Do not make the entire profile unusable because one sensor is unavailable.

## 4.8 Driver and vehicle changes

Potential changes:
- Different driver.
- Different vehicle.
- Phone moved to a new mount position.
- Camera orientation changed.
- Phone hardware changed.

Required behaviour:
- Ask the user to confirm the active driver profile at trip start if ambiguity exists.
- Re-run trip calibration when the mount/orientation changes.
- Keep motion baselines scoped by vehicle/mount profile where feasible.
- Keep face metrics scoped to the local driver profile.
- Do not merge two drivers' profiles automatically.
- Do not infer driver identity from face recognition.

## 4.9 Persistence

Store the baseline in IndexedDB, in a dedicated versioned store or in the existing `profile` store after reviewing migration impact.

Proposed store:

| Store | Key | Contents | Cloud sync |
|---|---|---|---|
| `personal_baselines` | `profileId` | Versioned robust statistics and quality metadata | No by default |

Migration requirements:
- Validate schema version on read.
- Migrate known older versions deterministically.
- If migration fails, disable personalization safely and preserve existing safety monitoring.
- Provide reset/delete action.
- Never persist raw face frames to build the baseline.

## 4.10 UI requirements

### Driver app

- Consent explanation before enabling.
- Status: Collecting / Provisional / Active / Needs refresh / Off.
- Explain what is learned and what is not collected.
- Show a simple personal comparison only when enough data exists.
- Allow reset and opt-out.
- Do not show a confusing numerical "driver quality" or personality label.

### Trip summary

- "Different from your usual pattern" explanations.
- Show only reliable deviations.
- Separate observed facts from recommendations.

## 4.11 Tests and acceptance criteria

- Baseline does not update from invalid face frames.
- Baseline does not update from low-quality axis calibration.
- A long blink does not become part of the normal blink baseline.
- A phone remount invalidates/revalidates motion baseline as designed.
- Two local driver profiles remain isolated.
- Baseline reset removes local statistics.
- Offline baseline learning works.
- No baseline raw samples or face data are sent to backend.
- Incomplete/stale baseline falls back to generic existing thresholds.
- Personalization cannot suppress a microsleep override.
- On held-out sessions, personalized comparison is evaluated against generic thresholds.

---

# 5. Feature 2 — Fatigue Trend Prediction

## 5.1 Objective

Identify a sustained worsening pattern before a severe fatigue event, using multiple time-based signals.

This feature is a **trend warning**, not a promise to predict an exact microsleep or crash. It should report "fatigue indicators are increasing" rather than "you will fall asleep."

## 5.2 Inputs

Existing face pipeline signals:
- PERCLOS over the existing 60-second window.
- Long blink count over a rolling window.
- Blink duration statistics.
- Yawn count.
- Head nod count.
- Look-away / face-lost episodes.
- Current fatigue score `F`.
- Optional personal deviations from Feature 1.

Existing driving pipeline signals:
- Driving score `D`.
- Recent harsh brake, rapid acceleration, sharp turn and swerve events.
- Speed and trip duration.
- Context confidence from Feature 3.

Do not treat harsh braking or swerving as direct proof of fatigue. They are corroborating driving instability signals only.

## 5.3 Window design

Maintain at least two windows:
- Short window: detects recent change.
- Long window: establishes whether the change is sustained.

Initial proposal:
- 5-minute short window.
- 15-minute long window.
- Update trend state every 5 seconds.
- Require adequate face-data coverage.
- Use event timestamps and sample timestamps from the session clock.

These are configurable starting values and must be validated against replay data.

## 5.4 Trend features

For each window calculate:
- Mean and maximum PERCLOS.
- Long blink rate per minute.
- Yawn rate per minute.
- Head nod rate per minute.
- Median blink duration and slope.
- Fatigue score mean, max and slope.
- Face-data coverage.
- Number of independent fatigue indicators.
- Optional personal deviation confidence.

Trend slope should be computed from time-stamped values, not from arbitrary sample order. A simple least-squares slope over the window is sufficient for an initial implementation. Robust regression can be considered if outliers destabilise the result.

## 5.5 Trend score

Keep the trend score separate from the existing Driver Risk Score.

Proposed initial model:

```text
trend_evidence =
    weighted combination of:
      normalized PERCLOS increase
      long-blink-rate increase
      yawn-rate increase
      head-nod-rate increase
      fatigue-score slope
      reliable personal deviations

trend_score = clamp(trend_evidence, 0, 100)
```

Requirements:
- Weights must live in config.
- Missing features are omitted and remaining weights renormalized only if coverage remains sufficient.
- No feature with low confidence may contribute as if it were a confirmed event.
- Avoid double-counting correlated signals. For example, PERCLOS and closed-eye duration are related.
- A trend warning requires multiple independent fatigue indicators or a validated single high-confidence indicator.
- Existing microsleep and safety override rules remain immediate and independent of trend prediction.

Do not ship arbitrary weights as scientifically validated. Tune them with labelled replay sessions and document the dataset split and limitations.

## 5.6 Trend states

```mermaid
stateDiagram-v2
    [*] --> insufficient_data
    insufficient_data --> stable: enough valid samples
    stable --> worsening: trend threshold + persistence met
    worsening --> persistent: elevated trend remains
    worsening --> stable: trend recovers with hysteresis
    persistent --> stable: trend remains below clear threshold
    stable --> insufficient_data: coverage lost / data stale
    worsening --> insufficient_data: coverage lost / data stale
```

Definitions:
- `insufficient_data`: not enough valid data or coverage.
- `stable`: adequate data, no sustained worsening.
- `worsening`: trend threshold exceeded for required persistence.
- `persistent`: trend remains elevated and a break recommendation may be appropriate.

Use hysteresis:
- Enter `worsening` at the configured threshold.
- Clear only below a lower threshold for a defined duration.
- Do not flicker between states on every update.

## 5.7 Alert interaction

- Trend warning can generate an L1-style informational voice prompt or a non-blocking rest recommendation.
- Trend score alone must not directly trigger L2 or L4.
- Existing deterministic fatigue score, PERCLOS and microsleep rules continue to trigger their established levels.
- If trend evidence coincides with existing L2/L3 conditions, include trend evidence in the explanation but do not double-count it as another independent event unless validated.
- Respect alert cooldowns and the alert policy in Feature 4.

Example prompt:
"Your fatigue indicators have been increasing. Please consider taking a break at a safe place."

Do not use:
- "You are about to fall asleep."
- "You are medically fatigued."
- "You will have an accident."

## 5.8 Persistence and event handling

Persist:
- Trend state transitions.
- Trend score summary at selected intervals or trip summary.
- Evidence labels and confidence.
- Alert delivery record if a prompt is emitted.

Do not persist every 5-second raw window as a backend event. Local rolling buffers can be discarded after aggregation.

Suggested new event type, subject to review:
- `fatigue_trend_warning`

If event schema expansion is not desired for the first increment, represent the warning as an existing `rest_suggested` event with a structured reason in a versioned local record. Do not overload `RiskEvent.type` with an undocumented string.

## 5.9 Tests and acceptance criteria

- Synthetic increasing PERCLOS and blink duration produce worsening trend only after persistence is met.
- Stable noisy signals do not repeatedly trigger warnings.
- Insufficient coverage returns `insufficient_data`.
- Missing camera data does not become zero fatigue.
- Trend clears using hysteresis.
- Trend score alone cannot trigger L2/L4.
- A microsleep still triggers the existing immediate safety path even when trend data is unavailable.
- Replay test includes stable, gradually worsening, sudden microsleep and noisy false-positive scenarios.
- Evaluate warning lead time and false warnings per hour on held-out sessions.

---

# 6. Feature 3 — Context-Aware Risk Intelligence

## 6.1 Objective

Interpret the same detected behaviour differently only when there is reliable evidence that the driving context changes its risk.

Context should improve relevance, not become a source of speculative risk. Missing or uncertain context must fall back to existing scoring.

## 6.2 Context dimensions

| Context | Source | Freshness / quality requirement | Initial use |
|---|---|---|---|
| Local time | Device clock | Valid timezone and clock | Night context |
| Continuous driving duration | Sajag trip/session clock | No unexplained session gap | Long-trip context |
| Current speed | GPS or future vehicle signal | Existing GPS accuracy gate | Speed-dependent safety overrides |
| Road class | OSM cache / map lookup | Fresh cached match and location accuracy | City/highway explanation |
| Speed limit | OSM `maxspeed` | Valid road match; fallback labelled advisory | Existing speeding detector |
| Lighting | Camera exposure / local time | Reliable classification; unknown allowed | Explain face model confidence |
| Weather | Trusted provider or future vehicle sensor | Timestamped, location-matched and fresh | Optional future modifier only |
| Road condition | Trusted external/vehicle source | Validated source required | Future-only; do not infer from isolated IMU event |

## 6.3 Context availability contract

Every context field must include:
- Value or `null`.
- Source.
- Observation timestamp.
- Confidence.
- Validity/freshness.
- Reason if unavailable.

Never assume:
- No weather report means clear weather.
- No OSM speed limit means there is no speed limit.
- GPS speed of zero means the vehicle is definitely stationary when GPS accuracy is poor.
- A road is a highway solely because speed is high.
- A driver is fatigued solely because it is night.

## 6.4 Context policy

### Phase 1: use context for explanation and bounded adjustment

Existing scoring already includes night and long-trip multipliers. Do not add duplicate multipliers.

First implementation should:
- Centralize context calculation.
- Make the existing night and long-trip factors explicit and explainable.
- Reuse the existing speeding and speed-dependent override inputs.
- Use road class and lighting primarily for confidence and explanation.
- Keep weather and road-condition modifiers disabled until validated.

### Phase 2: introduce bounded modifiers only after evaluation

If evaluation supports it, introduce a context modifier with:
- Configurable minimum and maximum.
- Per-factor confidence.
- Explicit reason.
- No modifier when source is stale or unknown.
- A cap on combined adjustment.
- Tests proving critical events remain unaffected.

Suggested initial policy:
- Context may increase non-critical risk modestly when a validated context indicates higher exposure.
- Context must not reduce risk below the existing baseline score.
- Context must never suppress an override or reduce the alert level required by deterministic rules.
- Do not stack night and long-trip multipliers twice.

## 6.5 Context combination

Use a deterministic policy registry rather than nested `if` statements scattered across detectors.

```typescript
interface ContextRule {
  id: string;
  evaluate(context: DrivingContext): ContextAdjustment;
}

interface ContextResult {
  adjustments: ContextAdjustment[];
  combinedMultiplier: number;
  confidence: Confidence;
  explanations: string[];
}
```

Rules should be independently testable:
- `night_time`: reuse existing local-time window.
- `long_trip`: reuse existing continuous-driving duration.
- `speed_limit`: reuse existing OSM speed-limit logic and advisory fallback.
- `low_light`: lower face-model confidence or explain limitations; do not automatically increase fatigue score.
- `rain`: disabled until a reliable provider and validation data exist.
- `road_class`: use for context-aware wording and analysis before risk-score modification.

## 6.6 Stale and missing data behaviour

- If GPS accuracy exceeds the existing accepted threshold, do not use the location for road matching.
- If OSM lookup is unavailable, use the existing advisory road-class fallback or mark unknown.
- If weather is stale, mark unknown.
- If device clock is invalid, do not apply time-of-day multiplier.
- If session continuity is interrupted, do not count the offline gap as continuous driving without evidence.
- If all context is missing, existing generic scoring remains unchanged.

## 6.7 Offline operation

- Use the existing OSM cache in IndexedDB.
- Cache only the minimum context metadata needed for the current trip.
- Network lookup must be asynchronous and must never block the safety pipeline.
- Use last-known values only within their freshness window.
- Show "context unavailable" internally; do not imply a confirmed road or weather condition.

## 6.8 UI and explainability

For each applied adjustment, store a human-readable reason, for example:
- "Night-time driving context."
- "Continuous driving duration exceeded the configured threshold."
- "Speed-limit comparison is advisory because the road has no mapped limit."
- "Low-light conditions reduced confidence in camera observations."

The UI should distinguish:
- Observed event.
- Context used.
- Inference made.
- Confidence.

## 6.9 Tests and acceptance criteria

- Existing night and long-trip factors are applied exactly once.
- Unknown weather does not become clear weather.
- Stale GPS does not trigger road matching.
- Missing OSM data does not create a false speed-limit violation.
- Context provider latency does not delay alerts.
- Context adjustment remains within configured bounds.
- Context never reduces critical alert level.
- No context data means the existing risk output is unchanged.
- Replay fixtures cover day/night, city/highway, missing GPS, stale OSM and low-light face quality.

---

# 7. Feature 4 — Adaptive Alert Intelligence

## 7.1 Objective

Choose an effective alert presentation while preserving the existing alert level and safety escalation rules.

This feature adapts **how** an alert is delivered, not **whether a critical safety condition deserves an alert**.

## 7.2 Separate risk decision from delivery decision

Keep two distinct decisions:

1. **Risk decision:** existing fusion + deterministic safety rules determine L0–L4.
2. **Delivery decision:** alert policy chooses channels, language, wording and repetition timing permitted for that level.

The delivery policy must never change `RiskState.level`.

## 7.3 Alert channels

- Visual: large, glanceable status; do not require reading while moving.
- Beep: short non-verbal prompt.
- Voice: concise spoken instruction in configured language.
- Vibration: supplementary channel where supported.
- Rest prompt: recommendation to stop only at a safe location.
- SOS: existing explicit countdown and emergency workflow.

## 7.4 Policy by alert level

| Level | Risk meaning | Permitted delivery behaviour |
|---|---|---|
| L0 | Monitoring | Quiet status; no sound |
| L1 | Soft alert | Select concise voice/beep/visual combination; apply repeat cooldown |
| L2 | Alarm | Mandatory high-salience alert using existing loud alarm/vibration/full-screen behaviour; no preference-based suppression |
| L3 | Rest recommendation | Clear voice instruction and safe stopping guidance; do not direct driver to interact with map while moving |
| L4 | SOS escalation | Preserve existing countdown, I'M OK cancellation and offline SMS fallback exactly |

Existing level triggers, hysteresis, cooldown semantics, parked behaviour and safety overrides remain authoritative.

## 7.5 Driver preferences

Preferences may include:
- Preferred language (`hi`, `kn`, `en` as currently supported).
- Voice enabled/disabled for non-critical L1 prompts, subject to safe defaults.
- Haptic support.
- Volume category if supported by platform APIs.
- Accessibility preferences.

Restrictions:
- User preference cannot disable critical L2+ safety alerts.
- App cannot assume it can override system volume or Do Not Disturb.
- If audio is unavailable, use available permitted fallback channels.
- Never require the driver to navigate settings while moving.
- Apply preference changes only while parked or before trip start.

## 7.6 Learning from alert outcomes

Possible observations:
- Alert acknowledged.
- I'M OK pressed.
- Alert expired.
- Alert escalated.
- Channel unavailable.
- User-selected preference.

Do not interpret an acknowledgement as proof that the driver is safe. Do not automatically learn that a channel is ineffective because the driver did not press a button.

Initial release:
- Use explicit user preferences and deterministic channel fallback.
- Record outcomes locally for evaluation.
- Do not run online reinforcement learning or automatically weaken prompts.

Future release:
- Compare channel effectiveness in consented, controlled evaluations.
- Consider personalising only L1 wording/channel and repetition.
- Require a reviewed policy version and safety regression tests before rollout.

## 7.7 Alert state and idempotency

Every alert instance needs a stable ID and policy version.

Required properties:
- Same continuing condition must not create unlimited duplicate alerts.
- Escalation creates a state transition, not an unrelated alert instance.
- Acknowledgement is linked to the active alert ID.
- I'M OK continues to follow existing level-specific cooldown semantics.
- A higher level can still fire when a lower-level cooldown is active.
- Safety overrides are not suppressed by adaptive preferences.
- SOS uses the existing idempotency key and retry behaviour.

## 7.8 Alert policy interface

```typescript
interface AlertPolicyInput {
  riskLevel: 0 | 1 | 2 | 3 | 4;
  riskReasons: string[];
  language: 'hi' | 'kn' | 'en';
  capabilities: {
    audio: boolean;
    vibration: boolean;
    screen: boolean;
  };
  preferences: {
    l1VoiceEnabled: boolean;
    l1HapticEnabled: boolean;
  };
  activeAlertId: string | null;
  policyVersion: string;
}

interface AlertPolicyOutput {
  channels: AlertChannel[];
  promptKey: string;
  repeatAfterMs: number | null;
  mandatory: boolean;
  fallbackChannels: AlertChannel[];
}
```

The policy returns delivery instructions only. It cannot return a different risk level.

## 7.9 Failure handling

- Audio playback fails: use vibration/visual fallback as permitted.
- Vibration unsupported: continue with audio/visual.
- Language asset missing: use the configured fallback language and log the missing asset.
- Screen is unavailable/locked: continue audio/vibration where supported.
- Network unavailable: all local alerts still work; SOS follows existing offline SMS fallback.
- Alert policy throws: use a conservative default delivery policy for the current level.
- Preferences unavailable: use safe defaults.

## 7.10 UI requirements

- Settings page accessible only while parked or before trip start.
- Explain which alerts cannot be disabled.
- Show language and accessibility preferences.
- Large I'M OK control remains accessible at L2+.
- Do not place a complicated interaction in front of a moving driver.
- Do not show a notification that invites reading or typing while moving.

## 7.11 Tests and acceptance criteria

- L2 remains loud/mandatory regardless of L1 preferences.
- L3 and L4 retain existing behaviour.
- Missing audio falls back safely.
- Duplicate alert conditions do not spam.
- A higher level can escalate during a lower-level cooldown.
- I'M OK cancels the correct active countdown only.
- SOS remains idempotent.
- Alert policy failure uses conservative fallback.
- No preference update is required during a trip.
- Replay tests verify alert timing and delivery channels.

---

# 8. Cross-feature interaction rules

## 8.1 Priority order

When signals conflict, apply this priority:

1. Existing deterministic critical safety overrides.
2. Existing fusion and alert ladder.
3. Validated context adjustments within bounds.
4. Trend evidence for early, non-critical warnings.
5. Personal baseline comparisons for explanation and non-critical tailoring.
6. Alert channel preferences for permitted delivery choices.

## 8.2 Conflict examples

| Situation | Required behaviour |
|---|---|
| Personal baseline says current blink duration is normal, but microsleep threshold is crossed | Existing microsleep safety rule wins |
| Trend engine says stable, but current high-confidence microsleep occurs | Immediate existing override |
| Night context unavailable | Do not apply night multiplier; use configured fallback |
| GPS unavailable but camera detects microsleep | Camera safety path continues |
| Baseline is stale | Generic thresholds remain active |
| Driver disables L1 voice | Use permitted L1 alternative; L2+ unchanged |
| Weather provider says rain but timestamp is stale | Treat weather as unknown |
| Adaptive alert engine crashes | Conservative delivery fallback; risk state unchanged |

## 8.3 Single source of truth

- One `FatigueState`.
- One `DrivingState`.
- One `RiskState`.
- One risk score.
- One alert ladder.
- One active alert state machine.

New features contribute evidence and policy inputs; they do not create competing state machines.

---

# 9. Storage, API and privacy design

## 9.1 Local storage additions

| Store | Proposed content | Leaves device? |
|---|---|---|
| `personal_baselines` | Versioned personal metric distributions | No by default |
| `trip_intelligence` | Per-trip trend summary, context explanation and baseline quality | Only a deliberately minimized summary if explicitly approved |
| `alert_history` | Alert delivery outcomes and policy version | No by default; aggregate only if approved |
| Existing `events` | Existing risk events plus reviewed new event types | Existing sync policy applies |

Use IndexedDB transactions for profile updates and trip-summary writes. Avoid partial writes that could leave a corrupted baseline.

## 9.2 Backend changes

The first implementation should be primarily on-device. Do not add backend endpoints merely because a feature exists.

If a later Maruti pilot requires aggregate evaluation:
- Add a separately versioned, opt-in aggregate insight payload.
- Do not upload personal baseline distributions by default.
- Do not upload raw sensor streams, face landmarks, images or video.
- Apply authorization and data-retention rules.
- Keep existing device-key and viewer-token scoping.
- Validate all fields with strict Pydantic models (`extra='forbid'`).
- Add idempotency for event ingestion.

Potential future endpoint (not required for initial release):

```text
POST /api/v1/trips/{trip_id}/intelligence-summary
```

Only add it after the data minimisation and consent review. The payload should contain summary-level fields, not raw observations.

## 9.3 Privacy requirements

- Personal baseline is local by default.
- Explicit opt-in before baseline learning.
- Explain what is measured and why.
- Allow reset, opt-out and deletion.
- No face recognition or identity inference.
- No raw camera/video upload.
- No raw audio recording for alert learning.
- No continuous location sharing unless the existing user-selected feature requires it.
- Existing coarse location rounding remains the default for ordinary events; full precision remains restricted to the existing SOS path.
- Family/fleet access remains opt-in and scoped.
- Do not expose individual fatigue profiles to fleet managers by default.
- Define retention periods before any pilot data collection.
- Encrypt sensitive local data where supported by the app's storage/security architecture; do not claim encryption at rest unless implemented and tested.

## 9.4 Security requirements

- Validate all profile imports and persisted records.
- Do not trust client-provided risk summaries for privileged decisions.
- Sanitize text shown in dashboard explanations.
- Keep tokens and secrets out of logs.
- Avoid logging raw sensor values unless explicitly enabled for local debugging.
- Make deletion cascade through all local feature stores.
- Test that one viewer cannot read another driver's profile or trip data.

---

# 10. Proposed module and file layout

The following is a suggested layout, not a claim that these files already exist. Reuse current modules where appropriate and avoid duplicate abstractions.

```text
app/src/
├── types.ts
├── config/
│   ├── thresholds.ts                 # existing safety thresholds
│   └── intelligence.ts               # proposed feature configuration
├── personalization/
│   ├── eligibility.ts
│   ├── metrics.ts
│   ├── robustStats.ts
│   ├── baselineEngine.ts
│   ├── baselineRepository.ts
│   └── __tests__/
├── fatigue/
│   ├── trendFeatures.ts
│   ├── trendEngine.ts
│   ├── trendState.ts
│   └── __tests__/
├── context/
│   ├── contextProvider.ts
│   ├── contextRepository.ts
│   ├── contextRules.ts
│   ├── contextEngine.ts
│   └── __tests__/
├── alerts/
│   ├── ladder.ts                      # existing authoritative state machine
│   ├── alertPolicy.ts                 # proposed delivery policy
│   ├── alertCapabilities.ts
│   └── __tests__/
├── sync/
│   └── db.ts                          # existing IndexedDB; add migrations
└── engine/
    └── ...                            # integrate feature outputs in existing engine
```

Backend additions should be avoided in the first milestone unless an explicit product requirement demands them.

---

# 11. Implementation sequence

Implement in small, independently testable increments. Do not implement all four features in one large change.

## Phase 0 — Baseline audit and safety contract

Tasks:
1. Inspect existing `types.ts`, calibration, fusion, scoring, alert ladder and IndexedDB schema.
2. Record the exact current behaviour and tests before modification.
3. Confirm session clock semantics for live and replay.
4. Identify where trip boundaries, driver selection and phone remount are represented.
5. Add a feature flag for each new capability.
6. Document safety invariants in tests.

Exit criteria:
- Existing test suite passes unchanged.
- Current L0–L4 behaviour is captured in regression tests.
- No feature has been enabled by default.

## Phase 1 — Personalized Driver Baseline

Tasks:
1. Add profile consent and lifecycle state.
2. Define per-metric eligibility gates.
3. Implement robust median/MAD calculations as pure functions.
4. Implement local profile repository and schema migration.
5. Integrate eligible observations after detector outputs.
6. Add personal deviation calculation.
7. Add profile status and reset UI.
8. Add replay fixtures for baseline learning and rejection cases.

Exit criteria:
- Baseline is local and opt-in.
- Low-quality observations are excluded.
- Existing safety thresholds and overrides are unchanged.
- Two driver profiles do not mix.
- Baseline can be reset and safely disabled.

## Phase 2 — Fatigue Trend Prediction

Tasks:
1. Implement timestamped rolling feature windows.
2. Add coverage and freshness checks.
3. Implement trend slope and feature normalization.
4. Add trend state machine with hysteresis.
5. Add trend explanation and non-critical prompt.
6. Add replay evaluation and held-out test sessions.
7. Compare trend warnings against the existing fatigue score and PERCLOS rules.

Exit criteria:
- Trend warnings are stable and explainable.
- No trend-only L2/L4 escalation.
- Critical existing alerts still fire when trend engine is unavailable.
- Lead time and false-warning metrics are reported.

## Phase 3 — Context-Aware Risk Intelligence

Tasks:
1. Define context measurement contracts.
2. Centralize current night and long-trip factors without changing behaviour.
3. Add freshness/accuracy handling.
4. Reuse OSM cache and existing speed-limit logic.
5. Add context explanations.
6. Add bounded modifiers only after evaluation and approval.
7. Add tests for missing/stale context and duplicate multiplier prevention.

Exit criteria:
- Existing behaviour remains identical when context is unavailable.
- Existing factors are not applied twice.
- Context does not suppress critical safety rules.
- Network lookup never blocks local detection or alerts.

## Phase 4 — Adaptive Alert Intelligence

Tasks:
1. Separate risk-level calculation from channel selection.
2. Define device alert capabilities.
3. Add explicit driver preferences for permitted L1 behaviour.
4. Implement conservative fallback policy.
5. Add alert delivery records and policy version.
6. Integrate with existing ladder without changing trigger thresholds.
7. Test all escalation, cooldown, I'M OK and SOS paths.

Exit criteria:
- Risk level is unchanged by channel preferences.
- L2+ cannot be disabled or downgraded by personalization.
- Existing SOS countdown and offline fallback work.
- Missing channels fall back safely.

## Phase 5 — Integrated evaluation and pilot readiness

Tasks:
1. Run all replay scenarios through the integrated pipeline.
2. Run ablation tests: baseline off/on, trend off/on, context off/on, adaptive delivery off/on.
3. Compare against current Sajag baseline.
4. Test on representative mid-range Android devices.
5. Test offline, low-light, glasses, phone remount and poor GPS.
6. Conduct privacy and consent review.
7. Prepare a pilot report with limitations and measured results.

Exit criteria:
- All safety regression tests pass.
- No critical regression is observed.
- Metrics are measured and reproducible.
- Limitations are visible in the product and presentation.
- Pilot configuration is versioned and can disable each feature independently.

---

# 12. Testing strategy

## 12.1 Unit tests

- Robust median/MAD with empty, singleton, constant and outlier-heavy arrays.
- Metric-specific deviation direction.
- Eligibility gates.
- Trend slope and window coverage.
- Trend state transitions and hysteresis.
- Context freshness and confidence.
- Context multiplier bounds.
- Alert policy channel fallback.
- Profile migration and reset.

## 12.2 Integration tests

- LiveSource and ReplaySource produce equivalent feature inputs for the same recorded samples.
- Baseline engine receives detector outputs but does not alter detectors.
- Trend engine receives timestamped signals and emits one stable transition.
- Context engine does not block the fusion engine.
- Alert policy consumes the level produced by the existing ladder.
- IndexedDB persists and restores feature state after app restart.
- Offline mode runs all on-device features.

## 12.3 Safety regression tests

At minimum retain existing cases:
- 1.8-second eye closure produces long blink, not microsleep.
- 2-second eye closure at speed triggers the existing microsleep path within the established latency target.
- F=60, D=60 gives the established fusion result.
- Single-signal risk remains capped according to existing rules.
- PERCLOS severe threshold continues to trigger the existing L3 rule.
- L2/L3 no-acknowledgement path starts the existing L4 countdown.
- I'M OK cancels the correct active countdown.
- L2 override is not suppressed by cooldown.
- Parked camera-only behaviour remains capped as specified.
- Pothole fixture does not become harsh braking when the existing rejection path is active.

## 12.4 Replay scenario additions

Add labelled scenarios for:
- Stable normal driver across multiple trips.
- Same driver with gradual fatigue increase.
- Different driver using the same device with separate profile.
- Driver changes vehicle or phone mount.
- Poor lighting and face loss.
- Glasses and partial face occlusion.
- Night trip with no network.
- Long trip with session interruption.
- Missing/stale GPS.
- OSM speed limit absent.
- Stale weather response.
- L1 voice disabled but L2 mandatory.
- Audio unavailable with vibration fallback.
- Alert policy exception.
- Trend engine unavailable during microsleep.

## 12.5 Evaluation report format

For each experiment record:
- Commit hash.
- App/device version.
- Model/config version.
- Dataset/replay IDs and consent status.
- Train/validation/test split.
- Driver-level separation between splits.
- Event precision/recall/F1.
- False alerts per hour.
- Warning lead time distribution.
- Detection latency.
- CPU/memory/battery.
- Offline behaviour.
- Known failure cases.

Avoid splitting adjacent windows from the same trip across training and test sets; that leaks nearly identical observations into both sets. Prefer driver/session-level held-out evaluation.

---

# 13. Observability and diagnostics

Local diagnostics should include:
- Feature enabled/disabled flags.
- Baseline status and quality.
- Trend state and coverage.
- Context values with source, age and confidence.
- Applied context adjustments and reasons.
- Current risk level and reason list.
- Alert policy version and selected channels.
- Processing latency and dropped-frame counters.

Privacy-safe logging:
- Prefer aggregate counters and state transitions.
- Do not log video, landmarks, raw audio or full-resolution sensor streams.
- Do not log emergency contact details or tokens.
- Provide a local diagnostic export only with explicit user action and a clear warning about its contents.

---

# 14. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Bad baseline learns unsafe behaviour as normal | Missed deviations | Quality gates, bounded updates, critical rules independent |
| Different drivers share one device | Mixed profile | Explicit local profile selection; no face identification |
| Phone remounted | Incorrect motion baseline | Recalibration and motion-profile revalidation |
| Trend model overfits replay sessions | False confidence | Driver/session-level held-out evaluation |
| Correlated fatigue signals double-counted | Inflated trend score | Feature grouping and ablation tests |
| Context provider stale or inaccurate | Wrong risk adjustment | Freshness gates and neutral fallback |
| Night/long-trip multiplier applied twice | Inflated risk | Single context policy source and regression tests |
| Adaptive alert preference suppresses critical warning | Safety failure | Separate risk and delivery decisions; mandatory L2+ policy |
| Alert fatigue | Driver ignores warnings | Repeat cooldown for permitted levels; concise prompts |
| Cloud data over-collection | Privacy risk | Local-first storage and explicit data minimisation |
| Performance overhead | Battery/latency degradation | Rolling statistics, bounded windows, profiling and feature flags |

---

# 15. Maruti Suzuki product alignment

These capabilities should be presented as a proposed extension that can complement the existing Suzuki Connect ecosystem, not as an existing Maruti feature or confirmed integration.

Potential value:
- **Personalised customer experience:** safety insights that reflect a driver's own patterns.
- **Preventive safety:** trend-based warnings rather than only post-trip reporting.
- **Affordable reach:** phone-first implementation can be evaluated before requiring dedicated in-car hardware.
- **Connected ecosystem readiness:** stable interfaces allow future use of vehicle speed, steering, braking or cabin camera signals where available and authorised.
- **Fleet opportunity:** aggregate operational insights for opted-in commercial customers.
- **Customer trust:** privacy-first, local processing and meaningful family sharing.

Integration constraints:
- No assumption that Sajag can currently read Suzuki Connect data or vehicle CAN signals.
- Any OEM integration requires Maruti/Suzuki-approved APIs, vehicle hardware access, security review and product approval.
- Vehicle-provided signals should be preferred over noisy phone sensors only after their availability, calibration and semantics are confirmed.
- Do not imply endorsement, partnership or production deployment without written approval.

---

# 16. Open decisions before implementation

Resolve these in a design review and record the decisions in ADRs.

| ID | Decision | Recommended starting choice |
|---|---|---|
| D-01 | Is personal baseline opt-in? | Yes |
| D-02 | Is baseline cloud-synced? | No, local-only initially |
| D-03 | Can personal baseline change safety thresholds? | No |
| D-04 | How many trips before baseline becomes active? | Configurable; start provisional and validate |
| D-05 | Does trend score affect Driver Risk Score? | Not initially; use as non-critical early warning |
| D-06 | Can weather affect risk? | No, until source and validation are approved |
| D-07 | Can context reduce risk? | No |
| D-08 | Can L1 channel preferences be personalised? | Yes, within safe channel constraints |
| D-09 | Can L2+ be disabled? | No |
| D-10 | Does dashboard receive personal baseline? | No |
| D-11 | How are multiple drivers handled? | Explicit local profile selection |
| D-12 | How are vehicle/mount changes handled? | Recalibrate and revalidate motion baseline |

---

# 17. Definition of done

A feature is not complete merely because its UI is visible.

Each feature is done only when:

- [ ] Requirements and safety invariants are implemented.
- [ ] Types and config are documented.
- [ ] Unit tests cover normal, boundary, missing and invalid data.
- [ ] Integration tests cover the complete pipeline.
- [ ] Replay tests cover positive and negative scenarios.
- [ ] Existing safety regression tests pass.
- [ ] Offline behaviour is verified.
- [ ] Performance and battery impact are measured.
- [ ] Privacy and data-flow review is complete.
- [ ] UI explains uncertainty and unavailable data.
- [ ] Feature can be independently disabled by a feature flag.
- [ ] Measured results and limitations are documented.
- [ ] Relevant architecture/specification/scoring documents are updated.

---

# 18. Repository documentation updates required after implementation

When code changes are made, update the existing documents in the same change set:

- `docs/ARCHITECTURE.md`: new pipeline components, data flow and failure handling.
- `docs/SPECIFICATION.md`: new types, local stores, event/API changes if any.
- `docs/SCORING_AND_ALERTS.md`: only if scoring or alert semantics actually change.
- `docs/DEMO_AND_EVALUATION.md`: replay scenarios and evaluation methodology.
- `docs/ROADMAP_AND_TASKS.md`: implementation phases and ownership.
- `README.md`: only after the features are implemented and verified; do not describe proposed functionality as shipped.

---

## Appendix A — Suggested feature flags

```typescript
export interface SajagFeatureFlags {
  personalizedBaseline: boolean;
  fatigueTrendPrediction: boolean;
  contextAwareRisk: boolean;
  adaptiveAlertDelivery: boolean;
}
```

Defaults for initial development:
- Development/replay: individually configurable.
- Production pilot: disabled until the relevant acceptance gates pass.
- Existing detection, fusion and alert ladder: remain enabled.

## Appendix B — Key terminology

| Term | Meaning |
|---|---|
| Trip calibration | Short calibration at the beginning of a trip |
| Personal baseline | Longitudinal distribution of eligible observations for one selected driver |
| MAD | Median absolute deviation; robust measure of spread |
| Personal deviation | Difference between current observation and personal reference distribution |
| Trend | Sustained direction of change across a time window |
| Context | Time, trip, road, speed, lighting and other validated operating conditions |
| Risk level | Existing L0–L4 result from the safety engine |
| Alert policy | Chooses delivery channels for a risk level; cannot change the level |
| Confidence | Quality/reliability of an observation or derived state |
| Replay | Recorded session fed through the same pipeline for safe testing |

## Appendix C — Engineering guardrails

1. Never block real-time monitoring on network calls.
2. Never treat missing data as a normal/zero measurement.
3. Never let a personal baseline suppress a critical safety rule.
4. Never let trend prediction replace immediate event detection.
5. Never apply the same context multiplier in more than one place.
6. Never let alert preferences change the risk level.
7. Never upload video, face landmarks or raw sensor streams.
8. Never claim predictive accuracy without held-out evaluation.
9. Never describe proposed OEM integration as already available.
10. Keep every new capability behind a feature flag until its tests and acceptance gates pass.
