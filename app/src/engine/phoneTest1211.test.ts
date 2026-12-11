/**
 * Phone test 11 Dec: a long eye closure must always be heard, and the trip must not open with a
 * false "You seem tired" cue.
 */
import { describe, expect, it } from 'vitest';
import { addFrame, createCalibrationBuffer, finishCalibration } from '../calibration/calibrator';
import type { LadderAction } from '../alerts/ladder';
import type { WarningAction } from '../alerts/warningModes';
import type { FaceFeatures } from '../types';
import { Engine } from './Engine';

const frame = (t: number, ear: number): FaceFeatures => ({
  t,
  faceFound: true,
  ear,
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
});

/** 90 s trip at `speed` with a normal blink every 4 s (one at t = 0) and optional closures. */
function trip(speed: number | null, closures: [number, number][]): (LadderAction | WarningAction)[] {
  const b = createCalibrationBuffer();
  for (let t = 0; t <= 10_000; t += 66) addFrame(b, frame(t, 0.3));
  const c = finishCalibration(b);
  if (!c.ok) throw new Error('calibration failed');
  const actions: (LadderAction | WarningAction)[] = [];
  const e = new Engine({
    profile: c.profile,
    wallClock: (t) => new Date(Date.UTC(2026, 11, 11, 6) + t),
    onAction: (a) => actions.push(a),
  });
  for (let t = 0; t <= 90_000; t += 66) {
    if (t % 1000 < 66) {
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: speed, accuracyM: 5, heading: 0 });
    }
    const closed = closures.some(([s, d]) => t >= s && t < s + d) || t % 4000 < 150;
    e.handleFace(frame(t, closed ? 0.1 : 0.3));
  }
  return actions;
}
const raises = (a: (LadderAction | WarningAction)[]) => a.filter((x) => x.kind === 'raise');
const sounds = (a: (LadderAction | WarningAction)[]) =>
  a.filter((x) => ['beeps', 'siren_start', 'siren_stop', 'warn_countdown', 'warn_sos'].includes(x.kind));

describe('phone test 11 Dec', () => {
  it('a blink in the first frames does not raise a cue', () => {
    expect(raises(trip(50, []))).toEqual([]);
  });

  it('the first long eye closure at speed sounds the alarm (L2)', () => {
    expect(raises(trip(50, [[60_000, 3500]]))[0]).toMatchObject({ level: 2, reason: 'microsleep' });
  });

  it('with no GPS speed (indoors) the ladder still records the long closure as L2 (sound: see speed gate)', () => {
    expect(raises(trip(null, [[60_000, 3500]]))[0]).toMatchObject({ level: 2, reason: 'microsleep' });
  });

  it('speed gate (Patil, 12 Dec): parked or speed unknown, a 3.5 s closure gives no sound', () => {
    expect(sounds(trip(0, [[60_000, 3500]]))).toEqual([]);
    expect(sounds(trip(null, [[60_000, 3500]]))).toEqual([]);
  });

  it('speed gate: rolling at 1 km/h, a 1.5 s long blink beeps and a 3.5 s closure sounds the siren', () => {
    expect(sounds(trip(1, [[60_000, 1500]])).map((x) => x.kind)).toEqual(['beeps']);
    expect(sounds(trip(1, [[60_000, 3500]])).map((x) => x.kind)).toEqual([
      'beeps',
      'siren_start',
      'siren_stop',
    ]);
  });

  it('speed gate: a short blink (under 1 s) never warns, even at speed', () => {
    expect(sounds(trip(50, [[60_000, 600]]))).toEqual([]);
  });

  it('five warning modes: 3.5 s closure at speed = 2 beeps at 1 s, siren at 3 s, stops when eyes open', () => {
    const a = sounds(trip(50, [[60_000, 3500]]));
    expect(a.map((x) => x.kind)).toEqual(['beeps', 'siren_start', 'siren_stop']);
  });
});

/** 60 s trip at `speed`: from 30 s the driver looks 40° to the side for 5 s, then nods (pitch down 25° for 1 s). */
function headTrip(speed: number | null): (LadderAction | WarningAction)[] {
  const b = createCalibrationBuffer();
  for (let t = 0; t <= 10_000; t += 66) addFrame(b, frame(t, 0.3));
  const c = finishCalibration(b);
  if (!c.ok) throw new Error('calibration failed');
  const actions: (LadderAction | WarningAction)[] = [];
  const e = new Engine({
    profile: c.profile,
    wallClock: (t) => new Date(Date.UTC(2026, 11, 11, 6) + t),
    onAction: (a) => actions.push(a),
  });
  for (let t = 0; t <= 60_000; t += 66) {
    if (t % 1000 < 66)
      e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: speed, accuracyM: 5, heading: 0 });
    const f = frame(t, 0.3);
    if (t >= 30_000 && t < 35_000) f.yawDeg = 40;
    if (t >= 40_000 && t < 41_000) f.pitchDeg = -25;
    e.handleFace(f);
  }
  return actions;
}
const warnings = (a: (LadderAction | WarningAction)[]) =>
  a.filter((x): x is Extract<WarningAction, { kind: 'warn' }> => x.kind === 'warn' && x.mode !== 'none');

describe('speed gate (Patil, 12 Dec): head and face warnings only at 20 km/h or more', () => {
  it('at 0, 10 and 19 km/h and with speed unknown: no warning on screen and no sound', () => {
    for (const s of [0, 10, 19, null]) {
      const a = headTrip(s);
      expect(warnings(a)).toEqual([]);
      expect(sounds(a)).toEqual([]);
    }
  });

  it('at 30 km/h the look away and the nod are warned', () => {
    const reasons = warnings(headTrip(30)).map((w) => w.reason);
    expect(reasons).toContain('look_away');
    expect(reasons.some((r) => r === 'head_nod')).toBe(true);
  });
});
