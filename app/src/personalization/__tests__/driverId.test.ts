import { describe, expect, it } from 'vitest';
import * as T from '../../config/thresholds';
import { createProfile } from '../baselineEngine';
import {
  DriverCheckClock,
  DriverWatch,
  fromSaved,
  isDifferentDriver,
  meanCode,
  recogniseDriver,
  RefineWindow,
  refineSaved,
  toSaved,
  updateDescriptor,
} from '../driverId';
import { validateProfile } from '../baselineRepository';
import { faceIdDistance } from '../../pipeline/face/FaceIdModel';
import type { CalibrationProfile, FaceFeatures, PersonalBaselineProfile } from '../../types';

/** A 128-number face code: unit direction `dir`, scaled so distances are easy to reason about. */
const code = (seed: number, scale = 1) => Array.from({ length: 128 }, (_, i) => (i === seed ? scale : 0));
/** Two codes at Euclidean distance d (both along axes 0 and 1). */
const pair = (d: number) => [code(0, 0), [d, ...new Array(127).fill(0)]];

const cal: CalibrationProfile = {
  createdAt: '2026-12-11T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 2,
  neutralPitchDeg: -5,
  neutralRollDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  eyeModelThreshold: 0.5,
  quality: 'good',
};

const profile = (name: string, c?: number[]) => {
  const p = createProfile(name, name, new Date('2026-12-01'));
  return c ? { ...p, faceDescriptor: { version: 1 as const, v: c, n: 1 } } : p;
};

describe('recogniseDriver', () => {
  it('matches the nearest stored face code within the cut-off, sure when no rival is close', () => {
    const [a, b] = pair(0.4);
    const r = recogniseDriver({ code: b, signature: null }, [profile('A', a), profile('B', code(5, 1))]);
    expect(r?.profile.driverLocalId).toBe('A');
    expect(r?.by).toBe('face');
    expect(r?.sure).toBe(true);
    expect(r?.distance).toBeCloseTo(0.4);
  });

  it('rejects a face farther than the cut-off', () => {
    const [a, b] = pair(T.FACE_ID_MATCH_DIST + 0.05);
    expect(recogniseDriver({ code: b, signature: null }, [profile('A', a)])).toBeNull();
  });

  it('is not sure when two stored drivers are almost equally close', () => {
    const probe = code(0, 0);
    const a = [0.3, ...new Array(127).fill(0)];
    const b = [0, 0.32, ...new Array(126).fill(0)];
    const r = recogniseDriver({ code: probe, signature: null }, [profile('A', a), profile('B', b)]);
    expect(r?.profile.driverLocalId).toBe('A');
    expect(r?.sure).toBe(false);
  });

  it('falls back to face proportions only for drivers without a face code', () => {
    const sig = [1, 1, 1];
    const old = { ...profile('Old'), faceSignature: { version: 1 as const, v: [1, 1, 1.01], n: 1 } };
    const r = recogniseDriver({ code: code(3), signature: sig }, [old]);
    expect(r?.by).toBe('shape');
    expect(r?.sure).toBe(false);
    // A driver who has a face code is never matched by proportions when a code is available.
    const coded = { ...old, faceDescriptor: { version: 1 as const, v: code(7), n: 1 } };
    expect(recogniseDriver({ code: code(3), signature: sig }, [coded])).toBeNull();
  });
});

describe('background driver check', () => {
  it('uses face codes when both sides have one, else proportions', () => {
    const [a, b] = pair(T.FACE_ID_SWITCH_DIST + 0.1);
    expect(isDifferentDriver({ code: a, signature: null }, { code: b, signature: null })).toBe(true);
    const [c, d] = pair(0.3);
    expect(isDifferentDriver({ code: c, signature: null }, { code: d, signature: null })).toBe(false);
    expect(isDifferentDriver({ code: null, signature: [1, 1] }, { code: null, signature: [1.2, 1.2] })).toBe(
      true,
    );
    expect(isDifferentDriver({ code: a, signature: null }, { code: null, signature: [1] })).toBeNull();
  });

  it('switches only after consecutive "different" checks; "same" resets, unknown is ignored', () => {
    const w = new DriverWatch();
    expect(w.step(true)).toBe(false);
    expect(w.step(false)).toBe(false);
    expect(w.step(true)).toBe(false);
    expect(w.step(null)).toBe(false);
    expect(w.step(true)).toBe(true);
    expect(w.pending).toBe(0);
  });
});

describe('face codes', () => {
  it('averages codes and keeps adapting a stored code', () => {
    expect(meanCode([code(0, 1), code(0, 3)])?.[0]).toBe(2);
    expect(meanCode([])).toBeNull();
    let d = updateDescriptor(undefined, code(0, 1));
    for (let i = 0; i < 50; i++) d = updateDescriptor(d, code(0, 1));
    expect(d.n).toBe(T.FACE_ID_MAX_COUNT);
    const moved = updateDescriptor(d, code(0, 0));
    expect(moved.v[0]).toBeCloseTo(1 - 1 / T.FACE_ID_MAX_COUNT);
  });
});

describe('saved calibration', () => {
  const frames = (n: number, ear: number, mar = 0.1, t0 = 0): FaceFeatures[] =>
    Array.from({ length: n }, (_, i) => ({
      t: t0 + i * 100,
      faceFound: true,
      ear,
      mar,
      yawDeg: 2,
      pitchDeg: -5,
      rollDeg: 0,
      pEyesClosed: null,
      pYawn: null,
    }));

  it('a recognised driver keeps today pose and mount, with saved eye and mouth values', () => {
    const saved = { ...toSaved(cal), earOpen: 0.33, earClosedThreshold: 0.231, marClosed: 0.12 };
    const today = { ...cal, neutralPitchDeg: -12, gravityPhone: [0.1, 0.99, 0] as [number, number, number] };
    const out = fromSaved(saved, today);
    expect(out.neutralPitchDeg).toBe(-12);
    expect(out.gravityPhone).toEqual(today.gravityPhone);
    expect(out.earOpen).toBe(0.33);
    expect(out.marClosed).toBe(0.12);
    expect(out.eyeModelThreshold).toBe(0.5);
  });

  it('refines from a 5-minute window, weighted 50/50 with the calibration the first time', () => {
    const w = new RefineWindow();
    for (const f of frames(3000, 0.34)) w.add(f, cal);
    expect(w.full(3000 * 100)).toBe(true);
    const out = refineSaved(toSaved(cal), {
      ear: w.ear,
      mar: w.mar,
      ms: T.CAL_REFINE_WINDOW_MS,
      tainted: false,
    });
    expect(out.earOpen).toBeCloseTo(0.32);
    expect(out.earClosedThreshold).toBeCloseTo(0.7 * 0.32);
    expect(out.learnedMs).toBe(T.CAL_REFINE_WINDOW_MS);
  });

  it('never learns a window with warnings, too few frontal frames, or after one hour', () => {
    const s = toSaved(cal);
    const ear = new Array(400).fill(0.2);
    const mar = new Array(400).fill(0.1);
    expect(refineSaved(s, { ear, mar, ms: T.CAL_REFINE_WINDOW_MS, tainted: true })).toBe(s);
    expect(refineSaved(s, { ear: ear.slice(0, 10), mar, ms: T.CAL_REFINE_WINDOW_MS, tainted: false })).toBe(
      s,
    );
    const full = { ...s, learnedMs: T.CAL_REFINE_MAX_MS };
    expect(refineSaved(full, { ear, mar, ms: T.CAL_REFINE_WINDOW_MS, tainted: false })).toBe(full);
  });

  it('stays within ±15 % EAR / ±0.05 MAR of the first calibration (drowsy drift is capped)', () => {
    let s = toSaved(cal);
    const ear = new Array(400).fill(0.15);
    const mar = new Array(400).fill(0.4);
    for (let i = 0; i < 20; i++) s = refineSaved(s, { ear, mar, ms: T.CAL_REFINE_WINDOW_MS, tainted: false });
    expect(s.earOpen).toBeCloseTo(0.3 * 0.85);
    expect(s.marClosed).toBeCloseTo(0.15);
    expect(s.learnedMs).toBe(T.CAL_REFINE_MAX_MS);
  });

  it('turned-head frames are not used for refinement', () => {
    const w = new RefineWindow();
    w.add({ ...frames(1, 0.2)[0], yawDeg: 40 }, cal);
    expect(w.ear).toHaveLength(0);
  });
});

describe('stored profile validation', () => {
  it('drops a broken face code or saved calibration but keeps the driver', () => {
    const p = {
      ...profile('A'),
      faceDescriptor: { version: 1, v: [1, 2], n: 1 },
      savedCalibration: { version: 1, earOpen: 'x' },
    };
    const v = validateProfile(p);
    expect(v?.driverLocalId).toBe('A');
    expect(v?.faceDescriptor).toBeUndefined();
    expect(v?.savedCalibration).toBeUndefined();
    const ok = { ...profile('B', code(1)), savedCalibration: toSaved(cal) };
    expect(validateProfile(ok)?.savedCalibration?.earOpen).toBe(0.3);
    expect(validateProfile(ok)?.faceDescriptor?.v).toHaveLength(128);
  });
});

describe('driver change during a trip (Patil, 11 Dec phone test: a swap was missed)', () => {
  /** Face code of person `x` (distance x apart on axis 0) with same-person noise on axis 1. */
  const face = (x: number, noise: number) => {
    const c = new Array<number>(128).fill(0);
    c[0] = x;
    c[1] = noise;
    return c;
  };

  it('a face between "same" and "different" is unsure, never counted as the same driver', () => {
    const [a, b] = pair((T.FACE_ID_SAME_DIST + T.FACE_ID_SWITCH_DIST) / 2);
    expect(isDifferentDriver({ code: a, signature: null }, { code: b, signature: null })).toBeNull();
    const [c, d] = pair(T.FACE_ID_SWITCH_DIST + 0.02);
    expect(isDifferentDriver({ code: c, signature: null }, { code: d, signature: null })).toBe(true);
  });

  it('a stored driver who sits down is recognised even when only a little different from the current one', () => {
    const current = face(0, 0);
    const known = profile('Ravi', face(0.56, 0));
    const now = face(0.56, 0.1);
    expect(
      isDifferentDriver({ code: current, signature: null }, { code: now, signature: null }, [known]),
    ).toBe(true);
    // Without that stored driver, the same face is only "unsure".
    expect(isDifferentDriver({ code: current, signature: null }, { code: now, signature: null })).toBeNull();
  });

  /**
   * Runs the trip's check loop at 15 fps: `who(t)` gives the face in front of the camera
   * (null = nobody). Returns the time the driver was switched, or null.
   */
  function drive(
    who: (t: number) => number[] | null,
    endMs: number,
    others: PersonalBaselineProfile[] = [],
    rule: 'new' | 'old' = 'new',
  ) {
    const clock = new DriverCheckClock();
    const watch = new DriverWatch();
    let ref = face(0, 0);
    let switchedAt: number | null = null;
    for (let t = 0; t <= endMs; t += 1000 / 15) {
      const code = who(t);
      if (rule === 'new') clock.seen(t, code != null);
      if (!code) continue;
      if (rule === 'new' ? !clock.due(t, watch.pending) : t % 12_000 >= 1000 / 15) continue;
      let different: boolean | null;
      if (rule === 'new')
        different = isDifferentDriver({ code: ref, signature: null }, { code, signature: null }, others);
      else {
        // Before the fix: 0.65 cut-off, and a "not different" face was averaged into the reference.
        different = faceIdDistance(ref, code) > 0.65;
        if (!different) ref = ref.map((x, i) => (x + code[i]) / 2);
      }
      if (watch.step(different)) {
        switchedAt = t;
        ref = code;
        clock.settle();
      }
    }
    return switchedAt;
  }

  // Driver A for 60 s, empty seat 60-70 s, then driver B (0.63 from A) for two minutes.
  const wobble = (t: number) => 0.3 * Math.sin(t / 700);
  const swap = (b: number) => (t: number) =>
    t < 60_000 ? face(0, wobble(t)) : t < 70_000 ? null : face(b, wobble(t));

  it('detects the new driver within seconds of them sitting down', () => {
    const at = drive(swap(0.63), 190_000);
    expect(at).not.toBeNull();
    expect(at! - 70_000).toBeLessThan(5_000);
  });

  it('a new driver 0.62 away: found now; before, never (0.65 cut-off, and their face was averaged in)', () => {
    const steady = (t: number) => (t < 60_000 ? face(0, 0) : t < 70_000 ? null : face(0.62, 0.02));
    expect(drive(steady, 190_000)).not.toBeNull();
    expect(drive(steady, 190_000, [], 'old')).toBeNull();
  });

  it('before, even a clear swap took 14 s or more to notice; now under 5 s', () => {
    expect(drive(swap(0.63), 190_000, [], 'old')! - 70_000).toBeGreaterThanOrEqual(12_000);
  });

  it('a driver who looks away or leaves the frame for a while is not switched', () => {
    const away = (t: number) => (t > 30_000 && t < 38_000 ? null : face(0, wobble(t)));
    expect(drive(away, 190_000)).toBeNull();
  });

  it('quick checks stop 20 s after the face comes back, then every 12 s again', () => {
    const clock = new DriverCheckClock();
    clock.seen(0, true);
    clock.seen(5_000, true); // back after a 5 s gap
    expect(clock.due(5_000, 0)).toBe(true);
    expect(clock.due(6_000, 0)).toBe(false);
    expect(clock.due(7_000, 0)).toBe(true);
    expect(clock.due(26_000, 0)).toBe(true);
    expect(clock.due(28_000, 0)).toBe(false);
    expect(clock.due(38_000, 0)).toBe(true);
  });
});
