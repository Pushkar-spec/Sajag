import { describe, expect, it } from 'vitest';
import { WarningModes, type WarningAction, type WarningInput } from '../warningModes';
import type { LadderAction } from '../ladder';

/** Runs 100 ms ticks; `at(t)` gives the input for each tick. */
function run(ms: number, at: (t: number) => Partial<WarningInput>, w = new WarningModes()) {
  const log: { t: number; a: WarningAction }[] = [];
  const modes: { t: number; mode: string }[] = [];
  for (let t = 0; t <= ms; t += 100) {
    const i: WarningInput = {
      t,
      closureMs: 0,
      openMs: 1000,
      newEvents: [],
      lookAwayAtSpeed: false,
      ladder: [],
      ladderLevel: 0,
      parked: false,
      ...at(t),
    };
    for (const a of w.step(i)) log.push({ t, a });
    modes.push({ t, mode: w.mode });
  }
  return { w, log, modes, kinds: log.map((x) => x.a.kind) };
}

/** Eyes closed during [start, end), then open (closure ends 300 ms after reopening). */
const eyes = (start: number, end: number) => (t: number) =>
  t >= start && t < end
    ? { closureMs: t - start, openMs: 0 }
    : t >= end && t < end + 300
      ? { closureMs: t - start, openMs: 0 }
      : { closureMs: 0, openMs: t >= end + 300 ? t - end - 300 : 1000 };

describe('five warning modes', () => {
  it('eyes closed 1.5 s: mid warning with 2 beeps, no siren, back to normal after a few seconds', () => {
    const r = run(10_000, eyes(1000, 2500));
    expect(r.kinds.filter((k) => k === 'beeps')).toHaveLength(1);
    expect(r.log.find((x) => x.a.kind === 'beeps')?.a).toEqual({ kind: 'beeps', count: 2 });
    expect(r.kinds).not.toContain('siren_start');
    expect(r.modes.find((m) => m.t === 2200)?.mode).toBe('mid');
    expect(r.w.mode).toBe('none');
  });

  it('eyes closed 4 s: high warning with a continuous siren that stops as soon as the eyes open', () => {
    const r = run(10_000, eyes(1000, 5000));
    const start = r.log.find((x) => x.a.kind === 'siren_start')!;
    const stop = r.log.find((x) => x.a.kind === 'siren_stop')!;
    expect(start.t).toBe(4000);
    expect(stop.t).toBeGreaterThan(5000);
    expect(stop.t).toBeLessThanOrEqual(6100);
    expect(r.kinds).not.toContain('warn_countdown');
    expect(r.w.mode).toBe('none');
  });

  it('no response (eyes stay shut, or face out of view): SOS countdown, then SOS; eyes open stops it all', () => {
    const r = run(40_000, eyes(1000, 33_000));
    const t = (k: string) => r.log.find((x) => x.a.kind === k)?.t;
    expect(t('siren_start')).toBe(4000);
    expect(t('warn_countdown')).toBe(19_000);
    expect(t('warn_sos')).toBe(29_000);
    expect(t('siren_stop')).toBeGreaterThan(33_000);
    expect(r.w.mode).toBe('none');
    expect(r.w.sosSent).toBe(false);
  });

  it('eyes opening during the countdown cancels the SOS', () => {
    const r = run(40_000, eyes(1000, 22_000));
    expect(r.kinds).toContain('warn_countdown');
    expect(r.kinds).not.toContain('warn_sos');
    expect(r.w.mode).toBe('none');
  });

  it('parked: the siren sounds but no SOS is ever sent', () => {
    const r = run(40_000, (t) => ({ ...eyes(1000, 39_000)(t), parked: true }));
    expect(r.kinds).toContain('siren_start');
    expect(r.kinds).not.toContain('warn_countdown');
  });

  it("I'M OK stops the siren; the same closure does not restart it, a new one does", () => {
    const w = new WarningModes();
    const closed = eyes(1000, 8000);
    const a = run(5000, closed, w);
    expect(a.kinds).toContain('siren_start');
    expect(w.imOk(5000, 4000).map((x) => x.kind)).toContain('siren_stop');
    const b = run(7900, closed, w);
    expect(b.log.filter((x) => x.t > 5000 && x.a.kind === 'siren_start')).toHaveLength(0);
    const c = run(20_000, (t) => (t < 12_000 ? closed(t) : eyes(12_000, 16_000)(t)), new WarningModes());
    expect(c.log.filter((x) => x.a.kind === 'siren_start').map((x) => x.t)).toEqual([4000, 15_000]);
  });

  it('harsh braking, rapid acceleration and a head nod: mid (2 beeps); yawn and speeding: low (silent)', () => {
    for (const e of ['harsh_brake', 'rapid_accel', 'head_nod'] as const) {
      const r = run(3000, (t) => ({ newEvents: t === 1000 ? [e] : [] }));
      expect(r.log.find((x) => x.a.kind === 'beeps')?.a).toEqual({ kind: 'beeps', count: 2 });
      expect(r.modes.find((m) => m.t === 1000)?.mode).toBe('mid');
    }
    for (const e of ['yawn', 'speeding', 'sharp_turn'] as const) {
      const r = run(3000, (t) => ({ newEvents: t === 1000 ? [e] : [] }));
      expect(r.kinds).not.toContain('beeps');
      expect(r.modes.find((m) => m.t === 1000)?.mode).toBe('low');
    }
  });

  it('driving fatigue (fatigue and driving risk agree): screen and one beep, never a siren or SOS', () => {
    const raise: LadderAction = { kind: 'raise', level: 2, from: 1, reason: 'agree' };
    const r = run(40_000, (t) => ({
      ladder: t === 1000 ? [raise] : [],
      ladderLevel: t >= 1000 && t < 30_000 ? 2 : 0,
    }));
    expect(r.kinds.filter((k) => k === 'beeps')).toHaveLength(1);
    expect(r.kinds).not.toContain('siren_start');
    expect(r.modes.find((m) => m.t === 20_000)?.mode).toBe('fatigue');
    expect(r.w.mode).toBe('none');
  });
});

describe("sudden change from the driver's own normal (Patil, 12 Dec)", () => {
  it('shows a low heads-up with the message and one soft beep, never a siren', () => {
    const r = run(8000, (t) => ({
      personalChange: t === 1000 ? 'Blink rate 30/min, usual for you 15/min (+100%)' : null,
    }));
    expect(r.kinds).toEqual(['beeps', 'warn', 'warn']); // shown for WARN_SHOW_MS, then back to normal
    expect(r.log[0].a).toEqual({ kind: 'beeps', count: 1 });
    expect(r.log[1].a).toMatchObject({ kind: 'warn', mode: 'low', reason: 'personal_change' });
  });
});
