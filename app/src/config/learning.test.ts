import { afterEach, describe, expect, it } from 'vitest';
import { FatigueTrendEngine } from '../fatigue/trendEngine';
import { faceCutoffs } from '../personalization/faceCutoffs';
import { closedEyeThreshold } from '../calibration/calibrator';
import { qualityOf } from '../personalization/baselineEngine';
import type { CalibrationProfile, PersonalMetricBaseline } from '../types';
import {
  LEARNING_DEFAULTS,
  learning,
  setLearning,
  trendCooldownMs,
  trendLongWindowMs,
  trendShortWindowMs,
} from './learning';

afterEach(() => setLearning(null));

describe('learning times (Settings)', () => {
  it('defaults to the documented values: trend after 10 min, prompts 10 min apart, 5 trips', () => {
    expect(LEARNING_DEFAULTS).toEqual({
      trendStartMin: 10,
      trendGapMin: 10,
      profileTrips: 5,
      cutoffTrips: 5,
    });
    expect(trendShortWindowMs()).toBe(5 * 60_000);
    expect(trendLongWindowMs()).toBe(15 * 60_000);
    expect(trendCooldownMs()).toBe(10 * 60_000);
  });

  it('accepts only the offered choices; anything else keeps the default', () => {
    setLearning({ trendStartMin: 4, trendGapMin: 7, profileTrips: 0 });
    expect(learning()).toEqual({ trendStartMin: 4, trendGapMin: 10, profileTrips: 5, cutoffTrips: 5 });
    expect(trendShortWindowMs()).toBe(2 * 60_000);
  });

  it('a shorter trend start gives the first verdict sooner', () => {
    const firstVerdict = () => {
      const e = new FatigueTrendEngine();
      e.windows.startT = 0;
      for (let t = 5000; t <= 15 * 60_000; t += 5000) {
        e.windows.addTick({ t, spanMs: 5000, faceFrac: 1, perclos: 0.05, fatigue: 5 });
        const tr = e.update(t);
        if (tr && tr.to !== 'insufficient_data') return t / 60_000;
      }
      return null;
    };
    expect(firstVerdict()).toBeCloseTo(10, 0);
    setLearning({ trendStartMin: 4 });
    expect(firstVerdict()).toBeCloseTo(4, 0);
  });

  it('trips before a profile is used apply at once to stored profiles', () => {
    const stat: PersonalMetricBaseline = {
      metric: 'blink_duration_ms',
      sampleCount: 300,
      tripCount: 2,
      median: 200,
      center: 200,
      mad: 20,
      p10: 150,
      p90: 260,
      updatedAt: '2026-12-11T08:00:00Z',
      quality: 'medium',
    };
    expect(qualityOf(stat)).toBe('medium');
    setLearning({ profileTrips: 2 });
    expect(qualityOf(stat)).toBe('high');
  });

  it('trips before eye and yawn memory is used', () => {
    const cal = (earOpen: number): CalibrationProfile => ({
      createdAt: '2026-12-11T08:00:00Z',
      earOpen,
      earClosedThreshold: closedEyeThreshold(earOpen),
      marClosed: 0.08,
      neutralYawDeg: 0,
      neutralPitchDeg: 0,
      gravityPhone: [0, 1, 0],
      forwardPhone: null,
      quality: 'good',
    });
    const h = { version: 1 as const, earOpen: [0.2, 0.2], marClosed: [0.08, 0.08] };
    expect(faceCutoffs(cal(0.3), h).source).toBe('today');
    setLearning({ cutoffTrips: 2 });
    expect(faceCutoffs(cal(0.3), h)).toMatchObject({ source: 'usual', adjusted: true });
  });
});
