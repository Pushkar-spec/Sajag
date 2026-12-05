import { describe, expect, it } from 'vitest';
import { createSpeedingState, stepSpeeding } from './speeding';
import { defaultLimit, gridKey, limitFromWays, parseMaxspeed, SpeedLimitService } from './speedLimit';

describe('speeding', () => {
  it('fires after 5 s over limit × 1.10 and refreshes every 5 s', () => {
    const s = createSpeedingState();
    const out = [];
    let pts = 0;
    for (let t = 0; t <= 12_000; t += 1000) {
      const r = stepSpeeding(s, t, 70, 50, () => 'sp1');
      out.push(...r.events);
      pts += r.points;
    }
    expect(out[0].t).toBe(0);
    expect(out.map((e) => e.durationMs)).toEqual([5000, 10000]);
    expect(pts).toBeCloseTo(2 * 10 * 4, 6); // 40% over → 40 points per refresh
    const end = stepSpeeding(s, 13_000, 40, 50);
    expect(end.events[0].final).toBe(true);
  });

  it('within tolerance is not speeding', () => {
    const s = createSpeedingState();
    for (let t = 0; t <= 20_000; t += 1000) expect(stepSpeeding(s, t, 54, 50).events).toHaveLength(0);
  });
});

describe('speed limits', () => {
  it('parses OSM maxspeed tags', () => {
    expect(parseMaxspeed('50')).toBe(50);
    expect(parseMaxspeed('30 mph')).toBe(48);
    expect(parseMaxspeed('IN:urban')).toBe(50);
    expect(parseMaxspeed('none')).toBeNull();
  });

  it('falls back to an advisory default by road class', () => {
    const l = limitFromWays([{ tags: { highway: 'primary' }, center: { lat: 0, lon: 0 } }], 0, 0, 1);
    expect(l).toMatchObject({ limitKmh: defaultLimit('primary'), advisory: true });
    const t = limitFromWays(
      [{ tags: { highway: 'trunk', maxspeed: '80' }, center: { lat: 0, lon: 0 } }],
      0,
      0,
      1,
    );
    expect(t).toMatchObject({ limitKmh: 80, advisory: false });
  });

  it('caches lookups per grid cell', async () => {
    let calls = 0;
    const store = new Map();
    const fetcher = (async () => {
      calls++;
      return new Response(JSON.stringify({ elements: [{ tags: { highway: 'residential' } }] }));
    }) as unknown as typeof fetch;
    const svc = new SpeedLimitService(
      { get: async (k) => store.get(k), put: async (k, v) => void store.set(k, v) },
      fetcher,
      () => 0,
    );
    expect((await svc.lookup(12.97191, 77.59366))?.limitKmh).toBe(30);
    expect(svc.current(12.9719, 77.5937)?.limitKmh).toBe(30);
    expect(calls).toBe(1);
    expect(store.has(gridKey(12.97191, 77.59366))).toBe(true);
  });
});
