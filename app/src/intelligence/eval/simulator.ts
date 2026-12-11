/**
 * Synthetic driver simulator for evaluating the advanced intelligence layer end to end through
 * the real Engine (face episodes → scores → ladder → hub). Test / evaluation code only: it is not
 * bundled into the app.
 *
 * IMPORTANT: this measures the logic against a MODEL of fatigue written from the literature's
 * qualitative findings (longer and more frequent slow blinks, lower eye openness, more yawns and
 * nods as drowsiness grows). It is not labelled real-world data, and results from it are not
 * accuracy claims for real drivers.
 */
import type { FaceFeatures } from '../../types';

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    const u = Math.max(1e-12, next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  return {
    next,
    normal,
    uniform: (lo: number, hi: number) => lo + (hi - lo) * next(),
    /** Exponential waiting time with the given mean. */
    exp: (mean: number) => -mean * Math.log(Math.max(1e-12, next())),
    lognormal: (median: number, sigma: number) => median * Math.exp(sigma * normal()),
  };
}
export type Rng = ReturnType<typeof rng>;

export interface DriverTraits {
  id: number;
  earOpen: number;
  earNoise: number;
  blinksPerMin: number;
  blinkMedianMs: number;
  marClosed: number;
  yawRangeDeg: number;
}

export function makeDriver(r: Rng, id: number): DriverTraits {
  return {
    id,
    earOpen: r.uniform(0.24, 0.34),
    earNoise: r.uniform(0.005, 0.012),
    blinksPerMin: r.uniform(10, 22),
    blinkMedianMs: r.uniform(140, 260),
    marClosed: r.uniform(0.05, 0.15),
    yawRangeDeg: r.uniform(3, 8),
  };
}

export interface TripPlan {
  durationMs: number;
  /** Fatigue level φ(t) in [0, 1]. */
  fatigue: (t: number) => number;
  /** Confounders an alert driver also shows. */
  boredYawnsPerMin: number;
  /** Fraction of time with brief face-tracking dropouts. */
  dropoutPerMin: number;
  /** Squinting into the sun: EAR × 0.8 for these intervals (ms). */
  squint: [number, number][];
  /** Day-to-day variation of the same driver (sleep, light, mount): multiplies EAR / blink length. */
  earScale?: number;
  blinkScale?: number;
}

type Episode = {
  kind: 'blink' | 'yawn' | 'nod' | 'mirror' | 'dropout';
  start: number;
  end: number;
  mar?: number;
};

/**
 * Generates a 15 fps FaceFeatures stream. Events are scheduled as Poisson processes whose rates
 * and durations depend on φ(t).
 */
export function* faceStream(d: DriverTraits, p: TripPlan, r: Rng, fps = 15): Generator<FaceFeatures> {
  const dt = 1000 / fps;
  const eps: Episode[] = [];
  let nextBlink = r.exp(60_000 / d.blinksPerMin);
  let nextMicro = Infinity;
  for (let t = 0; t <= p.durationMs; t += dt) {
    const phi = p.fatigue(t);
    // ---- schedule ----
    if (t >= nextBlink) {
      // Slow-blink share and blink length grow with fatigue.
      const longP = 0.01 + 0.12 * phi;
      const ms =
        r.next() < longP
          ? r.uniform(1000, 1800)
          : Math.min(900, r.lognormal(d.blinkMedianMs * (p.blinkScale ?? 1) * (1 + 1.2 * phi), 0.35));
      eps.push({ kind: 'blink', start: t, end: t + ms });
      nextBlink = t + ms + r.exp(60_000 / (d.blinksPerMin * (1 + 0.3 * phi)));
    }
    // Yawns, nods, mirror checks and tracking dropouts: per-frame hazards, so their rates follow
    // φ(t) as it changes (a scheduled waiting time would lock in the rate at scheduling time).
    const hazard = (perMin: number) => r.next() < (perMin * dt) / 60_000;
    const busy = (k: Episode['kind']) => eps.some((e) => e.kind === k && t < e.end + 1000);
    if (!busy('yawn') && hazard(p.boredYawnsPerMin + 0.9 * phi))
      eps.push({
        kind: 'yawn',
        start: t,
        end: t + r.uniform(3000, 5500),
        mar: d.marClosed + r.uniform(0.45, 0.7),
      });
    if (!busy('nod') && phi > 0.2 && hazard(0.7 * phi))
      eps.push({ kind: 'nod', start: t, end: t + r.uniform(900, 1500) });
    if (!busy('mirror') && hazard(5 / (1 + phi)))
      eps.push({ kind: 'mirror', start: t, end: t + r.uniform(500, 1200) });
    if (!busy('dropout') && hazard(p.dropoutPerMin))
      eps.push({ kind: 'dropout', start: t, end: t + r.uniform(200, 1500) });
    if (phi > 0.8 && nextMicro === Infinity) nextMicro = t + r.exp(60_000 / ((0.4 * (phi - 0.75)) / 0.25));
    if (t >= nextMicro) {
      eps.push({ kind: 'blink', start: t, end: t + r.uniform(2100, 3200) });
      nextMicro = phi > 0.8 ? t + 4000 + r.exp(60_000 / ((0.4 * (phi - 0.75)) / 0.25)) : Infinity;
    }
    while (eps.length && eps[0].end < t - 10_000) eps.shift();
    const active = (k: Episode['kind']) => eps.find((e) => e.kind === k && t >= e.start && t < e.end);

    // ---- render ----
    const squint = p.squint.some(([a, b]) => t >= a && t < b) ? 0.8 : 1;
    const droop = 1 - 0.12 * phi;
    const blink = active('blink');
    const yawn = active('yawn');
    const nod = active('nod');
    const mirror = active('mirror');
    const drop = active('dropout');
    const ear = blink
      ? d.earOpen * 0.25 + 0.01 * r.normal()
      : d.earOpen * (p.earScale ?? 1) * droop * squint * (yawn ? 0.85 : 1) + d.earNoise * r.normal();
    let pitch = 0.8 * r.normal();
    if (nod) {
      const k = (t - nod.start) / (nod.end - nod.start);
      pitch -= 22 * Math.sin(Math.PI * k);
    }
    const yaw =
      (mirror ? 35 * Math.sign(Math.sin(mirror.start)) : 0) +
      d.yawRangeDeg * Math.sin(t / 3100) +
      0.8 * r.normal();
    yield {
      t,
      faceFound: !drop,
      ear: Math.max(0.02, ear),
      mar: yawn ? yawn.mar! + 0.02 * r.normal() : d.marClosed + 0.01 * r.normal(),
      yawDeg: yaw,
      pitchDeg: pitch,
      rollDeg: 0.8 * r.normal(),
      pEyesClosed: null,
      pYawn: null,
    };
  }
}

export const alertPlan = (r: Rng, durationMs: number): TripPlan => ({
  durationMs,
  fatigue: () => 0,
  boredYawnsPerMin: r.uniform(0.02, 0.25),
  dropoutPerMin: r.uniform(0.1, 1),
  earScale: 1 + 0.03 * r.normal(),
  blinkScale: 1 + 0.1 * r.normal(),
  squint:
    r.next() < 0.4
      ? [[r.uniform(5, 20) * 60_000, 0]].map(([a]) => [a, a + r.uniform(1, 4) * 60_000] as [number, number])
      : [],
});

/** Alert until `onsetMs`, then φ rises linearly to 1 over `rampMs`. */
export const fatiguePlan = (r: Rng, durationMs: number, onsetMs: number, rampMs: number): TripPlan => ({
  ...alertPlan(r, durationMs),
  fatigue: (t) => (t < onsetMs ? 0 : Math.min(1, (t - onsetMs) / rampMs)),
});
