import { describe, expect, it } from 'vitest';
import { createProfile, mergeTrip } from '../personalization/baselineEngine';
import { validateProfile } from '../personalization/baselineRepository';
import { toSaved } from '../personalization/driverId';
import { metricRows } from './DriverMetrics';

const trip = (day: number, rate: number | null) => ({
  eligible: true,
  samples: {
    open_eye_ear: Array.from({ length: 100 }, (_, i) => 0.3 + 0.01 * Math.sin(i)),
    blink_duration_ms: Array.from({ length: 50 }, (_, i) => 200 + 20 * Math.sin(i)),
  },
  mountGravity: [0, 1, 0] as [number, number, number],
  now: new Date(Date.UTC(2026, 11, day)),
  blinksPerMin: rate,
});

describe('driver metrics shown in Settings', () => {
  it('keeps one blink rate per trip and shows the usual and the last one', () => {
    let p = createProfile('Patil', 'A', new Date('2026-12-01'));
    p = mergeTrip(p, trip(2, 14));
    p = mergeTrip(p, trip(3, null)); // too little face time: no value
    p = mergeTrip(p, trip(4, 20));
    p = mergeTrip(p, trip(5, 16));
    expect(p.blinkRateTrips).toEqual([14, 20, 16]);
    const rows = metricRows({
      ...p,
      savedCalibration: toSaved({
        createdAt: '',
        earOpen: 0.3,
        earClosedThreshold: 0.21,
        marClosed: 0.1,
        neutralYawDeg: 0,
        neutralPitchDeg: 0,
        gravityPhone: [0, 1, 0],
        forwardPhone: null,
        quality: 'good',
      }),
    });
    const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(byLabel['Blink rate'].value).toBe('16.0 per min');
    expect(byLabel['Blink rate'].note).toContain('last trip 16.0');
    expect(byLabel['Normal blink length'].value).toMatch(/ms$/);
    expect(byLabel['Eyes count as shut below'].value).toBe('EAR 0.210');
    expect(byLabel['Yawn when mouth opens above'].value).toBe('MAR 0.45');
    expect(byLabel['Face recognition'].value).toBe('Not yet');
  });

  it('a broken blink-rate list is dropped, the driver is kept', () => {
    const p = { ...createProfile('Patil', 'A', new Date('2026-12-01')), blinkRateTrips: ['x'] };
    const v = validateProfile(p);
    expect(v?.profileId).toBe('A');
    expect(v?.blinkRateTrips).toBeUndefined();
  });
});
