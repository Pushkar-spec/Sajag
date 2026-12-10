/** The slow layer: tiredness trend points and break reminders. */
import { describe, expect, it } from 'vitest';
import * as T from '../config/thresholds';
import {
  breakPoints,
  clockPoints,
  perclosPoints,
  sleepPoints,
  TirednessTrend,
  type TrendAction,
  type TrendOptions,
} from './tiredness';

const opts = (o: Partial<TrendOptions> = {}): TrendOptions => ({
  sleep: null,
  perclosNormal: null,
  tiringOnsetMin: null,
  riskyHours: [],
  ...o,
});

/** Drives for `ms` at 60 km/h (or a speed profile), one step a second. */
function run(
  tr: TirednessTrend,
  ms: number,
  o: { hour?: number; speed?: (t: number) => number; from?: number } = {},
) {
  const acts: { t: number; a: TrendAction }[] = [];
  for (let t = o.from ?? 0; t <= (o.from ?? 0) + ms; t += 1000) {
    for (const a of tr.step({
      t,
      speedKmh: o.speed ? o.speed(t) : 60,
      perclos: null,
      localHour: o.hour ?? 11,
    }))
      acts.push({ t, a });
  }
  return acts;
}

describe('tiredness trend parts', () => {
  it('body clock, sleep, time since break and PERCLOS points follow the published rules', () => {
    expect([clockPoints(3), clockPoints(23), clockPoints(15), clockPoints(10)]).toEqual([20, 10, 10, 0]);
    expect([
      sleepPoints('lt4'),
      sleepPoints('4to5'),
      sleepPoints('5to6'),
      sleepPoints('6to7'),
      sleepPoints('ge7'),
    ]).toEqual([35, 25, 12, 5, 0]);
    expect(sleepPoints(null)).toBe(0);
    expect(breakPoints(3600_000)).toBe(0);
    expect(breakPoints(2 * 3600_000)).toBe(15);
    expect(breakPoints(3 * 3600_000)).toBe(30);
    expect(breakPoints(5 * 3600_000)).toBe(30);
    expect(perclosPoints(0.05, 0.05)).toBe(0);
    expect(perclosPoints(0.13, 0.05)).toBeCloseTo(10, 6);
    expect(perclosPoints(0.5, 0.05)).toBe(T.TREND_PERCLOS_MAX);
    expect(perclosPoints(null, 0.05)).toBe(0);
  });
});

describe('break planning', () => {
  it('reminds after 2 hours of driving, then every 20 minutes until a break', () => {
    const tr = new TirednessTrend(opts());
    const acts = run(tr, 2.5 * 3600_000).filter((x) => x.a.kind === 'break');
    expect(acts[0].a).toEqual({ kind: 'break', level: 'now', reason: 'time' });
    expect(acts[0].t).toBeGreaterThanOrEqual(2 * 3600_000);
    expect(acts[0].t).toBeLessThan(2 * 3600_000 + 2000);
    expect(acts[1].t - acts[0].t).toBe(T.BREAK_REPEAT_MS);
  });

  it('a 10-minute stop is a break: the clock starts again', () => {
    const tr = new TirednessTrend(opts());
    run(tr, 100 * 60_000);
    expect(tr.view.sinceBreakMin).toBe(100);
    run(tr, 11 * 60_000, { from: 100 * 60_000 + 1000, speed: () => 0 });
    run(tr, 60_000, { from: 112 * 60_000 });
    expect(tr.view.sinceBreakMin).toBeLessThanOrEqual(2);
  });

  it('at night or after short sleep the interval is 90 minutes', () => {
    const night = run(new TirednessTrend(opts()), 100 * 60_000, { hour: 23 }).filter(
      (x) => x.a.kind === 'break',
    );
    expect(night[0].t).toBeLessThan(91 * 60_000);
    const shortSleep = run(new TirednessTrend(opts({ sleep: '5to6' })), 100 * 60_000).filter(
      (x) => x.a.kind === 'break',
    );
    expect(shortSleep[0].t).toBeLessThan(91 * 60_000);
  });

  it('warns at the start after under 5 hours of sleep, or in a learned risky hour', () => {
    expect(run(new TirednessTrend(opts({ sleep: '4to5' })), 2000)[0].a).toEqual({
      kind: 'notice',
      prompt: 'sleep_short',
    });
    expect(run(new TirednessTrend(opts({ riskyHours: [15] })), 2000, { hour: 15 })[0].a).toEqual({
      kind: 'notice',
      prompt: 'risky_hour',
    });
    expect(run(new TirednessTrend(opts({ riskyHours: [15] })), 2000, { hour: 9 })).toEqual([]);
  });

  it('fatigue signs raise the trend; "plan a break" at 35 and "take a break" at 60', () => {
    const tr = new TirednessTrend(opts({ sleep: '4to5' })); // 25 points
    run(tr, 5000);
    tr.noteEvent(6000, 'long_blink');
    tr.noteEvent(6000, 'long_blink');
    tr.noteEvent(6000, 'yawn');
    const soon = run(tr, 3000, { from: 7000 });
    expect(tr.view.label).toBe('tiring');
    expect(soon.some((x) => x.a.kind === 'break' && x.a.level === 'soon')).toBe(true);
    tr.noteEvent(10_000, 'microsleep');
    tr.noteEvent(10_000, 'head_nod');
    tr.noteEvent(10_000, 'long_blink');
    const now = run(tr, 3000, { from: 11_000 });
    expect(tr.view.value).toBeGreaterThanOrEqual(T.TREND_TIRED);
    expect(now.some((x) => x.a.kind === 'break' && x.a.level === 'now')).toBe(true);
  });

  it('reminds 10 minutes before the time this driver usually tires', () => {
    const tr = new TirednessTrend(opts({ tiringOnsetMin: 70 }));
    const acts = run(tr, 70 * 60_000).filter((x) => x.a.kind === 'break');
    expect(acts.length).toBe(1);
    expect(acts[0].a).toEqual({ kind: 'break', level: 'soon', reason: 'personal' });
    expect(Math.round(acts[0].t / 60_000)).toBe(60);
  });

  it('never reminds while parked', () => {
    const acts = run(new TirednessTrend(opts()), 3 * 3600_000, { speed: () => 0 });
    expect(acts.filter((x) => x.a.kind === 'break')).toEqual([]);
  });
});
