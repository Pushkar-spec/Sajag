/** Context engine (spec §6.9): same numbers as before, applied once, never lowers risk. */
import { describe, expect, it } from 'vitest';
import * as T from '../../config/thresholds';
import { riskScore, riskScoreWithMultiplier } from '../../fusion/scores';
import type { DrivingContext } from '../../types';
import { evaluateContext } from '../contextEngine';
import { buildContext, ContinuityTracker, timeBucket, type ContextInputs } from '../contextProvider';
import type { ContextRule } from '../contextRules';

const wallAt = (h: number) => new Date(2026, 11, 10, h, 30);
const inputs = (o: Partial<ContextInputs> = {}): ContextInputs => ({
  t: 100_000,
  wall: wallAt(12),
  tripStartT: 0,
  continuousDrivingMs: 0,
  speed: { kmh: 50, accuracyM: 5, t: 99_000 },
  limit: { limitKmh: 60, advisory: false, roadClass: 'primary', t: 90_000 },
  luma: null,
  ...o,
});

describe('context', () => {
  it('reproduces the existing night and long-trip factors exactly (applied once)', () => {
    for (const h of [0, 3, 5, 6, 12, 18, 21, 22, 23]) {
      for (const ms of [0, T.LONG_TRIP_MS, T.LONG_TRIP_MS + 1, 3 * T.LONG_TRIP_MS]) {
        const r = evaluateContext(buildContext(inputs({ wall: wallAt(h), continuousDrivingMs: ms })));
        for (const [F, D] of [
          [0, 0],
          [50, 0],
          [60, 60],
          [35, 80],
          [95, 95],
        ]) {
          const legacy = riskScore(F, D, { night: h >= 22 || h < 6, drivingMs: ms });
          expect(riskScoreWithMultiplier(F, D, r.combinedMultiplier)).toBe(legacy);
        }
      }
    }
  });

  it('names the factors it applied', () => {
    const r = evaluateContext(buildContext(inputs({ wall: wallAt(23), continuousDrivingMs: 3 * 3600_000 })));
    const applied = r.adjustments.filter((a) => a.applied).map((a) => a.factor);
    expect(applied).toEqual(['night_time', 'long_trip']);
    expect(r.explanations.join(' ')).toMatch(/Night-time/);
    expect(r.explanations.join(' ')).toMatch(/Continuous driving exceeded/);
  });

  it('an invalid device clock applies no time-of-day factor', () => {
    const bad = new Date('1970-01-01T23:00:00');
    expect(timeBucket(bad)).toBe('unknown');
    expect(timeBucket(new Date(NaN))).toBe('unknown');
    const r = evaluateContext(buildContext(inputs({ wall: bad })));
    expect(r.combinedMultiplier).toBe(1);
  });

  it('stale or inaccurate GPS is unknown, not zero / stopped', () => {
    const stale = buildContext(inputs({ speed: { kmh: 0, accuracyM: 5, t: 0 } }));
    expect(stale.speedKmh.valid).toBe(false);
    expect(stale.speedKmh.value).toBeNull();
    expect(stale.speedKmh.reason).toBe('gps_stale');
    const vague = buildContext(inputs({ speed: { kmh: 0, accuracyM: 80, t: 99_000 } }));
    expect(vague.speedKmh.value).toBeNull();
    expect(vague.speedKmh.reason).toBe('gps_inaccurate');
  });

  it('missing OSM data is "unknown", never "no limit"; advisory limits are labelled', () => {
    const none = buildContext(inputs({ limit: null }));
    expect(none.speedLimitKmh.value).toBeNull();
    expect(evaluateContext(none).explanations.join(' ')).toMatch(/not "no limit"/);
    const adv = buildContext(inputs({ limit: { limitKmh: 50, advisory: true, roadClass: null, t: 99_000 } }));
    expect(adv.speedLimitKmh.confidence).toBe('low');
    expect(evaluateContext(adv).explanations.join(' ')).toMatch(/advisory/);
    const old = buildContext(
      inputs({ t: 10 * 60_000, limit: { limitKmh: 50, advisory: false, roadClass: 'primary', t: 0 } }),
    );
    expect(old.roadClass.valid).toBe(false);
  });

  it('weather is always unknown (no validated source); low light never raises risk', () => {
    const c = buildContext(inputs({ luma: { value: 10, t: 99_000 } }));
    expect(c.weather.value).toBeNull();
    expect(c.lighting.value).toBe('dark');
    expect(c.lighting.confidence).toBe('low');
    const r = evaluateContext(c);
    expect(r.combinedMultiplier).toBe(1);
    expect(r.explanations.join(' ')).toMatch(/Low-light/);
  });

  it('context can never lower risk, and new modifiers are capped', () => {
    const lower: ContextRule = {
      id: 'x',
      legacy: false,
      evaluate: () => ({ factor: 'x', multiplier: 0.5, applied: true, reason: 'x', confidence: 'high' }),
    };
    const huge: ContextRule = {
      ...lower,
      evaluate: () => ({ ...lower.evaluate({} as DrivingContext), multiplier: 3 }),
    };
    const ctx = buildContext(inputs());
    expect(evaluateContext(ctx, [lower]).combinedMultiplier).toBe(1);
    expect(evaluateContext(ctx, [huge]).combinedMultiplier).toBe(1.15);
    expect(riskScoreWithMultiplier(50, 0, 0.5)).toBe(50);
  });

  it('a GPS gap is not counted as continuous driving', () => {
    const c = new ContinuityTracker();
    for (let t = 0; t <= 60_000; t += 1000) c.onGeo(t, 50);
    c.onGeo(60_000 + 20 * 60_000, 50); // 20 min with no fix
    for (let t = 1_261_000; t <= 1_300_000; t += 1000) c.onGeo(t, 50);
    expect(c.gaps).toBe(1);
    expect(c.ms).toBe(60_000 + 40_000);
    // Parked time does not count either.
    const p = new ContinuityTracker();
    for (let t = 0; t <= 60_000; t += 1000) p.onGeo(t, 0);
    expect(p.ms).toBe(0);
  });
});
