import { describe, expect, it } from 'vitest';
import { createProfile } from '../baselineEngine';
import { CHANGE_HOLD_MS, DEFAULT_LIMITS, LiveNorms, limitsFromProfile } from '../liveNorms';

/** Drives `ms` of face frames at 15 fps with `perMin` blinks of `blinkMs`; ticks every second. */
function drive(n: LiveNorms, from: number, ms: number, perMin: number, blinkMs: number, allowed = true) {
  const flags: NonNullable<ReturnType<LiveNorms['tick']>>[] = [];
  const gap = 60_000 / perMin;
  let next = from + gap;
  for (let t = from; t < from + ms; t += 1000 / 15) {
    n.onFrame(t, true);
    if (t >= next) {
      n.onBlink(t, blinkMs);
      next += gap;
    }
    if (Math.floor(t / 1000) !== Math.floor((t - 1000 / 15) / 1000)) {
      const c = n.tick(t, allowed);
      if (c) flags.push(c);
    }
  }
  return flags;
}

describe('live blink norms (Patil, 12 Dec)', () => {
  it('a driver with fewer than 2 learned trips gets the defaults; 2 trips give a learned band', () => {
    const p = createProfile('A', 'A', new Date('2026-12-01'));
    expect(limitsFromProfile(p)).toEqual(DEFAULT_LIMITS);
    const l = limitsFromProfile({
      ...p,
      blinkRateTrips: [14, 16],
      tripCenters: { blink_duration_ms: [190, 210] },
    });
    expect(l.blinkRate.source).toBe('learned');
    expect(l.blinkRate.mean).toBe(15);
    expect(l.blinkRate.lo).toBeLessThan(15);
    expect(l.blinkRate.hi).toBeGreaterThan(15);
    expect(l.blinkMs.hi).toBeGreaterThan(200);
    expect(l.blinkMs.hi).toBeLessThan(400);
  });

  it('new driver: the first 5 min become the normal; a doubled blink rate is flagged once after 1 min', () => {
    const n = new LiveNorms(null);
    expect(drive(n, 0, 5 * 60_000 + 2000, 15, 200)).toEqual([]);
    expect(n.view().limits.blinkRate.source).toBe('this_trip');
    expect(n.view().limits.blinkRate.mean).toBeCloseTo(15, 0);
    expect(n.view().learningLeftMs).toBeNull();
    const flags = drive(n, 5 * 60_000 + 2000, 4 * 60_000, 32, 200);
    expect(flags).toHaveLength(1);
    expect(flags[0].metric).toBe('blink_rate');
    expect(flags[0].pct).toBeGreaterThan(30);
    expect(flags[0].message).toMatch(/Blink rate \d+\/min, usual for this trip 15\/min/);
  });

  it('known driver: longer blinks than their learned normal are flagged; nothing below the speed gate', () => {
    const p = {
      ...createProfile('A', 'A', new Date('2026-12-01')),
      blinkRateTrips: [15, 15, 16],
      tripCenters: { blink_duration_ms: [180, 200, 190] },
    };
    const slow = new LiveNorms(p);
    expect(drive(slow, 0, 6 * 60_000, 15, 330, false)).toEqual([]);
    const n = new LiveNorms(p);
    expect(n.view().limits.blinkMs.source).toBe('learned');
    expect(n.view().learningLeftMs).toBeNull();
    const flags = drive(n, 0, 6 * 60_000, 15, 330);
    expect(flags.map((f) => f.metric)).toEqual(['blink_ms']);
  });

  it('a short burst (under 1 min outside the band) is not flagged', () => {
    const p = {
      ...createProfile('A', 'A', new Date('2026-12-01')),
      blinkRateTrips: [15, 15],
      tripCenters: { blink_duration_ms: [200, 200] },
    };
    const n = new LiveNorms(p);
    drive(n, 0, 4 * 60_000, 15, 200);
    const flags = drive(n, 4 * 60_000, CHANGE_HOLD_MS - 20_000, 15, 600);
    expect(flags).toEqual([]);
  });
});
