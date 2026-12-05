/** Runs the committed synthetic sensor logs (replays/samples) through the Engine. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSensorsJsonl } from '../sources/replayFormat';
import type { CalibrationProfile, RiskEvent } from '../types';
import { Engine } from './Engine';

const profile: CalibrationProfile = {
  createdAt: '',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
};

function run(name: string, limitKmh: number | null = null) {
  const text = readFileSync(new URL(`../../../replays/samples/${name}`, import.meta.url), 'utf8');
  const events: RiskEvent[] = [];
  const e = new Engine({
    profile,
    replay: true,
    wallClock: (t) => new Date(Date.UTC(2026, 11, 5, 6) + t),
    speedLimit: limitKmh == null ? undefined : () => ({ limitKmh, advisory: false }),
    onEvent: (ev) => events.push(ev),
  });
  for (const s of parseSensorsJsonl(text)) {
    if (s.kind === 'motion') e.handleMotion(s);
    else e.handleGeo(s);
  }
  e.finish();
  return [...new Map(events.map((x) => [x.id, x])).values()].map((x) => x.type);
}

describe('synthetic replay sensor logs', () => {
  it('swerve log gives exactly one swerve', () => {
    expect(run('swerve_at_20s.jsonl').filter((t) => t !== 'alert_raised' && t !== 'alert_cleared')).toEqual([
      'swerve',
    ]);
  });
  it('harsh brake log gives a harsh brake', () => {
    expect(run('harsh_brake_at_20s.jsonl')).toContain('harsh_brake');
  });
  it('cruise log is quiet', () => {
    expect(run('cruise_50kmh.jsonl')).toEqual([]);
  });
  it('75 km/h on a 50 km/h road is speeding', () => {
    expect(run('speeding_75kmh.jsonl', 50)).toContain('speeding');
  });
});
