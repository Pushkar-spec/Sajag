import { describe, expect, it } from 'vitest';
import type { DetectorEvent, FaceFeatures } from '../../types';
import { createFaceState, isEyeClosed, perclos, stepFace } from './episodes';

const profile = { earClosedThreshold: 0.2, marClosed: 0.1, neutralYawDeg: 0, neutralPitchDeg: 0 };
let n = 0;
const ctx = (speedKmh: number | null = 50) => ({ speedKmh, profile, newId: () => `id-${++n}` });

const frame = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
  t,
  faceFound: true,
  ear: 0.3,
  mar: 0.1,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  pEyesClosed: null,
  pYawn: null,
  ...o,
});

/** Runs frames at 30 fps; `fn` returns overrides for each time. */
function run(ms: number, fn: (t: number) => Partial<FaceFeatures>, speed: number | null = 50) {
  const s = createFaceState();
  const events: DetectorEvent[] = [];
  for (let t = 0; t <= ms; t += 1000 / 30) events.push(...stepFace(s, frame(t, fn(t)), ctx(speed)));
  return { s, events };
}

const finals = (evs: DetectorEvent[], type: string) => evs.filter((e) => e.type === type && e.final);

describe('face episodes', () => {
  it('a 1.8 s eye closure gives exactly one long_blink and no microsleep', () => {
    const { events } = run(5000, (t) => (t >= 1000 && t < 2800 ? { ear: 0.1 } : {}));
    expect(finals(events, 'long_blink')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'microsleep')).toHaveLength(0);
    expect(finals(events, 'long_blink')[0].durationMs).toBeGreaterThanOrEqual(1750);
  });

  it('normal blinks are ignored', () => {
    const { events } = run(5000, (t) => (t % 1000 < 200 ? { ear: 0.1 } : {}));
    expect(events).toHaveLength(0);
  });

  it('microsleep is emitted the moment closure reaches 2 s, then finalised', () => {
    const { events } = run(5000, (t) => (t >= 1000 && t < 3500 ? { ear: 0.1 } : {}));
    const ms = events.filter((e) => e.type === 'microsleep');
    expect(ms[0].final).toBe(false);
    expect(ms[0].t + ms[0].durationMs).toBeLessThanOrEqual(3000 + 34);
    expect(new Set(ms.map((e) => e.id)).size).toBe(1);
    expect(ms.at(-1)!.final).toBe(true);
    expect(ms.at(-1)!.durationMs).toBeGreaterThanOrEqual(2450);
  });

  it('PERCLOS counts closed frames over the window', () => {
    const { s } = run(10_000, (t) => (t % 1000 < 300 ? { ear: 0.1 } : {}));
    expect(perclos(s)).toBeGreaterThan(0.25);
    expect(perclos(s)).toBeLessThan(0.35);
  });

  it('yawn needs MAR above baseline + 0.35 for 2 s', () => {
    const short = run(5000, (t) => (t >= 1000 && t < 2500 ? { mar: 0.6 } : {}));
    expect(short.events.filter((e) => e.type === 'yawn')).toHaveLength(0);
    const long = run(6000, (t) => (t >= 1000 && t < 4000 ? { mar: 0.6 } : {}));
    expect(finals(long.events, 'yawn')).toHaveLength(1);
  });

  it('head nod: quick pitch drop and recovery', () => {
    const { events } = run(4000, (t) => (t >= 1000 && t < 1800 ? { pitchDeg: -20 } : {}));
    expect(finals(events, 'head_nod')).toHaveLength(1);
  });

  it('look_away fires after 2 s only when moving', () => {
    const moving = run(5000, (t) => (t >= 1000 && t < 4000 ? { yawDeg: 40 } : {}), 50);
    expect(finals(moving.events, 'look_away')).toHaveLength(1);
    const parked = run(5000, (t) => (t >= 1000 && t < 4000 ? { yawDeg: 40 } : {}), 0);
    expect(parked.events).toHaveLength(0);
  });

  it('face_lost fires after 2 s without a face while moving', () => {
    const { events } = run(5000, (t) => (t >= 1000 && t < 4000 ? { faceFound: false } : {}));
    expect(finals(events, 'face_lost')).toHaveLength(1);
  });

  describe('eye-state model as a second opinion', () => {
    const thr = 0.2;
    it('without a calibrated model, EAR decides alone', () => {
      expect(isEyeClosed(frame(0, { ear: 0.18, pEyesClosed: 0.01 }), thr, null)).toBe(true);
      expect(isEyeClosed(frame(0, { ear: 0.3, pEyesClosed: 0.99 }), thr, null)).toBe(false);
    });
    it('vetoes a borderline closure (squint, smile) when the model sees open eyes', () => {
      expect(isEyeClosed(frame(0, { ear: 0.18, pEyesClosed: 0.1 }), thr, 0.6)).toBe(false);
      expect(isEyeClosed(frame(0, { ear: 0.18, pEyesClosed: 0.7 }), thr, 0.6)).toBe(true);
    });
    it('never vetoes a clear closure, and never adds one the rule did not see', () => {
      expect(isEyeClosed(frame(0, { ear: 0.1, pEyesClosed: 0.0 }), thr, 0.6)).toBe(true);
      expect(isEyeClosed(frame(0, { ear: 0.3, pEyesClosed: 1.0 }), thr, 0.6)).toBe(false);
    });
    it('a squint the model calls open does not become a long blink', () => {
      const s = createFaceState();
      const p = { ...profile, eyeModelThreshold: 0.6 };
      const evs: DetectorEvent[] = [];
      for (let t = 0; t <= 4000; t += 1000 / 30) {
        const o = t >= 1000 && t < 2800 ? { ear: 0.18, pEyesClosed: 0.05 } : {};
        evs.push(...stepFace(s, frame(t, o), { speedKmh: 50, profile: p, newId: () => `id-${++n}` }));
      }
      expect(finals(evs, 'long_blink')).toHaveLength(0);
    });
  });

  describe('head drop and flicker (phone test, 6 Dec)', () => {
    const micro = (evs: DetectorEvent[]) => evs.filter((e) => e.type === 'microsleep');
    it('a head falling sideways out of view counts as closed eyes', () => {
      const { events } = run(6000, (t) => {
        if (t < 1000) return {};
        if (t < 1500) return { rollDeg: ((t - 1000) / 500) * 40 }; // tilting, eyes still open
        return { faceFound: false }; // the camera loses the face
      });
      expect(micro(events).length).toBeGreaterThan(0);
      expect(micro(events)[0].t).toBeGreaterThanOrEqual(1500);
    });
    it('closed eyes followed by a lost face keep the closure running', () => {
      const { events } = run(5000, (t) => (t < 1000 ? {} : t < 1600 ? { ear: 0.1 } : { faceFound: false }));
      expect(micro(events).length).toBeGreaterThan(0);
      expect(micro(events)[0].t).toBeCloseTo(1000, -2);
    });
    it('a forward head drop with the face lost also counts', () => {
      const { events } = run(5000, (t) =>
        t < 1000 ? {} : t < 1300 ? { pitchDeg: -30 } : { faceFound: false },
      );
      expect(micro(events).length).toBeGreaterThan(0);
    });
    it('a blink, or an upright face, then a lost face is not a closure', () => {
      const blink = run(5000, (t) =>
        t < 1000 ? {} : t < 1130 ? { ear: 0.1 } : t < 1200 ? {} : { faceFound: false },
      );
      expect(micro(blink.events)).toHaveLength(0);
      const turn = run(5000, (t) => (t < 1000 ? { yawDeg: t / 30 } : { faceFound: false }));
      expect(micro(turn.events)).toHaveLength(0);
    });
    it('single open-eye frames inside a closure do not split the microsleep', () => {
      const { events } = run(5000, (t) => {
        const flicker = Math.floor(t / (1000 / 30)) % 12 === 0; // one open frame every 400 ms
        return t >= 1000 && t < 4000 && !flicker ? { ear: 0.1 } : {};
      });
      expect(new Set(micro(events).map((e) => e.id)).size).toBe(1);
      expect(finals(events, 'long_blink')).toHaveLength(0);
    });
    it('the eye model cannot veto when the head is pitched down', () => {
      const ok = { ear: 0.18, pEyesClosed: 0.05 };
      const p = { ...profile, eyeModelThreshold: 0.6 };
      const step = (o: Partial<FaceFeatures>) => {
        const s = createFaceState();
        const evs: DetectorEvent[] = [];
        for (let t = 0; t <= 3000; t += 1000 / 30)
          evs.push(...stepFace(s, frame(t, o), { speedKmh: 50, profile: p, newId: () => `id-${++n}` }));
        return micro(evs).length;
      };
      expect(step(ok)).toBe(0); // frontal: the model vetoes the borderline EAR
      expect(step({ ...ok, pitchDeg: -30 })).toBeGreaterThan(0); // head down: the rule decides
    });
  });
});
