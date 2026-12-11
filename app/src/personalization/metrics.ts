/**
 * Registry of the metrics the personal baseline may learn (spec §4.3), each with its unit,
 * its source, its risk direction and its quality floors.
 *
 * The risk direction is per metric: a longer blink may be concerning, a wider-open eye is not.
 * Never use |z| as a universal risk rule. Metrics with direction 'none' are shown as context only.
 */

export type MetricId =
  | 'open_eye_ear'
  | 'blink_duration_ms'
  | 'neutral_yaw_deg'
  | 'neutral_pitch_deg'
  | 'head_yaw_variability_deg'
  | 'braking_g'
  | 'accel_g'
  | 'lateral_g'
  | 'trip_duration_min';

export interface MetricDef {
  id: MetricId;
  label: string;
  unit: string;
  group: 'face' | 'motion' | 'trip';
  /** Which way is the concerning direction for a non-critical insight. */
  riskDirection: 'higher' | 'lower' | 'none';
  /** Minimum samples before this metric is used (per-trip metrics have one sample per trip). */
  minSamples: number;
  /** Samples this trip needs before it is compared with the baseline. */
  minTripSamples: number;
  /** Floor for the scaled MAD, in the metric's unit. */
  madEpsilon: number;
  /** Plain-language insight when the current trip is unusual in the risk direction. */
  insight?: string;
}

export const METRICS: Record<MetricId, MetricDef> = {
  open_eye_ear: {
    id: 'open_eye_ear',
    label: 'Eye openness (eyes open)',
    unit: 'EAR',
    group: 'face',
    riskDirection: 'lower',
    minSamples: 100,
    minTripSamples: 30,
    madEpsilon: 0.01,
    insight: 'Your eyes were less open than usual for you.',
  },
  blink_duration_ms: {
    id: 'blink_duration_ms',
    label: 'Normal blink length',
    unit: 'ms',
    group: 'face',
    riskDirection: 'higher',
    minSamples: 100,
    minTripSamples: 30,
    madEpsilon: 20,
    insight: 'Your blinks were longer than usual for you.',
  },
  neutral_yaw_deg: {
    id: 'neutral_yaw_deg',
    label: 'Neutral head turn',
    unit: '°',
    group: 'face',
    riskDirection: 'none',
    minSamples: 5,
    minTripSamples: 1,
    madEpsilon: 2,
  },
  neutral_pitch_deg: {
    id: 'neutral_pitch_deg',
    label: 'Neutral head tilt',
    unit: '°',
    group: 'face',
    riskDirection: 'none',
    minSamples: 5,
    minTripSamples: 1,
    madEpsilon: 2,
  },
  head_yaw_variability_deg: {
    id: 'head_yaw_variability_deg',
    label: 'Head movement',
    unit: '° (10 s std-dev)',
    group: 'face',
    // Mirror checks are normal; less head movement than usual can mean a fixed stare.
    riskDirection: 'lower',
    minSamples: 100,
    minTripSamples: 20,
    madEpsilon: 0.5,
    insight: 'You moved your head less than usual for you (fewer mirror checks?).',
  },
  braking_g: {
    id: 'braking_g',
    label: 'Typical braking',
    unit: 'g',
    group: 'motion',
    riskDirection: 'higher',
    minSamples: 30,
    minTripSamples: 5,
    madEpsilon: 0.02,
    insight: 'You braked harder than usual for you.',
  },
  accel_g: {
    id: 'accel_g',
    label: 'Typical acceleration',
    unit: 'g',
    group: 'motion',
    riskDirection: 'higher',
    minSamples: 30,
    minTripSamples: 5,
    madEpsilon: 0.02,
    insight: 'You accelerated harder than usual for you.',
  },
  lateral_g: {
    id: 'lateral_g',
    label: 'Typical cornering',
    unit: 'g',
    group: 'motion',
    riskDirection: 'higher',
    minSamples: 30,
    minTripSamples: 5,
    madEpsilon: 0.02,
    insight: 'You took turns harder than usual for you.',
  },
  trip_duration_min: {
    id: 'trip_duration_min',
    label: 'Trip length',
    unit: 'min',
    group: 'trip',
    // Context only: a long trip is not evidence of fatigue by itself.
    riskDirection: 'none',
    minSamples: 5,
    minTripSamples: 1,
    madEpsilon: 5,
  },
};

export const METRIC_IDS = Object.keys(METRICS) as MetricId[];
export const MOTION_METRICS = METRIC_IDS.filter((m) => METRICS[m].group === 'motion');
