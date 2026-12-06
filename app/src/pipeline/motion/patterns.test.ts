/** Rash driving, lane weaving and the merge of the driving model with the rules. */
import { describe, expect, it } from 'vitest';
import * as T from '../../config/thresholds';
import type { DetectorEvent } from '../../types';
import { createModelFusionState, decideModel, noteRuleEvent, stepModelWindow } from './modelEvents';
import { createRashState, noteDrivingEvent } from './rash';
import { createWeaveState, stepWeave } from './weave';

let n = 0;
const id = () => `id${++n}`;

describe('rash driving (pattern rule)', () => {
  it('three harsh events within 2 minutes are one rash-driving episode', () => {
    const s = createRashState();
    expect(noteDrivingEvent(s, 10_000, 'harsh_brake', false, id)).toBeNull();
    expect(noteDrivingEvent(s, 40_000, 'rapid_accel', false, id)).toBeNull();
    const e = noteDrivingEvent(s, 90_000, 'sharp_turn', false, id)!;
    expect(e.type).toBe('rash_driving');
    expect(e.peakValue).toBe(3);
    expect(e.t).toBe(10_000);
  });

  it('events spread over more than 2 minutes are not rash', () => {
    const s = createRashState();
    for (const t of [0, 70_000, 140_000, 210_000])
      expect(noteDrivingEvent(s, t, 'harsh_brake', false, id)).toBeNull();
  });

  it('two harsh events while speeding, or one swerve while speeding, are rash', () => {
    const a = createRashState();
    noteDrivingEvent(a, 0, 'harsh_brake', true, id);
    expect(noteDrivingEvent(a, 30_000, 'rapid_accel', true, id)?.type).toBe('rash_driving');
    const b = createRashState();
    expect(noteDrivingEvent(b, 0, 'swerve', true, id)?.type).toBe('rash_driving');
    expect(noteDrivingEvent(createRashState(), 0, 'swerve', false, id)).toBeNull();
  });

  it('waits 2 minutes before it can fire again, and ignores non-driving events', () => {
    const s = createRashState();
    noteDrivingEvent(s, 0, 'swerve', true, id);
    expect(noteDrivingEvent(s, 10_000, 'swerve', true, id)).toBeNull();
    expect(noteDrivingEvent(s, 20_000, 'speeding', true, id)).toBeNull();
    expect(noteDrivingEvent(s, 0 + T.RASH_COOLDOWN_MS + 1, 'swerve', true, id)?.type).toBe('rash_driving');
  });
});

/** Feeds a lateral signal at 50 Hz and returns the weave events. */
function weave(ms: number, lat: (t: number) => number, kmh = 60): DetectorEvent[] {
  const s = createWeaveState();
  const out: DetectorEvent[] = [];
  for (let t = 0; t <= ms; t += 20) {
    const e = stepWeave(s, t, lat(t), kmh, id);
    if (e) out.push(e);
  }
  return out;
}

describe('lane weaving (fatigue sign from the motion sensors)', () => {
  const sway = (t: number) => 0.15 * Math.sin((2 * Math.PI * t) / 3000); // ±0.15 g, 3 s period

  it('a steady side-to-side sway at speed is a weaving episode', () => {
    const evs = weave(20_000, sway);
    expect(evs.length).toBe(1);
    expect(evs[0].type).toBe('lane_weave');
    expect(evs[0].peakValue).toBeGreaterThanOrEqual(T.WEAVE_MIN_SWINGS);
  });

  it('does not fire below 40 km/h, on a long curve, on tiny wobbles or on sharp turns', () => {
    expect(weave(20_000, sway, 30)).toEqual([]);
    expect(weave(20_000, () => 0.2)).toEqual([]);
    expect(weave(20_000, (t) => 0.06 * Math.sin((2 * Math.PI * t) / 3000))).toEqual([]);
    expect(weave(20_000, (t) => 0.6 * Math.sin((2 * Math.PI * t) / 3000))).toEqual([]);
  });

  it('fires at most once a minute', () => {
    expect(weave(50_000, sway).length).toBe(1);
    expect(weave(80_000, sway).length).toBe(2);
  });
});

describe('driving model merged with the rules', () => {
  const brake = [0.05, 0.9, 0.02, 0.02, 0.01];
  const peaks = (minFwd: number) => ({ minFwd, maxFwd: 0.05, minLat: -0.05, maxLat: 0.05 });

  it('a sure model window with a real deceleration becomes a model-only event', () => {
    const s = createModelFusionState();
    expect(stepModelWindow(s, 10_000, brake, peaks(-0.3), 40, id)).toBe('harsh_brake');
    expect(stepModelWindow(s, 11_000, brake, peaks(-0.32), 40, id)).toBe('harsh_brake');
    expect(decideModel(s, 12_000)).toEqual([]); // waits for a held-back rule event
    const d = decideModel(s, 11_000 + T.DRIVING_MODEL_DECIDE_MS);
    expect(d.length).toBe(1);
    expect(d[0].kind).toBe('model_only');
    if (d[0].kind === 'model_only') {
      expect(d[0].event.type).toBe('harsh_brake');
      expect(d[0].event.peakValue).toBeCloseTo(-0.32, 3);
    }
  });

  it('a rule event of the same kind nearby makes it one event, confirmed by both', () => {
    const s = createModelFusionState();
    stepModelWindow(s, 10_000, brake, peaks(-0.5), 40, id);
    const rule: DetectorEvent = {
      id: 'rule1',
      type: 'harsh_brake',
      t: 9000,
      durationMs: 600,
      severity: 0.6,
      peakValue: -0.5,
      final: true,
    };
    noteRuleEvent(s, rule);
    expect(decideModel(s, 20_000)).toEqual([{ kind: 'confirm', ruleId: 'rule1' }]);
  });

  it('ignores unsure windows, gentle accelerations below the floor, and a parked car', () => {
    const s = createModelFusionState();
    expect(stepModelWindow(s, 10_000, [0.3, 0.7, 0, 0, 0], peaks(-0.3), 40, id)).toBeNull();
    expect(stepModelWindow(s, 10_000, brake, peaks(-0.1), 40, id)).toBeNull();
    expect(stepModelWindow(s, 10_000, brake, peaks(-0.3), 5, id)).toBeNull();
    expect(stepModelWindow(s, 10_000, [0.95, 0.05, 0, 0, 0], peaks(-0.3), 40, id)).toBeNull();
    expect(decideModel(s, 60_000)).toEqual([]);
  });
});
