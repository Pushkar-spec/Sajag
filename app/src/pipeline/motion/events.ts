/**
 * Risky-driving rules (Module 2, docs/SCORING_AND_ALERTS.md §5): harsh brake, rapid acceleration,
 * sharp turn and swerve from axis-fixed, 5 Hz low-passed vehicle-frame acceleration.
 * Each event must hold ≥ 300 ms. A lateral event is held back for 2 s so a sign flip can turn
 * it into a swerve instead of a sharp turn.
 *
 * Pure detector: no sensor, DOM, audio or network access.
 */
import * as T from '../../config/thresholds';
import { uuid } from '../../lib/math';
import type { DetectorEvent, EventType } from '../../types';
import { LowPass, type VehicleAcc } from './axis';

interface Active {
  id: string;
  start: number;
  peak: number;
  sign: number;
  maxUp: number;
}

interface PendingTurn {
  ev: DetectorEvent;
  sign: number;
  end: number;
}

export interface MotionState {
  lpF: LowPass;
  lpL: LowPass;
  lpU: LowPass;
  brake: Active | null;
  accel: Active | null;
  lat: Active | null;
  pendingTurn: PendingTurn | null;
  last: { fwdG: number; latG: number; upG: number };
}

export function createMotionState(): MotionState {
  return {
    lpF: new LowPass(T.MOTION_LOWPASS_HZ),
    lpL: new LowPass(T.MOTION_LOWPASS_HZ),
    lpU: new LowPass(T.MOTION_LOWPASS_HZ),
    brake: null,
    accel: null,
    lat: null,
    pendingTurn: null,
    last: { fwdG: 0, latG: 0, upG: 0 },
  };
}

export const severityScale = (peak: number, threshold: number) =>
  Math.min(T.SEVERITY_MAX_SCALE, Math.abs(peak) / Math.abs(threshold));

/** Driving-score points for one event (§5 table). `s` is the severity scale 0–2. */
export function pointsFor(type: EventType, s: number): number {
  switch (type) {
    case 'harsh_brake':
      return T.POINTS_HARSH_BRAKE * s;
    case 'rapid_accel':
      return T.POINTS_RAPID_ACCEL * s;
    case 'sharp_turn':
      return T.POINTS_SHARP_TURN * s;
    case 'swerve':
      return T.POINTS_SWERVE * s;
    default:
      return 0;
  }
}

function mkEvent(a: Active, type: EventType, t: number, threshold: number): DetectorEvent {
  const s = severityScale(a.peak, threshold);
  return {
    id: a.id,
    type,
    t: a.start,
    durationMs: Math.round(t - a.start),
    severity: s / T.SEVERITY_MAX_SCALE,
    peakValue: Math.round(a.peak * 1000) / 1000,
    final: true,
  };
}

/**
 * Feeds one vehicle-frame sample. Returns events that are final; severity is 0–1 (scale / 2),
 * use `severity * 2` as the §5 severity scale when computing points.
 */
export function stepMotion(
  s: MotionState,
  t: number,
  raw: VehicleAcc,
  newId: () => string = uuid,
): DetectorEvent[] {
  const out: DetectorEvent[] = [];
  const fwd = s.lpF.step(t, raw.fwdG);
  const lat = s.lpL.step(t, raw.latG);
  const up = s.lpU.step(t, raw.upG);
  s.last = { fwdG: fwd, latG: lat, upG: up };

  // ---- Longitudinal ----
  const track = (key: 'brake' | 'accel', active: boolean, value: number, type: EventType, thr: number) => {
    const cur = s[key];
    if (active) {
      if (!cur) s[key] = { id: newId(), start: t, peak: value, sign: Math.sign(value), maxUp: Math.abs(up) };
      else {
        if (Math.abs(value) > Math.abs(cur.peak)) cur.peak = value;
        cur.maxUp = Math.max(cur.maxUp, Math.abs(up));
      }
    } else if (cur) {
      s[key] = null;
      const held = t - cur.start >= T.MOTION_EVENT_HOLD_MS;
      // Pothole / speed-breaker: vertical jolt dominates the longitudinal spike.
      const pothole = cur.maxUp > T.POTHOLE_UP_G && cur.maxUp > Math.abs(cur.peak);
      if (held && !pothole) out.push(mkEvent(cur, type, t, thr));
    }
  };
  track('brake', fwd < T.HARSH_BRAKE_G, fwd, 'harsh_brake', T.HARSH_BRAKE_G);
  track('accel', fwd > T.RAPID_ACCEL_G, fwd, 'rapid_accel', T.RAPID_ACCEL_G);

  // ---- Lateral: sharp turn vs swerve ----
  const latActive = Math.abs(lat) > T.SHARP_TURN_G;
  const sign = Math.sign(lat);
  if (latActive && s.lat && s.lat.sign !== sign) {
    // Sign flipped without dropping below threshold: close the first half now.
    closeLat(s, t, out);
  }
  if (latActive) {
    if (!s.lat) s.lat = { id: newId(), start: t, peak: lat, sign, maxUp: 0 };
    else if (Math.abs(lat) > Math.abs(s.lat.peak)) s.lat.peak = lat;
  } else if (s.lat) {
    closeLat(s, t, out);
  }

  // A pending sharp turn becomes final if no opposite-sign lateral event starts within 2 s.
  if (s.pendingTurn && t - s.pendingTurn.end > T.SWERVE_FLIP_WINDOW_MS) {
    out.push(s.pendingTurn.ev);
    s.pendingTurn = null;
  }
  return out;
}

function closeLat(s: MotionState, t: number, out: DetectorEvent[]) {
  const cur = s.lat!;
  s.lat = null;
  if (t - cur.start < T.MOTION_EVENT_HOLD_MS) return;
  const p = s.pendingTurn;
  if (p && p.sign !== cur.sign && cur.start - p.end <= T.SWERVE_FLIP_WINDOW_MS) {
    // Left-right (or right-left) within 2 s: one swerve covering both halves.
    const merged: Active = {
      id: p.ev.id,
      start: p.ev.t,
      peak: Math.abs(cur.peak) > Math.abs(p.ev.peakValue ?? 0) ? cur.peak : (p.ev.peakValue ?? cur.peak),
      sign: cur.sign,
      maxUp: 0,
    };
    out.push(mkEvent(merged, 'swerve', t, T.SHARP_TURN_G));
    s.pendingTurn = null;
    return;
  }
  if (p) out.push(p.ev); // an unrelated earlier turn: release it
  s.pendingTurn = { ev: mkEvent(cur, 'sharp_turn', t, T.SHARP_TURN_G), sign: cur.sign, end: t };
}

/** Flushes a held-back sharp turn (e.g. at trip end). */
export function flushMotion(s: MotionState): DetectorEvent[] {
  if (!s.pendingTurn) return [];
  const e = s.pendingTurn.ev;
  s.pendingTurn = null;
  return [e];
}
