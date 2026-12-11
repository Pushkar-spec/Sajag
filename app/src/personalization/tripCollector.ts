/**
 * Collects one trip's baseline observations (spec §4.4–4.5) from the detector outputs, after
 * the detectors have run. Read-only observer: it never changes a detector, a score or the
 * ladder. Samples that fail a gate are dropped and counted by reason for diagnostics.
 *
 * Learns nothing on its own: the trip's samples are folded into the profile only at trip end,
 * and only if the trip gates pass (baselineEngine.mergeTrip).
 */
import { intelligenceConfig } from '../config/intelligence';
import { angleDeg, std } from '../lib/math';
import type { CalibrationProfile, FaceFeatures, Vec3 } from '../types';
import {
  blinkGate,
  motionEpisodeGate,
  openEyeFrameGate,
  type FaceEpisodeFlags,
  type Gate,
} from './eligibility';
import type { MetricId } from './metrics';

const P = intelligenceConfig.personalization;
/** Gravity estimate time constant, and how long a tilt must last to count as a remount. */
const GRAVITY_TAU_MS = 10_000;
const REMOUNT_HOLD_MS = 10_000;

interface MotionEpisode {
  start: number;
  peak: number;
  maxUpG: number;
  speedKmh: number | null;
}

/** Blink rate needs this much face time in the trip (30 s, so short trips also count). */
export const BLINK_RATE_MIN_FACE_MS = 30_000;

export class TripCollector {
  readonly samples: Partial<Record<MetricId, number[]>> = {};
  readonly rejected: Record<string, number> = {};
  remountDetected = false;
  private lastEarT = -Infinity;
  private head = { start: null as number | null, yaws: [] as number[], clean: true };
  private seenClosureId: string | null = null;
  private faceMissingInClosure = false;
  private motion: Record<'brake' | 'accel' | 'lat', MotionEpisode | null> = {
    brake: null,
    accel: null,
    lat: null,
  };
  private gravity: Vec3 | null = null;
  private lastGravityT: number | null = null;
  private tiltSince: number | null = null;
  /** Blink rate: normal blinks counted, and time with the face in view (display only). */
  private blinks = 0;
  private faceMs = 0;
  private lastFaceT: number | null = null;

  constructor(private readonly profile: CalibrationProfile) {}

  private push(m: MetricId, v: number) {
    (this.samples[m] ??= []).push(v);
  }

  private reject(g: Gate) {
    if (!g.ok) this.rejected[g.reason] = (this.rejected[g.reason] ?? 0) + 1;
  }

  /** Call after stepFace with the frame and the face detector's episode flags. */
  onFace(
    f: FaceFeatures,
    flags: FaceEpisodeFlags,
    lastClosure: { id: string; start: number; end: number } | null,
  ) {
    if (flags.inClosure && !f.faceFound) this.faceMissingInClosure = true;
    if (f.faceFound && this.lastFaceT != null) this.faceMs += Math.min(f.t - this.lastFaceT, 500);
    this.lastFaceT = f.faceFound ? f.t : null;
    // A finished closure: a normal blink may join the blink baseline.
    if (lastClosure && lastClosure.id !== this.seenClosureId) {
      this.seenClosureId = lastClosure.id;
      const g = blinkGate(lastClosure.end - lastClosure.start, !this.faceMissingInClosure);
      if (g.ok) {
        this.push('blink_duration_ms', lastClosure.end - lastClosure.start);
        this.blinks += 1;
      } else this.reject(g);
      this.faceMissingInClosure = false;
    }
    if (!flags.inClosure && f.faceFound) this.faceMissingInClosure = false;

    const g = openEyeFrameGate(f, flags, this.profile);
    if (g.ok && f.t - this.lastEarT >= P.earSampleIntervalMs) {
      this.lastEarT = f.t;
      this.push('open_eye_ear', f.ear);
    } else if (!g.ok && f.t - this.lastEarT >= P.earSampleIntervalMs) {
      this.reject(g);
    }

    // Head-movement variability: yaw std-dev over 10 s windows with the face visible throughout.
    const h = this.head;
    h.start ??= f.t;
    if (!f.faceFound || flags.inClosure || flags.inFaceLost) h.clean = false;
    else h.yaws.push(f.yawDeg);
    if (f.t - h.start >= P.headWindowMs) {
      if (h.clean && h.yaws.length >= 20) this.push('head_yaw_variability_deg', std(h.yaws));
      else this.reject({ ok: false, reason: 'head_window_incomplete' });
      this.head = { start: f.t, yaws: [], clean: true };
    }
  }

  /** Raw accelerometer (with gravity): a lasting change of gravity direction means a remount. */
  onGravity(t: number, accG: Vec3) {
    if (this.gravity == null || this.lastGravityT == null) {
      this.gravity = [...accG];
    } else {
      const k = Math.min(1, Math.max(0, t - this.lastGravityT) / GRAVITY_TAU_MS);
      this.gravity = [0, 1, 2].map((i) => this.gravity![i] + k * (accG[i] - this.gravity![i])) as Vec3;
    }
    this.lastGravityT = t;
    const tilted = angleDeg(this.gravity, this.profile.gravityPhone) > P.remountAngleDeg;
    if (tilted) {
      this.tiltSince ??= t;
      if (t - this.tiltSince >= REMOUNT_HOLD_MS) this.remountDetected = true;
    } else {
      this.tiltSince = null;
    }
  }

  /** Vehicle-frame acceleration (g) after the motion detector, with the current GPS speed. */
  onVehicle(
    t: number,
    v: { fwdG: number; latG: number; upG: number },
    speedKmh: number | null,
    forwardLearned: boolean,
  ) {
    const step = (key: 'brake' | 'accel' | 'lat', value: number, metric: MetricId) => {
      const on = value >= P.motionEpisodeMinG;
      const ep = this.motion[key];
      if (on) {
        if (!ep) this.motion[key] = { start: t, peak: value, maxUpG: Math.abs(v.upG), speedKmh };
        else {
          ep.peak = Math.max(ep.peak, value);
          ep.maxUpG = Math.max(ep.maxUpG, Math.abs(v.upG));
        }
        return;
      }
      if (!ep) return;
      this.motion[key] = null;
      if (t - ep.start < P.motionEpisodeMinMs) return;
      const g = motionEpisodeGate({ forwardLearned, speedKmh: ep.speedKmh, maxUpG: ep.maxUpG });
      if (g.ok) this.push(metric, ep.peak);
      else this.reject(g);
    };
    step('brake', -v.fwdG, 'braking_g');
    step('accel', v.fwdG, 'accel_g');
    step('lat', Math.abs(v.latG), 'lateral_g');
  }

  /**
   * Normal blinks per minute of face time this trip (display only: blink rate varies too much
   * between people and situations to alarm on). Null under 1 minute of face time.
   */
  blinksPerMin(): number | null {
    return this.faceMs >= BLINK_RATE_MIN_FACE_MS ? this.blinks / (this.faceMs / 60_000) : null;
  }

  /** Per-trip metrics, added once at trip end. */
  finish(drivingMs: number) {
    this.push('neutral_yaw_deg', this.profile.neutralYawDeg);
    this.push('neutral_pitch_deg', this.profile.neutralPitchDeg);
    if (drivingMs > 0) this.push('trip_duration_min', drivingMs / 60_000);
    return this.samples;
  }
}
