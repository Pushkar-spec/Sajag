/** Required unit tests from docs/SCORING_AND_ALERTS.md §10 (fusion, ladder, engine). */
import { describe, expect, it } from 'vitest';
import { AlertLadder, type LadderInput } from '../../alerts/ladder';
import { l1PromptFor } from '../../alerts/AlertManager';
import { Engine } from '../../engine/Engine';
import type { CalibrationProfile, FaceFeatures, RiskEvent } from '../../types';
import { Agreement, DrivingScore, distractionScore, fatigueScore, riskScore } from '../scores';
import { safetyScore } from '../tripSummary';

const base: LadderInput = {
  t: 0,
  R: 0,
  F: 0,
  agree: false,
  override: null,
  newMicrosleep: false,
  perclos: 0,
  drivingMs: 0,
  speedKmh: 50,
  replay: false,
};

function runLadder(l: AlertLadder, from: number, to: number, o: Partial<LadderInput>) {
  const actions = [];
  for (let t = from; t <= to; t += 100) actions.push(...l.tick({ ...base, ...o, t }));
  return actions;
}

describe('scores', () => {
  it('F = 60, D = 60 gives R = 90', () => {
    expect(riskScore(60, 60)).toBe(90);
    expect(riskScore(60, 0)).toBe(60);
  });
  it('night and long trip multiply, capped at 100', () => {
    expect(riskScore(50, 0, { night: true })).toBeCloseTo(55, 6);
    expect(riskScore(90, 90, { night: true })).toBe(100);
  });
  it('fatigue formula', () => {
    expect(
      fatigueScore({
        perclos: 0.3,
        longBlinks5min: 3,
        yawns5min: 3,
        nods5min: 2,
        distractionMs: 0,
        lastMicrosleepT: null,
        t: 0,
      }),
    ).toBe(100);
    expect(
      fatigueScore({
        perclos: 0.15,
        longBlinks5min: 0,
        yawns5min: 0,
        nods5min: 0,
        distractionMs: 0,
        lastMicrosleepT: null,
        t: 0,
      }),
    ).toBeCloseTo(22.5, 6);
    expect(
      fatigueScore({
        perclos: 0,
        longBlinks5min: 0,
        yawns5min: 0,
        nods5min: 0,
        distractionMs: 0,
        lastMicrosleepT: 0,
        t: 9_000,
      }),
    ).toBe(90);
    expect(
      fatigueScore({
        perclos: 0,
        longBlinks5min: 0,
        yawns5min: 0,
        nods5min: 0,
        distractionMs: 0,
        lastMicrosleepT: 0,
        t: 11_000,
      }),
    ).toBe(0);
  });
  it('distraction ramps 50 → 90 between 2 s and 4 s', () => {
    expect(distractionScore(1999)).toBe(0);
    expect(distractionScore(2000)).toBe(50);
    expect(distractionScore(3000)).toBe(70);
    expect(distractionScore(6000)).toBe(90);
  });
  it('driving score halves every 60 s', () => {
    const d = new DrivingScore();
    d.add(0, 40);
    expect(d.value(0)).toBe(40);
    expect(d.value(60_000)).toBeCloseTo(20, 6);
  });
  it('agreement holds for 30 s', () => {
    const a = new Agreement();
    expect(a.update(0, 45, 35)).toBe(true);
    expect(a.update(29_000, 0, 0)).toBe(true);
    expect(a.update(31_000, 0, 0)).toBe(false);
  });
});

describe('alert ladder', () => {
  it('F = 60, D = 60 → R = 90 with agreement → L2', () => {
    const l = new AlertLadder();
    const a = new Agreement();
    l.tick({ ...base, R: riskScore(60, 60), F: 60, agree: a.update(0, 60, 60) });
    expect(l.level).toBe(2);
  });

  it('F = 80, D = 0 stays at L1 unless an override fires', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 20_000, { R: riskScore(80, 0), F: 80 });
    expect(l.level).toBe(1);
    l.tick({ ...base, t: 20_100, R: 80, F: 80, override: 'microsleep' });
    expect(l.level).toBe(2);
  });

  it('no I’m OK for 15 s at L2 starts the L4 countdown, I’m OK cancels SOS', () => {
    const l = new AlertLadder();
    const acts = runLadder(l, 0, 30_000, { R: 90, F: 60, agree: true });
    expect(acts.some((a) => a.kind === 'countdown')).toBe(true);
    expect(l.level).toBe(4);
    runLadder(l, 30_100, 35_000, { R: 90, F: 60, agree: true });
    const ok = l.imOk(35_000);
    expect(ok.some((a) => a.kind === 'im_ok')).toBe(true);
    const after = runLadder(l, 35_100, 45_000, { R: 0 });
    expect(after.some((a) => a.kind === 'sos')).toBe(false);
    expect(l.level).toBe(0);
  });

  it('countdown expiry sends SOS', () => {
    const l = new AlertLadder();
    const acts = runLadder(l, 0, 41_000, { R: 90, F: 60, agree: true });
    expect(acts.filter((a) => a.kind === 'sos')).toHaveLength(1);
    expect(l.sosSent).toBe(true);
  });

  it('hysteresis: level clears only after R stays 10 below the trigger for 10 s', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 1000, { R: 45 });
    expect(l.level).toBe(1);
    runLadder(l, 1100, 5000, { R: 35 }); // below trigger but not 10 below
    expect(l.level).toBe(1);
    runLadder(l, 5100, 14_000, { R: 25 });
    expect(l.level).toBe(1);
    runLadder(l, 14_100, 15_200, { R: 25 });
    expect(l.level).toBe(0);
  });

  it('I’m OK mutes the levels it cleared for 2 minutes, but overrides still fire', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 1000, { R: 90, F: 60, agree: true });
    l.imOk(1000);
    runLadder(l, 1100, 5000, { R: 90, F: 60, agree: true });
    expect(l.level).toBe(0); // no beep right after pressing I'M OK on the siren
    l.tick({ ...base, t: 5100, R: 90, override: 'look_away' });
    // Fires again despite the cooldown; as the second L2 within 15 min it escalates to L3.
    expect(l.level).toBe(3);
  });

  it('a new drowsiness episode after I’m OK ends the cooldown', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 1000, { R: 90, F: 90, speedKmh: 0 });
    expect(l.level).toBe(1);
    l.imOk(1100);
    runLadder(l, 1200, 5000, { R: 90, F: 90, speedKmh: 0 });
    expect(l.level).toBe(0); // the acknowledged risk stays muted...
    const acts = l.tick({ ...base, t: 5100, R: 90, F: 90, speedKmh: 0, newEvidence: true });
    expect(acts.some((a) => a.kind === 'raise' && a.level === 1)).toBe(true); // ...new evidence is not
  });

  it('a new microsleep at L1 (parked, no siren) repeats the L1 cue', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 1000, { R: 90, F: 90, speedKmh: 0 });
    // Not right after the first cue (one moment, one cue)...
    expect(l.tick({ ...base, t: 1100, R: 90, F: 90, speedKmh: 0, remind: true })).toEqual([]);
    runLadder(l, 1200, 6000, { R: 90, F: 90, speedKmh: 0 });
    // ...but a later new episode repeats it.
    const acts = l.tick({ ...base, t: 6100, R: 90, F: 90, speedKmh: 0, remind: true });
    expect(acts).toContainEqual({ kind: 'remind', level: 1 });
    expect(l.level).toBe(1);
  });

  it('three alarms within 5 minutes start the SOS countdown', () => {
    const l = new AlertLadder();
    let acts: ReturnType<AlertLadder['tick']> = [];
    for (let k = 0; k < 3; k++) {
      const t0 = k * 60_000;
      acts = runLadder(l, t0, t0 + 500, { R: 90, F: 90, override: 'microsleep' });
      l.imOk(t0 + 600);
    }
    expect(acts.some((a) => a.kind === 'countdown')).toBe(true);
  });

  it('second microsleep within 10 min goes straight to the SOS countdown', () => {
    const l = new AlertLadder();
    l.tick({ ...base, t: 0, R: 90, F: 90, override: 'microsleep', newMicrosleep: true });
    expect(l.level).toBe(2);
    l.imOk(1000);
    l.tick({ ...base, t: 120_000, R: 90, F: 90, override: 'microsleep', newMicrosleep: true });
    expect(l.level).toBe(4);
  });

  it('three L1 within 10 min escalate to L3 rest stop', () => {
    const l = new AlertLadder();
    let acts: ReturnType<AlertLadder['tick']> = [];
    for (let k = 0; k < 3; k++) {
      const t0 = k * 60_000;
      acts = runLadder(l, t0, t0 + 1000, { R: 45, F: 45 });
      runLadder(l, t0 + 1100, t0 + 12_000, { R: 10 });
    }
    expect(acts.some((a) => a.kind === 'rest')).toBe(true);
  });

  it('phone test: driving or speeding alone never goes past L1 (no siren, no SOS)', () => {
    // Three driving-only L1s in 10 min stay L1.
    const l = new AlertLadder();
    const all = [];
    for (let k = 0; k < 3; k++) {
      const t0 = k * 60_000;
      all.push(...runLadder(l, t0, t0 + 1000, { R: 45, F: 0 }));
      runLadder(l, t0 + 1100, t0 + 12_000, { R: 10 });
    }
    expect(all.filter((a) => a.kind === 'raise').map((a) => (a as { level: number }).level)).toEqual([
      1, 1, 1,
    ]);
    // Sustained speeding risk (R = 100 from D alone) for 2 minutes stays L1.
    const l2 = new AlertLadder();
    const acts = runLadder(l2, 0, 120_000, { R: 100, F: 0 });
    expect(l2.level).toBe(1);
    expect(acts.some((a) => a.kind === 'countdown' || a.kind === 'sos')).toBe(false);
  });

  it('parked caps camera-only alerts at L1', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 31_000, { R: 0, speedKmh: 0 });
    runLadder(l, 31_100, 40_000, { R: 90, F: 90, speedKmh: 0, override: 'microsleep' });
    expect(l.level).toBe(1);
  });
});

// ---------------------------------------------------------------- engine integration

const profile: CalibrationProfile = {
  createdAt: '2026-12-05T00:00:00Z',
  earOpen: 0.3,
  earClosedThreshold: 0.21,
  marClosed: 0.1,
  neutralYawDeg: 0,
  neutralPitchDeg: 0,
  gravityPhone: [0, 1, 0],
  forwardPhone: null,
  quality: 'good',
};
const face = (t: number, o: Partial<FaceFeatures> = {}): FaceFeatures => ({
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
const noon = () => new Date('2026-12-05T12:00:00+05:30');

describe('engine', () => {
  it('microsleep at 50 km/h reaches L2 within 2.3 s of eye closure, with no driving events', () => {
    const events: RiskEvent[] = [];
    const e = new Engine({ profile, wallClock: noon, onEvent: (ev) => events.push(ev) });
    e.handleGeo({ kind: 'geo', t: 0, lat: 12.97, lon: 77.59, speedKmh: 50, accuracyM: 5, heading: 0 });
    let l2At: number | null = null;
    const closeAt = 1000;
    for (let t = 0; t <= 6000; t += 1000 / 15) {
      e.handleFace(face(t, t >= closeAt && t < 4000 ? { ear: 0.1 } : {}));
      if (l2At == null && e.snapshot().level >= 2) l2At = t;
    }
    expect(l2At).not.toBeNull();
    expect(l2At! - closeAt).toBeLessThanOrEqual(2300);
    expect(events.some((ev) => ['harsh_brake', 'swerve', 'sharp_turn'].includes(ev.type))).toBe(false);
    expect(events.find((ev) => ev.type === 'microsleep')?.lat).toBe(12.97);
  });

  it('microsleep while parked stays at L1', () => {
    const e = new Engine({ profile, wallClock: noon });
    e.handleGeo({ kind: 'geo', t: 0, lat: 12.97, lon: 77.59, speedKmh: 0, accuracyM: 5, heading: 0 });
    e.handleGeo({ kind: 'geo', t: 31_000, lat: 12.97, lon: 77.59, speedKmh: 0, accuracyM: 5, heading: 0 });
    for (let t = 31_000; t <= 37_000; t += 1000 / 15) {
      e.handleFace(face(t, t >= 32_000 && t < 35_000 ? { ear: 0.1 } : {}));
    }
    expect(e.snapshot().level).toBeLessThanOrEqual(1);
  });

  it('phone test: after I’M OK while parked, a new eye closure is announced again', () => {
    const actions: string[] = [];
    const e = new Engine({
      profile,
      wallClock: noon,
      onAction: (a, st) => actions.push(`${st.t}:${a.kind}`),
    });
    const closedAt = (t: number) => (t >= 2000 && t < 5000) || (t >= 20_000 && t < 23_000);
    for (let t = 0; t <= 30_000; t += 1000 / 15) {
      if (t % 1000 < 60)
        e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: 0, accuracyM: 5, heading: 0 });
      e.handleFace(face(t, closedAt(t) ? { ear: 0.1 } : {}));
      if (t >= 10_000 && t < 10_000 + 1000 / 15) e.imOk(t);
    }
    const after = actions.filter((a) => {
      const [t, kind] = a.split(':');
      return Number(t) > 20_000 && (kind === 'raise' || kind === 'remind');
    });
    expect(after.length).toBeGreaterThan(0);
    expect(Number(after[0].split(':')[0])).toBeLessThanOrEqual(22_500);
  });

  /** Runs a 15 fps face stream at a fixed speed and returns the times of face_missing actions. */
  function noFaceRun(speedKmh: number, missing: (t: number) => boolean, endT: number) {
    const warns: number[] = [];
    const e = new Engine({
      profile,
      wallClock: noon,
      onAction: (a, st) => {
        // Spoken either by the warning itself or by the L1 cue that names the lost face.
        const cue = (a.kind === 'raise' && a.level === 1) || a.kind === 'remind';
        if (
          a.kind === 'face_missing' ||
          (cue && l1PromptFor(st.reasons, st.fatigue, st.driving) === 'face_missing')
        )
          warns.push(st.t);
      },
    });
    for (let t = 0; t <= endT; t += 1000 / 15) {
      if (t % 1000 < 60)
        e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh, accuracyM: 5, heading: 0 });
      e.handleFace(missing(t) ? face(t, { faceFound: false }) : face(t));
    }
    return { warns, e };
  }

  it('phone test: no face for 2 s while moving gives a spoken warning, repeated every 15 s', () => {
    const { warns, e } = noFaceRun(30, (t) => t >= 5000, 40_000);
    expect(warns.length).toBe(3);
    expect(warns[0]).toBeGreaterThanOrEqual(7000);
    expect(warns[0]).toBeLessThan(7100);
    expect(warns[1] - warns[0]).toBeGreaterThanOrEqual(15_000);
    expect(e.snapshot().noFaceMs).toBeGreaterThan(30_000);
  });

  it('speed gate (Patil, 12 Dec): parked or below 20 km/h, no "I can\u2019t see your face" voice', () => {
    for (const speed of [0, 10, 19]) {
      const voice: number[] = [];
      const e = new Engine({
        profile,
        wallClock: noon,
        onAction: (a, st) => {
          if (a.kind === 'face_missing') voice.push(st.t);
        },
      });
      for (let t = 0; t <= 60_000; t += 1000 / 15) {
        if (t % 1000 < 60)
          e.handleGeo({ kind: 'geo', t, lat: 12.97, lon: 77.59, speedKmh: speed, accuracyM: 5, heading: 0 });
        e.handleFace(t >= 5000 ? face(t, { faceFound: false }) : face(t));
      }
      expect(voice).toEqual([]);
    }
  });

  it('no warning for short gaps, and a flicker does not restart the count', () => {
    // 1.5 s gaps: never long enough.
    expect(noFaceRun(30, (t) => t % 5000 >= 3500, 30_000).warns).toEqual([]);
    // Missing with one-frame flickers of a face: still one absence, warned once at ~2 s.
    const flicker = noFaceRun(30, (t) => t >= 5000 && Math.round(t / (1000 / 15)) % 10 !== 0, 9000);
    expect(flicker.warns.length).toBe(1);
    expect(flicker.warns[0]).toBeLessThan(7100);
  });

  it('face back for 1 s re-arms the warning; the snapshot shows 0 while visible', () => {
    const missing = (t: number) => (t >= 2000 && t < 5000) || (t >= 7000 && t < 10_000);
    const { warns, e } = noFaceRun(30, missing, 11_000);
    expect(warns.length).toBe(2);
    expect(e.snapshot().noFaceMs).toBe(0);
  });

  it('looking away after I’M OK ends the cooldown (new evidence)', () => {
    const l = new AlertLadder();
    runLadder(l, 0, 1000, { R: 50, F: 50 });
    expect(l.level).toBe(1);
    l.imOk(1100);
    expect(runLadder(l, 1200, 3000, { R: 50, F: 50 }).some((a) => a.kind === 'raise')).toBe(false);
    const acts = l.tick({ ...base, t: 3100, R: 50, F: 50, newEvidence: true });
    expect(acts.some((a) => a.kind === 'raise' && a.level === 1)).toBe(true);
  });

  /** 15 fps faces, 1 Hz GPS and 60 Hz motion; returns "t:kind[:level]" for every action. */
  function drive(o: {
    speedKmh: number;
    limitKmh?: number;
    endT: number;
    brakeAt?: number[];
    imOkAt?: number[];
  }) {
    const acts: string[] = [];
    const e = new Engine({
      profile: { ...profile, gravityPhone: [0, 0, 9.80665], forwardPhone: [1, 0, 0] },
      wallClock: noon,
      speedLimit: () => (o.limitKmh ? { limitKmh: o.limitKmh, advisory: true } : null),
      onAction: (a, st) =>
        acts.push(
          `${Math.round(st.t)}:${a.kind}${'level' in a ? `:${a.level}` : ''}:${l1PromptFor(st.reasons, st.fatigue, st.driving)}`,
        ),
    });
    const ok = [...(o.imOkAt ?? [])];
    for (let t = 0; t <= o.endT; t += 1000 / 60) {
      if (t % 1000 < 1000 / 60)
        e.handleGeo({
          kind: 'geo',
          t,
          lat: 12.97,
          lon: 77.59,
          speedKmh: o.speedKmh,
          accuracyM: 5,
          heading: 0,
        });
      if (Math.round(t / (1000 / 60)) % 4 === 0) e.handleFace(face(t));
      const braking = (o.brakeAt ?? []).some((b) => t >= b && t < b + 500);
      const fwd = braking ? -0.6 * 9.80665 : 0;
      e.handleMotion({ kind: 'motion', t, acc: [fwd, 0, 0], accG: [fwd, 0, 9.80665], gyro: [0, 0, 0] });
      if (ok.length && t >= ok[0]) e.imOk(ok.shift()!);
    }
    return acts;
  }

  it('phone test: speeding is announced again within about a minute of I’M OK, and never sirens or SOS', () => {
    const acts = drive({ speedKmh: 70, limitKmh: 50, endT: 150_000, imOkAt: [20_000] });
    const raises = acts.filter((a) => a.includes(':raise:') || a.includes(':remind:'));
    expect(raises[0]).toMatch(/:raise:1:l1_speeding$/);
    const again = raises.find((a) => Number(a.split(':')[0]) > 20_000)!;
    expect(again).toMatch(/l1_speeding$/);
    expect(Number(again.split(':')[0])).toBeGreaterThanOrEqual(80_000);
    expect(Number(again.split(':')[0])).toBeLessThan(86_000);
    expect(acts.some((a) => /:(raise:[234]|countdown|sos)/.test(a))).toBe(false);
  });

  it('phone test: a new harsh brake after I’M OK is announced again', () => {
    const acts = drive({ speedKmh: 40, endT: 60_000, brakeAt: [5000, 15_000, 35_000], imOkAt: [20_000] });
    const after = acts.filter((a) => Number(a.split(':')[0]) > 20_000 && a.includes(':raise:1'));
    expect(after.length).toBe(1);
    expect(after[0]).toMatch(/l1_harsh$/);
  });

  it('builds a trip summary with a safety score', () => {
    const e = new Engine({ profile, wallClock: (t) => new Date(Date.UTC(2026, 11, 5, 6) + t) });
    for (let t = 0; t <= 3000; t += 66) e.handleFace(face(t));
    const s = e.finish();
    expect(s.safetyScore).toBe(100);
    expect(s.tripId).toBe(e.tripId);
  });
});

describe('trip safety score', () => {
  it('penalises per driving hour', () => {
    const ev = (type: RiskEvent['type']): RiskEvent => ({
      id: type,
      tripId: 't',
      type,
      startedAt: '',
      durationMs: 0,
      severity: 0.5,
      peakValue: null,
      riskScore: 0,
      alertLevel: 0,
      speedKmh: null,
      lat: null,
      lon: null,
    });
    expect(safetyScore([ev('harsh_brake'), ev('microsleep')], 1)).toBe(93);
  });
});

describe('evaluation report', () => {
  it('records single-signal shadow alarms next to the fusion ladder', () => {
    const e = new Engine({ profile, wallClock: (t) => new Date(Date.UTC(2026, 11, 5, 6) + t) });
    e.handleGeo({ kind: 'geo', t: 0, lat: 12.97, lon: 77.59, speedKmh: 50, accuracyM: 5, heading: 0 });
    for (let t = 0; t <= 8000; t += 1000 / 15)
      e.handleFace(face(t, t >= 1000 && t < 4000 ? { ear: 0.1 } : {}));
    const r = e.evalReport();
    expect(r.l2Entries.fusion.length).toBe(1);
    expect(r.l2Entries.camera_only.length).toBe(1);
    expect(r.l2Entries.motion_only.length).toBe(0);
    expect(r.trace.length).toBeGreaterThanOrEqual(8);
    const ms = r.events.find((x) => x.type === 'microsleep')!;
    expect(ms.t).toBeGreaterThanOrEqual(990);
    expect(ms.t).toBeLessThanOrEqual(1070);
  });
});
