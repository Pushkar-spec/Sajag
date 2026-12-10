/** Per-driver learning: running averages, the calibration guard, risky hours, "your usual". */
import { describe, expect, it } from 'vitest';
import * as T from '../config/thresholds';
import type { CalibrationProfile } from '../types';
import {
  compareWithUsual,
  emptyProfile,
  guardCalibration,
  learnFromTrip,
  riskyHours,
  weightFor,
  type TripLearning,
} from './driverProfile';

const cal = (o: Partial<CalibrationProfile> = {}): CalibrationProfile => ({
  createdAt: '2026-12-07T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.05,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
  ...o,
});

const trip = (o: Partial<TripLearning> = {}): TripLearning => ({
  drivingMs: 3600_000,
  calibration: cal(),
  earlyPerclos: 0.05,
  firstFatigueMin: null,
  drivingMinByHour: Array(24).fill(0),
  fatigueByHour: Array(24).fill(0),
  counts: {},
  speedingMin: 0,
  safetyScore: 90,
  ...o,
});

describe('learning over trips', () => {
  it('averages trips equally at first, then gives each new trip 20 %', () => {
    expect([1, 2, 4, 5, 9].map(weightFor)).toEqual([1, 0.5, 0.25, 0.2, 0.2]);
    let p = emptyProfile();
    p = learnFromTrip(p, trip({ calibration: cal({ earOpen: 0.3 }) }));
    p = learnFromTrip(p, trip({ calibration: cal({ earOpen: 0.34 }) }));
    expect(p.trips).toBe(2);
    expect(p.earOpen).toBeCloseTo(0.32, 6);
    expect(p.drivingHours).toBe(2);
  });

  it('learns habits per hour of driving and when the driver tires', () => {
    let p = emptyProfile();
    p = learnFromTrip(
      p,
      trip({ counts: { harsh_brake: 4, long_blink: 2, phone_use: 1 }, firstFatigueMin: 70 }),
    );
    expect(p.harshPerHour).toBe(4);
    expect(p.fatiguePerHour).toBe(2);
    expect(p.distractionPerHour).toBe(1);
    expect(p.tiringOnsetMin).toBe(70);
    p = learnFromTrip(p, trip({ firstFatigueMin: null }));
    expect(p.tiringOnsetMin).toBe(70); // a trip with no fatigue sign says nothing about onset
    p = learnFromTrip(p, trip({ firstFatigueMin: 50 }));
    expect(p.tiringOnsetMin).toBe(60);
  });

  it('ignores short trips (desk tests) and bad calibrations', () => {
    const p0 = emptyProfile();
    expect(learnFromTrip(p0, trip({ drivingMs: T.PROFILE_MIN_TRIP_MS - 1 }))).toBe(p0);
    const p = learnFromTrip(p0, trip({ calibration: cal({ quality: 'low_light' }) }));
    expect(p.trips).toBe(1);
    expect(p.earOpen).toBeNull();
  });

  it('finds the hours in which this driver tires at twice the usual rate', () => {
    const drive = Array(24).fill(0);
    const signs = Array(24).fill(0);
    drive[9] = 120;
    drive[15] = 60;
    drive[22] = 10; // too little history to judge
    signs[9] = 1;
    signs[15] = 4;
    signs[22] = 2;
    const p = learnFromTrip(emptyProfile(), trip({ drivingMinByHour: drive, fatigueByHour: signs }));
    expect(riskyHours(p)).toEqual([15]);
  });
});

describe('calibration guard', () => {
  it('keeps an unusual calibration within ±15 % of the learned eye values once 2 trips are learned', () => {
    let p = emptyProfile();
    p = learnFromTrip(p, trip());
    expect(guardCalibration(cal({ earClosedThreshold: 0.15 }), p).adjusted).toEqual([]); // 1 trip: no guard
    p = learnFromTrip(p, trip());
    const g = guardCalibration(cal({ earOpen: 0.2, earClosedThreshold: 0.15, marClosed: 0.3 }), p);
    expect(g.profile.earOpen).toBeCloseTo(0.3 * 0.85, 4);
    expect(g.profile.earClosedThreshold).toBeCloseTo(0.21 * 0.85, 4);
    expect(g.profile.marClosed).toBeCloseTo(0.1, 4);
    expect(g.adjusted).toEqual(['earOpen', 'earClosedThreshold', 'marClosed']);
    expect(guardCalibration(cal(), p).adjusted).toEqual([]);
  });

  it('leaves head pose and phone orientation to today', () => {
    let p = emptyProfile();
    p = learnFromTrip(learnFromTrip(p, trip()), trip());
    const g = guardCalibration(cal({ neutralPitchDeg: -12, gravityPhone: [0, 0, 1] }), p);
    expect(g.profile.neutralPitchDeg).toBe(-12);
    expect(g.profile.gravityPhone).toEqual([0, 0, 1]);
  });
});

describe('compared with your usual', () => {
  it('flags a trip clearly worse than the learned habits', () => {
    let p = emptyProfile();
    p = learnFromTrip(
      learnFromTrip(p, trip({ counts: { harsh_brake: 2 } })),
      trip({ counts: { harsh_brake: 2 } }),
    );
    const rows = compareWithUsual(p, { counts: { harsh_brake: 8 }, drivingHours: 2, safetyScore: 70 });
    const harsh = rows.find((r) => r.label === 'Harsh events')!;
    expect(harsh).toMatchObject({ trip: 4, usual: 2, worse: true });
    expect(rows.find((r) => r.label === 'Safety score')).toMatchObject({ trip: 70, usual: 90, worse: true });
    expect(compareWithUsual(emptyProfile(), { counts: {}, drivingHours: 1, safetyScore: 90 })).toEqual([]);
  });
});
