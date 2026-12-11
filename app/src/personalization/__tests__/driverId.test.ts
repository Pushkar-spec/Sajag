import { describe, expect, it } from 'vitest';
import * as T from '../../config/thresholds';
import { createProfile } from '../baselineEngine';
import {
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
import type { CalibrationProfile, FaceFeatures } from '../../types';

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
