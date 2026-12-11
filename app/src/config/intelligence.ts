/**
 * Configuration of the advanced driver-intelligence layer (docs/ADVANCED_INTELLIGENCE.md):
 * personal baseline, fatigue trend, context and adaptive alert delivery.
 *
 * EVERY value here is an initial engineering placeholder. None has been validated on labelled
 * driving data. Tune them with replay evaluation and record the change and the reason below.
 * The safety thresholds (microsleep, PERCLOS, overrides, ladder) stay in thresholds.ts and are
 * NOT duplicated or changed here.
 *
 * Change log:
 * - 2026-12-10: initial placeholders from SAJAG_ADVANCED_DRIVER_INTELLIGENCE_SPEC.md §3.3.
 * - 2026-12-10: tuned on SIMULATED drivers (tuning seeds only; results reported on held-out seeds,
 *   docs/evaluation/advanced_intelligence_sim.md): trend warning 60 → 50, clear 45 → 35,
 *   indicator 0.5 → 0.4, blink-length scale 150 → 100 ms, event counts as Poisson z-scores, trip
 *   reference window; baseline compares trip trimmed means against day-to-day spread, insight
 *   z 2 → 2.5. Still not validated on real drives.
 */

/** Appendix A capabilities. Always on since 11 Dec 2026 (see DEFAULT_FLAGS); the hub can still switch one off for a trip if it fails. */
export interface SajagFeatureFlags {
  personalizedBaseline: boolean;
  fatigueTrendPrediction: boolean;
  contextAwareRisk: boolean;
  adaptiveAlertDelivery: boolean;
}

/** Production default: everything off until its acceptance gates pass (spec Appendix A). */
/** Everything off: the app as it was before the advanced layer (tests compare against this). */
export const FLAGS_OFF: SajagFeatureFlags = {
  personalizedBaseline: false,
  fatigueTrendPrediction: false,
  contextAwareRisk: false,
  adaptiveAlertDelivery: false,
};

/** Since 11 Dec 2026 (Patil): all four features are always on, with no switches in Settings. */
export const DEFAULT_FLAGS: SajagFeatureFlags = {
  personalizedBaseline: true,
  fatigueTrendPrediction: true,
  contextAwareRisk: true,
  adaptiveAlertDelivery: true,
};

export const intelligenceConfig = {
  personalization: {
    /** A metric becomes usable once it has this many trips AND this many samples. */
    minEligibleTrips: 5,
    /** Trips needed before any metric is compared at all (status "provisional"). */
    minProvisionalTrips: 2,
    minSamplesPerMetric: 100,
    /** Older than this with no eligible trip: the profile is "stale" and is not used. */
    staleAfterDays: 30,
    /** Robust z-scores are clipped to ±this. */
    robustZClip: 4,
    /** Floor for the scaled MAD (per-metric floors in personalization/metrics.ts win). */
    minMadEpsilon: 0.01,
    /** Samples kept per metric (bounded reservoir; oldest drop out first). */
    reservoirSize: 600,
    /** One trip contributes at most this many samples per metric (no single trip dominates). */
    maxSamplesPerTripPerMetric: 150,
    /** The median may move at most this many scaled MADs per trip. */
    maxMedianShiftMads: 1,
    /** A deviation is shown only at |z| ≥ this, in the metric's risk direction (2 → 2.5 after simulation). */
    insightMinAbsZ: 2.5,
    /** Gravity direction change between trips above this = phone remounted: motion metrics restart. */
    remountAngleDeg: 20,
    /** Open-eye EAR sampling rate while learning (saves memory, avoids near-duplicate frames). */
    earSampleIntervalMs: 1000,
    /** Head-movement variability: std-dev of yaw over windows of this length. */
    headWindowMs: 10_000,
    /** Driving episodes (gentle braking etc.): |g| above this for at least minEpisodeMs. */
    motionEpisodeMinG: 0.1,
    motionEpisodeMinMs: 500,
    /** Motion metrics need speed above this (GPS accuracy-gated by the engine). */
    motionMinSpeedKmh: 10,
    /** Open-eye EAR is learned only when EAR ≥ this × the trip's closed threshold. */
    openEyeMarginRatio: 1.2,
    /** ...and the head is within this many degrees of neutral (EAR depends on head pose). */
    frontalMaxDeg: 15,
    /** Blinks shorter than this are landmark noise, not blinks. */
    minBlinkMs: 60,
    requireDriverConfirmation: true,
    /**
     * Per-driver eye and yawn cut-offs (Patil's choice, 11 Dec 2026). Each trip's calibration
     * (open-eye EAR, resting mouth ratio) is remembered for the driver; from this many stored
     * trips on, a new calibration is kept near the driver's usual values, so one poor calibration
     * (tired, glare, looking down) cannot set a wrong cut-off. Never changes a time limit.
     */
    cutoffMinTrips: 5,
    cutoffMaxTrips: 10,
    /** Today's open-eye EAR may differ from the driver's usual by at most ± this fraction. */
    cutoffEarBand: 0.15,
    /** Today's resting mouth ratio may differ from the usual by at most ± this (absolute). */
    cutoffMarBand: 0.05,
  },
  fatigueTrend: {
    shortWindowMs: 5 * 60_000,
    longWindowMs: 15 * 60_000,
    updateIntervalMs: 5_000,
    /** Fraction of the window with a visible face needed to say anything. */
    minCoverage: 0.7,
    /** Independent indicator groups needed (F slope does not count: it is built from the others). */
    minIndicators: 2,
    /** 2026-12-10: 60 → 50 after the simulation sweep (tuning seeds only; see docs/evaluation). */
    warningThreshold: 50,
    /** Hysteresis: the trend clears below this for clearHoldMs. */
    clearThreshold: 35,
    clearHoldMs: 60_000,
    /** Score must stay ≥ warningThreshold this long before "worsening". */
    persistenceMs: 60_000,
    /** "worsening" for this long while still elevated becomes "persistent". */
    persistentAfterMs: 5 * 60_000,
    /** Minimum gap between two spoken trend prompts. */
    cooldownMs: 10 * 60_000,
    /** An indicator counts as present at a normalised value ≥ this (0.5 → 0.4 after the sweep). */
    indicatorMin: 0.4,
    /**
     * Normalisation: the change (recent 5 min minus the 10 min before) that maps to 1.0.
     * Placeholders, not validated.
     */
    scales: {
      perclosIncrease: 0.08,
      blinkDurationIncreaseMs: 100,
      fatigueSlopePerMin: 2,
    },
    /**
     * Event counts (long blinks, yawns, nods) are small and noisy, so a rise is measured as a
     * Poisson z-score of the recent count against the rate in the prior window:
     * z = (k − e) / √(e + 1), e = (k_prior + 0.5) / T_prior × T_recent. It maps to 0 at
     * countZStart and to 1 at countZFull (2026-12-10: simulation showed raw rate differences
     * fired on chance clusters of 2–3 events in alert drivers).
     */
    countZStart: 1,
    countZFull: 3,
    /** Group weights. Correlated eye signals share one group (max inside the group). */
    weights: {
      eye: 0.45,
      yawn: 0.2,
      nod: 0.2,
      scoreSlope: 0.15,
    },
  },
  context: {
    /** Context values older than this are treated as unknown. */
    maxContextAgeMs: 5 * 60_000,
    /** A GPS speed older than this is unknown. */
    maxSpeedAgeMs: 10_000,
    /**
     * Cap on NEW (phase-2) context modifiers combined. The existing night and long-trip factors
     * (thresholds.ts) are reproduced exactly and are not limited by this cap, so the risk score
     * stays identical to the existing formula. No phase-2 modifier is enabled yet.
     */
    maxRiskMultiplier: 1.15,
    minRiskMultiplier: 1.0,
    unknownContextMultiplier: 1.0,
    requireSpeedAccuracyM: 20,
    /** A GPS gap longer than this is not counted as continuous driving. */
    maxContinuityGapMs: 60_000,
    /** A wall clock before this year is treated as invalid (no time-of-day factor). */
    minValidYear: 2024,
    /** Evening bucket (explanation only; the night factor keeps its own 22:00–06:00 window). */
    eveningStartHour: 18,
    /**
     * Mean camera-frame brightness (0–255) below these = "dark" / "low_light". Phone cameras
     * auto-expose, so this is a weak, low-confidence hint used for explanation only.
     */
    lumaDark: 30,
    lumaLow: 60,
    lightingSampleMs: 5_000,
  },
  adaptiveAlerts: {
    policyVersion: 'alert-policy-1',
    l1RepeatCooldownMs: 60_000,
    channelPreferenceCanAffectL1: true,
    channelPreferenceCanAffectL2Plus: false,
    neverSuppressCritical: true,
    /** Delivery records kept on the phone. */
    maxHistory: 500,
  },
} as const;

/** Stored (possibly partial or missing) flags → a full set; unknown or missing = off. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for callers passing stored settings
export function resolveFlags(_stored?: Partial<SajagFeatureFlags> | null): SajagFeatureFlags {
  // Switches stored by older builds are ignored: the features are always on. A feature that
  // fails during a trip is still switched off for that trip by the IntelligenceHub guard.
  return { ...DEFAULT_FLAGS };
}
